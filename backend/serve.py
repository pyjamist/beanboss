"""Programmatic entry point for the BeanBoss API.

Runs uvicorn with the host/port from ``backend/config.yaml`` (via
``backend/config.py``), so no launcher hardcodes them:

    uv run python -m backend.serve           # production mode
    uv run python -m backend.serve --reload  # development mode

The Makefile, ``scripts/dev.sh``, and the npm ``dev:api``/``start:api``
scripts all call this module.
"""
from __future__ import annotations

import argparse

import uvicorn

from backend import config


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Run the BeanBoss API (host/port from backend/config.yaml).",
    )
    parser.add_argument(
        "--reload", action="store_true", help="auto-reload on source changes (development)",
    )
    args = parser.parse_args()
    uvicorn.run(
        "backend.api:app",
        host=config.server_host(),
        port=config.server_port(),
        reload=args.reload,
    )


if __name__ == "__main__":
    main()
