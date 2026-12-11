"""Real-time updates: the SSE channel and the broadcast wiring.

GET /api/v1/events is an open-ended stream, which the starlette TestClient
cannot exercise: its transport buffers the whole response into memory and
blocks the calling thread until the app returns -- an infinite stream never
returns, so no frame is ever delivered. The HTTP surface is therefore
tested by driving the ASGI app directly: the app runs as a task on a fresh
event loop, `send` messages are captured as they are produced, and a
controlled `receive` simulates the client.

One subtlety this harness must respect: Starlette's StreamingResponse (ASGI
spec < 2.4, which is also what uvicorn serves) runs the body stream alongside
a `listen_for_disconnect(receive)` loop and tears the stream down the moment
`receive()` yields `http.disconnect`. The fake `receive` therefore blocks on
a disconnect event until the test decides the client goes away -- exactly how
a real server's `receive` behaves (it blocks on the live connection).

Covers: the pub/sub primitive, the handshake frame, change-event delivery
(a burst of mutations each produce an event; clients collapse them into
idempotent full resyncs, so none can be lost), keepalives, the SSE
headers, and subscription cleanup on disconnect. The mutation-to-broadcast
wiring is tested through the TestClient with a plain subscriber queue.
Run: python3 -m pytest backend/tests -q
"""
from __future__ import annotations

import asyncio
import json
import time

import pytest

from backend import database, realtime, sessions
from backend.api import app
from backend.tests.conftest import seed_identity
from backend.tests.test_api import seed, task

#: The session cookie the hand-built ASGI scope carries (the autouse fixture
#: below fills it with a real token). Since E39.6 every /api/v1 route - the
#: SSE stream included - requires a session, and this harness drives the app
#: directly instead of going through the TestClient's cookie jar.
_COOKIE_HEADER = b""


@pytest.fixture(autouse=True)
def _authed_stream_scope(tmp_path, monkeypatch):
    """Give the raw-ASGI SSE harness a real identity.

    The stream tests never touch workspace data, but the session dependency
    reads the database on every request - so a temp database keeps them
    hermetic, holds a seeded Manager, and mints one session whose cookie is
    attached to the scope.
    """
    global _COOKIE_HEADER
    monkeypatch.setenv("BEANBOSS_DB", str(tmp_path / "realtime.db"))
    database.run_migrations()
    conn = database.connect()
    try:
        with conn:
            database.wipe_all(conn)
            _member_id, account_id = seed_identity(conn, login="sse.probe", role="manager")
            # Inside the transaction: create_session does not commit on its
            # own - the caller owns it (the router pairs it with the audit row).
            token, _expires = sessions.create_session(
                conn, account_id, database.DEFAULT_WORKSPACE_ID
            )
    finally:
        conn.close()
    # Save/restore the module global by hand: monkeypatch cannot reach a
    # plain module attribute that this fixture also declares `global`.
    previous = _COOKIE_HEADER
    _COOKIE_HEADER = f"beanboss_session={token}".encode()
    try:
        yield
    finally:
        _COOKIE_HEADER = previous


def _events_scope() -> dict:
    headers = [(b"host", b"testserver"), (b"accept", b"text/event-stream")]
    if _COOKIE_HEADER:
        headers.append((b"cookie", _COOKIE_HEADER))
    return {
        "type": "http",
        "http_version": "1.1",
        "method": "GET",
        "path": "/api/v1/events",
        "raw_path": b"/api/v1/events",
        "root_path": "",
        "scheme": "http",
        "query_string": b"",
        "headers": headers,
        "client": ("testclient", 50000),
        "server": ("testserver", 80),
        "extensions": {},
        "state": {},
    }


async def _open_stream():
    """Run the app for GET /events; return (messages, app task, start, disconnect).

    `disconnect` is an event: setting it makes the fake client go away, which
    (like a real server) tears the stream down and completes the app task.
    """
    messages: asyncio.Queue = asyncio.Queue()
    disconnect = asyncio.Event()
    request_sent = False

    async def receive():
        nonlocal request_sent
        if not request_sent:
            request_sent = True
            return {"type": "http.request", "body": b""}
        await disconnect.wait()  # block while the client is connected
        return {"type": "http.disconnect"}

    async def send(message):
        await messages.put(message)

    task = asyncio.create_task(app(_events_scope(), receive, send))
    start = await asyncio.wait_for(messages.get(), timeout=5)
    assert start["type"] == "http.response.start"
    return messages, task, start, disconnect


async def _next_body(messages) -> tuple[dict, str]:
    message = await asyncio.wait_for(messages.get(), timeout=5)
    assert message["type"] == "http.response.body"
    return message, message["body"].decode()


async def _close_stream(task, before: int, disconnect) -> None:
    """Let the client go away and assert the app completed and the generator
    cleaned up its subscription (the way a real server does on disconnect)."""
    disconnect.set()
    await asyncio.wait_for(task, timeout=5)
    deadline = time.time() + 5
    while realtime.subscriber_count() != before:
        assert time.time() < deadline, "closing the stream did not unsubscribe"
        await asyncio.sleep(0.01)


def test_broadcast_reaches_subscribers_and_unsubscribe_stops_delivery():
    queue = realtime.subscribe()
    assert realtime.subscriber_count() >= 1
    realtime.broadcast()
    assert queue.get_nowait() == "workspace_changed"
    realtime.unsubscribe(queue)
    realtime.broadcast()
    assert queue.empty()


def test_events_stream_delivers_workspace_changed_events():
    """Open the stream, fire a burst of two changes, and assert exactly the
    two resync signals arrive on the stream -- then disconnect cleanly."""

    async def run():
        before = realtime.subscriber_count()
        messages, task, start, disconnect = await _open_stream()
        try:
            assert start["status"] == 200
            headers = {k.decode(): v.decode() for k, v in start["headers"]}
            assert headers["content-type"].startswith("text/event-stream")
            assert headers["cache-control"] == "no-cache"
            assert headers["x-accel-buffering"] == "no"

            _, body = await _next_body(messages)  # the handshake frame
            assert body == ": connected\n\n"
            assert realtime.subscriber_count() == before + 1

            realtime.broadcast()
            realtime.broadcast()  # a burst of two rapid changes
            first = await _next_body(messages)
            second = await _next_body(messages)
            for message, body in (first, second):
                assert message["more_body"] is True  # the stream stays open
                assert body.startswith("event: workspace_changed\n")
                line, _, _ = body.partition("\n")
                data = json.loads(body.split("data: ", 1)[1].strip())
                assert line == "event: workspace_changed"
                assert "timestamp" in data
        finally:
            await _close_stream(task, before, disconnect)

    asyncio.run(run())


def test_events_stream_sends_keepalives_and_stays_open(monkeypatch):
    """With no changes the stream must not close: it sends keepalive
    comments (shortened here from 15s to 0.2s for the test)."""
    monkeypatch.setattr(realtime, "_KEEPALIVE_SECONDS", 0.2)

    async def run():
        before = realtime.subscriber_count()
        messages, task, _, disconnect = await _open_stream()
        try:
            await _next_body(messages)  # the handshake
            for _ in range(2):  # two idle keepalive windows
                message, body = await _next_body(messages)
                assert body.startswith(": keepalive")
                assert message["more_body"] is True
            assert realtime.subscriber_count() == before + 1
        finally:
            await _close_stream(task, before, disconnect)

    asyncio.run(run())


def test_workspace_mutation_broadcasts_to_subscribers(client):
    """The middleware wiring: a successful mutation broadcasts to every
    connected subscriber (reads and failed mutations would not)."""
    seed(client)
    queue = realtime.subscribe()
    try:
        mutation = client.post("/api/v1/tasks", json=task(id="task-rt", title="RT"))
        assert mutation.status_code == 201, mutation.text
        assert queue.get_nowait() == "workspace_changed"
    finally:
        realtime.unsubscribe(queue)

