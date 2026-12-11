"""CLI for the BeanBoss workspace schema.

Usage:
  python3 -m schema validate FILE     # strict; exit 0/1, per-path errors
  python3 -m schema roundtrip FILE    # import -> export -> compare bytes
  python3 -m schema print-schema      # emit workspace.schema.json
"""
import json
import sys

from pydantic import ValidationError

from .models import WorkspaceDocument, import_workspace


def _print_validation_error(exc: ValidationError) -> None:
    for error in exc.errors():
        loc = ".".join(str(part) for part in error["loc"]) or "<root>"
        message = error["msg"]
        if "value_error" in error["type"]:
            # Document-level invariants: multi-line, already path-prefixed.
            for line in str(message).splitlines():
                print(f"  {line}")
        else:
            print(f"  {loc}: {message}")


def _load(path: str) -> str:
    with open(path, encoding="utf-8") as handle:
        return handle.read()


def cmd_validate(path: str) -> int:
    text = _load(path)
    try:
        doc = import_workspace(text)
    except ValueError as exc:
        if isinstance(exc, ValidationError):
            print(f"REJECT {path}:")
            _print_validation_error(exc)
        else:
            print(f"REJECT {path}: {exc}")
        return 1
    print(
        f"OK {path}: {len(doc.tasks)} tasks, {len(doc.projects)} projects, "
        f"{len(doc.stories)} stories, {len(doc.members)} members, "
        f"{len(doc.teams)} teams, {len(doc.activities)} activities"
    )
    return 0


def cmd_roundtrip(path: str) -> int:
    text = _load(path)
    try:
        doc = import_workspace(text)
    except ValueError as exc:
        print(f"REJECT {path} (cannot round-trip an invalid file):")
        if isinstance(exc, ValidationError):
            _print_validation_error(exc)
        else:
            print(f"  {exc}")
        return 1
    exported = doc.export_json()
    if exported == text:
        print(f"OK {path}: re-export is byte-identical ({len(text)} bytes)")
        return 0
    print(f"MISMATCH {path}: re-export differs ({len(text)} -> {len(exported)} bytes)")
    return 1


def cmd_print_schema() -> int:
    print(json.dumps(WorkspaceDocument.model_json_schema(), indent=2))
    return 0


def main(argv: list[str]) -> int:
    if not argv:
        print(__doc__)
        return 2
    command, args = argv[0], argv[1:]
    if command == "validate" and len(args) == 1:
        return cmd_validate(args[0])
    if command == "roundtrip" and len(args) == 1:
        return cmd_roundtrip(args[0])
    if command == "print-schema" and not args:
        return cmd_print_schema()
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))