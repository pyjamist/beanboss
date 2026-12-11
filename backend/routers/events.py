"""Server-sent events endpoint: the real-time workspace change channel.

GET /events - an open-ended ``text/event-stream``. After each successful
workspace mutation the service sends one ``workspace_changed`` event;
idle connections get a keepalive comment every 15 seconds. Clients
(see src/lib/store.ts) resync by re-fetching GET /workspace.
"""
from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import StreamingResponse

from backend import realtime

router = APIRouter(prefix="/events", tags=["realtime"])


@router.get("", include_in_schema=True)
async def workspace_events():
    queue = realtime.subscribe()
    return StreamingResponse(
        realtime.event_stream(queue),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
