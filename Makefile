# BeanBoss - one-command development environment.
# Modeled on the Stocktopus Makefile: `make dev` starts the FastAPI service
# and the web app together, in one command; Ctrl-C (or the app exiting)
# stops the service with it.
#
#   make dev      one command: API (port 8100) + web app (port 3030)
#   make stop     stop whatever is listening on ports 8100 and 3030
#   make migrate  apply pending alembic migrations to the database
#
# The multi-step logic lives in scripts/dev.sh and scripts/stop.sh; the
# recipes below are single-line so they behave identically on every make
# (the macOS stock GNU make 3.81 does not honor .ONESHELL reliably).

SHELL := /bin/bash

ROOT_DIR := $(CURDIR)
# Backend server settings (host, port, CORS, database path, activity cap)
# live in backend/config.yaml, read through backend/config.py. The lookup
# below keeps `make stop` (and scripts/stop.sh) on the same port; a plain
# `make API_PORT=9000 api` still overrides for a one-off run.
API_PORT ?= $(shell uv run python -c 'from backend.config import server_port; print(server_port())' 2>/dev/null || echo 8100)
APP_PORT ?= 3030
# Where `make clean`'s message points when it says the database was left
# untouched. Same lazy uv-run lookup as API_PORT above: backend/config.py is
# the single reader of config.yaml, an inherited BEANBOSS_DB environment
# variable wins over it, and the literal fallback keeps `make clean` working
# where uv or the venv is not available yet.
BEANBOSS_DB ?= $(shell uv run python -c 'from backend.config import db_path; print(db_path())' 2>/dev/null || echo data/beanboss.db)

.PHONY: help setup dev api app stop restart test migrate clean

help:
	@printf '%s\n' \
		"Targets:" \
		"  make setup    Install/sync the Python environment (uv)" \
		"  make dev      Start the API (port $(API_PORT)) and the web app (port $(APP_PORT)) together" \
		"  make api      Start only the FastAPI service (port $(API_PORT))" \
		"  make app      Start only the web app (port $(APP_PORT))" \
		"  make stop     Stop whatever is listening on ports $(API_PORT) and $(APP_PORT)" \
		"  make restart  Stop the listeners and start both again" \
		"  make test     Run the API test suite (pytest, backend/tests/)" \
		"  make migrate  Apply pending alembic migrations to the database" \
		"  make clean    Remove local build artifacts (never the database)"

setup:
	@uv sync

dev:
	@API_PORT="$(API_PORT)" APP_PORT="$(APP_PORT)" bash "$(ROOT_DIR)/scripts/dev.sh"

api:
	@uv run python -m backend.serve

app:
	@npm run dev

stop:
	@API_PORT="$(API_PORT)" APP_PORT="$(APP_PORT)" bash "$(ROOT_DIR)/scripts/stop.sh"

restart: stop dev

test:
	@uv run pytest backend/tests -q

migrate:
	@uv run python -c "from backend import database; database.run_migrations(); print('BeanBoss: database at ' + database.db_path() + ' is up to date (head)')"

clean:
	@rm -rf .next node_modules/.cache .pytest_cache backend/.pytest_cache
	@find backend schema -name '__pycache__' -type d -exec rm -rf {} + 2>/dev/null || true
	@echo "BeanBoss: build artifacts removed (database at $(BEANBOSS_DB) was left untouched)."
