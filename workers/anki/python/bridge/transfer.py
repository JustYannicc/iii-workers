"""Import and export of decks (.apkg) and notes (CSV), and the collection's backups.

An import's dry run imports into a copy of the collection and reports what Anki did there; the
real collection is untouched.
"""

from __future__ import annotations

import base64
import contextlib
import os
import shutil
import tempfile
from collections.abc import Iterator
from typing import Any

from anki.collection import (
    Collection,
    DeckIdLimit,
    ExportAnkiPackageOptions,
    ImportAnkiPackageOptions,
    ImportAnkiPackageRequest,
    ImportCsvRequest,
    NoteIdsLimit,
)

from anki.import_export_pb2 import IMPORT_ANKI_PACKAGE_UPDATE_CONDITION_IF_NEWER as IF_NEWER

from .core import Fail, bad, from_base64, iso
from .decks import deck_id
from .notetypes import by_name
from .store import STORE


@contextlib.contextmanager
def scratch(folder: str) -> Iterator[str]:
    """A folder of the worker's own for a dry run's copy; whatever a crash leaves is removed at open."""
    root = os.path.join(folder, ".scratch")
    os.makedirs(root, exist_ok=True)
    path = tempfile.mkdtemp(prefix="run-", dir=root)
    try:
        yield path
    finally:
        shutil.rmtree(path, ignore_errors=True)


@contextlib.contextmanager
def trial() -> Iterator[Collection]:
    """A copy of the collection to make a change on, so that what it does is Anki's own answer and
    the collection itself is never touched."""
    with scratch(STORE.folder) as folder:
        copy = STORE.copy(os.path.join(folder, "copy.anki2"))
        try:
            yield copy
        finally:
            copy.close()


def limit_of(col: Collection, args: dict[str, Any]) -> Any:
    if args.get("deck") and args.get("query"):
        raise bad("give a deck or a query, not both")
    if args.get("deck"):
        return DeckIdLimit(deck_id(col, args["deck"]))
    if args.get("query"):
        return NoteIdsLimit([int(each) for each in col.find_notes(args["query"])])
    return None


def export(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    limit = limit_of(col, args)
    fmt = args.get("format") or "apkg"
    with scratch(STORE.folder) as folder:
        path = os.path.join(folder, f"export.{'apkg' if fmt == 'apkg' else 'txt'}")
        if fmt == "apkg":
            scheduling = bool(args.get("with_scheduling", True))
            count = col.export_anki_package(
                out_path=path,
                options=ExportAnkiPackageOptions(
                    with_scheduling=scheduling,
                    with_deck_configs=scheduling,
                    with_media=bool(args.get("with_media", True)),
                    legacy=False,
                ),
                limit=limit,
            )
        else:
            count = col.export_note_csv(
                out_path=path, limit=limit, with_html=True, with_tags=True, with_deck=True, with_notetype=True, with_guid=False
            )
        size = os.path.getsize(path)
        cap = int(args.get("max_bytes") or 0)
        if cap and size > cap:
            raise Fail("TooLarge", bytes=size, limit=cap)
        with open(path, "rb") as file:
            data = file.read()
    return {"format": fmt, "notes": int(count), "bytes": size, "data": base64.b64encode(data).decode("ascii")}


def run_import(col: Collection, fmt: str, path: str, args: dict[str, Any]) -> dict[str, Any]:
    if fmt == "apkg":
        scheduling = bool(args.get("with_scheduling", False))
        out = col.import_anki_package(
            ImportAnkiPackageRequest(
                package_path=path,
                options=ImportAnkiPackageOptions(
                    merge_notetypes=False,
                    update_notes=IF_NEWER,
                    update_notetypes=IF_NEWER,
                    with_scheduling=scheduling,
                    with_deck_configs=scheduling,
                ),
            )
        )
    else:
        metadata = col.get_csv_metadata(path, None)
        if args.get("deck"):
            metadata.deck_id = deck_id(col, args["deck"])
        if args.get("note_type"):
            m = by_name(col, args["note_type"])
            metadata.global_notetype.id = int(m["id"])
            metadata.global_notetype.field_columns[:] = list(range(1, len(m["flds"]) + 1))
        out = col.import_csv(ImportCsvRequest(path=path, metadata=metadata))
    log = out.log
    return {
        "found": int(log.found_notes),
        "new": len(log.new),
        "updated": len(log.updated),
        "duplicate": len(log.duplicate),
        "conflicting": len(log.conflicting),
        "missing_note_type": len(log.missing_notetype),
        "missing_deck": len(log.missing_deck),
        "empty_first_field": len(log.empty_first_field),
        "new_note_ids": [int(note.id.nid) for note in log.new][:200],
    }


def import_file(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    fmt = args.get("format") or "apkg"
    if fmt == "colpkg":
        raise Fail(
            "NotOffered",
            reason="a .colpkg replaces the whole collection, so the next sync would overwrite every device; import its decks as .apkg instead",
        )
    data = from_base64(args["data"])
    with scratch(STORE.folder) as folder:
        path = os.path.join(folder, "import.apkg" if fmt == "apkg" else "import.csv")
        with open(path, "wb") as file:
            file.write(data)
        if args.get("dry_run", True):
            trial = STORE.copy(os.path.join(folder, "copy.anki2"))
            try:
                return {"dry_run": True, **run_import(trial, fmt, path, args)}
            finally:
                trial.close()
        return STORE.write("import", lambda col: {"dry_run": False, **run_import(col, fmt, path, args)})


def backups_list(_: dict[str, Any]) -> dict[str, Any]:
    STORE.need()
    folder = STORE.backups
    files = sorted(
        (name for name in os.listdir(folder) if name.endswith(".colpkg")),
        key=lambda name: os.path.getmtime(os.path.join(folder, name)),
        reverse=True,
    )
    return {
        "backups": [
            {"name": name, "bytes": os.path.getsize(os.path.join(folder, name)), "at": iso(os.path.getmtime(os.path.join(folder, name)))}
            for name in files
        ]
    }


def backups_create(_: dict[str, Any]) -> dict[str, Any]:
    created = STORE.backup()
    return {"created": created, **backups_list({})}
