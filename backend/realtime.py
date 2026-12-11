"""Real-time workspace change broadcast (server-sent events).

The service is the hub for every open client: after each successful
mutation a single ``workspace_changed`` event is fanned out to all
connected subscribers. Clients react by re-fetching the full workspace
snapshot - a burst of changes collapses into idempotent full resyncs,
so no client can drift, and a reconnecting client resyncs on (re)open.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
from datetime import datetime, timezone
from typing import AsyncIterator

#: Connected subscriber queues (one per open SSE stream).
_subscribers: set[asyncio.Queue] = set()

#: How often an idle stream gets a keepalive comment (keeps the
#: connection alive through proxies; SSE comments are ignored by clients).
_KEEPALIVE_SECONDS = 15.0


def subscribe() -> asyncio.Queue:
    queue: asyncio.Queue = asyncio.Queue()
    _subscribers.add(queue)
    return queue


def unsubscribe(queue: asyncio.Queue) -> None:
    _subscribers.discard(queue)


def subscriber_count() -> int:
    return len(_subscribers)


def broadcast() -> None:
    """Notify every connected client that the workspace changed."""
    for queue in list(_subscribers):
        queue.put_nowait("workspace_changed")


def _sse_event(event: str, payload: dict) -> str:
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return f"event: {event}\ndata: {json.dumps({**payload, 'timestamp': stamp})}\n\n"


async def event_stream(queue: asyncio.Queue) -> AsyncIterator[str]:
    """The SSE body for one connection: an immediate handshake comment,
    change events, and keepalives.

    The pending ``queue.get()`` is kept as a task across the keepalive
    window so an arriving message can never be dropped by a timeout. When
    the connection ends (the server cancels the request on disconnect) the
    pending task is cancelled and awaited so nothing is left dangling.
    """
    try:
        yield ": connected\n\n"  # immediate confirmation the stream is open
        while True:
            get_task = asyncio.ensure_future(queue.get())
            try:
                done, _ = await asyncio.wait({get_task}, timeout=_KEEPALIVE_SECONDS)
                if get_task in done:
                    yield _sse_event(get_task.result(), {})
                else:
                    yield ": keepalive\n\n"
            finally:
                if not get_task.done():
                    get_task.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await get_task
    finally:
        unsubscribe(queue)
