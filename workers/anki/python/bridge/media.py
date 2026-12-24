"""Media files cards refer to (images, sounds), kept in the collection's media folder and synced
with the collection."""

from __future__ import annotations

import base64
import fnmatch
import hashlib
import html
import json
import os
import re
from typing import Any

from anki.collection import Collection

from .core import bad, from_base64, not_approved, not_found, page, plain
from .store import STORE


def safe_name(col: Collection, filename: str) -> str:
    if filename in ("", ".", "..") or "/" in filename or "\\" in filename or filename.startswith("."):
        raise bad(f"{filename!r} is not a media file name")
    return os.path.join(col.media.dir(), filename)


def add(args: dict[str, Any]) -> dict[str, Any]:
    data = from_base64(args["data"])

    def run(col: Collection) -> dict[str, Any]:
        safe_name(col, args["filename"])
        stored = col.media.write_data(args["filename"], data)
        return {"filename": stored, "bytes": len(data), "renamed": stored != args["filename"]}

    return STORE.write("media::add", run)


def get(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    path = safe_name(col, args["filename"])
    if not os.path.isfile(path):
        raise not_found("media file", args["filename"])
    with open(path, "rb") as file:
        data = file.read()
    return {"filename": args["filename"], "bytes": len(data), "data": base64.b64encode(data).decode("ascii")}


def size(args: dict[str, Any]) -> int:
    """The file's size, for the worker to refuse a get larger than it hands on."""
    col = STORE.need()
    path = safe_name(col, args["filename"])
    if not os.path.isfile(path):
        raise not_found("media file", args["filename"])
    return os.path.getsize(path)


def list_media(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    folder = col.media.dir()
    pattern = (args.get("pattern") or "").lower()
    with os.scandir(folder) as entries:
        files = sorted(
            (entry.name, entry.stat().st_size)
            for entry in entries
            if entry.is_file() and not entry.name.startswith(".") and (not pattern or fnmatch.fnmatch(entry.name.lower(), pattern))
        )
    shown, total = page(files, args, default=100)
    return {"files": [{"filename": name, "bytes": size} for name, size in shown], "total": total}


def used_of(col: Collection, names: list[str]) -> list[str]:
    """Which of the files a note still uses; every file must be there."""
    for name in names:
        if not os.path.isfile(safe_name(col, name)):
            raise not_found("media file", name)
    # One pass over the notes' fields for every name, not one search per file; a whole name only,
    # so a.png is not taken for used where a note has aa.png.
    patterns = {name: re.compile(r"(?<![\w.\-])" + re.escape(name) + r"(?![\w.\-])") for name in names}
    # Fields are HTML: a name with & or ' is stored escaped there.
    fields = [html.unescape(flds) for (flds,) in col.db.all("select flds from notes")]
    return sorted(name for name, pattern in patterns.items() if any(pattern.search(each) for each in fields))


def files_going(col: Collection, names: list[str]) -> dict[str, Any]:
    """Which files, which of them a note still uses, and a fingerprint of what is in each."""
    used = used_of(col, names)
    digest = hashlib.sha256()
    for name in sorted(names):
        with open(safe_name(col, name), "rb") as file:
            digest.update(json.dumps([name, name in used, hashlib.sha256(file.read()).hexdigest()]).encode() + b"\n")
    return {"files": names, "still_used": used, "selection": digest.hexdigest()[:16]}


def delete_preview(args: dict[str, Any]) -> dict[str, Any]:
    return files_going(STORE.need(), list(args["filenames"]))


def delete(args: dict[str, Any]) -> dict[str, Any]:
    goes = files_going(STORE.need(), list(args["filenames"]))
    if len(goes["still_used"]) != args.get("still_used_now") or goes["selection"] != args.get("selection_now"):
        raise not_approved("files")

    def run(col: Collection) -> dict[str, Any]:
        col.media.trash_files(goes["files"])
        return {"files": goes["files"], "still_used": goes["still_used"]}

    return STORE.write("media::delete", run)


def check(_: dict[str, Any]) -> dict[str, Any]:
    """Anki's Check Media: reports missing and unused files. Like the menu item, it also renames
    files whose names other devices could not store and updates the notes that use them, so it
    goes through the write rules; it deletes nothing."""

    def run(col: Collection) -> dict[str, Any]:
        out = col.media.check()
        return {
            "missing": list(out.missing)[:500],
            "unused": list(out.unused)[:500],
            "missing_count": len(out.missing),
            "unused_count": len(out.unused),
            "notes_with_missing": [int(each) for each in out.missing_media_notes][:500],
            "report": plain(out.report),
        }

    return STORE.write("media::check", run)
