"""The bridge between the anki worker and Anki's own library: one JSON request per line on stdin,
one JSON answer per line on the original stdout. Requests are handled one at a time, so the
collection has a single writer.

    {"id": 1, "op": "notes.find", "args": {"query": "deck:Spanish"}}
    {"id": 1, "ok": true, "result": {...}}
    {"id": 1, "ok": false, "failure": {"_tag": "BadInput", "reason": "..."}}
"""

from __future__ import annotations

import json
import os
import sys
import traceback
from collections.abc import Callable
from typing import Any

# Anki's library prints now and then; only answers may reach the worker on the protocol stream.
PROTOCOL = os.fdopen(os.dup(1), "w", encoding="utf-8", buffering=1)
os.dup2(2, 1)
sys.stdout = sys.stderr

# anki.collection first: importing anki.cards before it is a circular import inside the library.
import anki.collection  # noqa: E402, F401
import anki.lang  # noqa: E402
from anki.errors import (  # noqa: E402
    CardTypeError,
    CustomStudyError,
    ExistsError,
    FilteredDeckError,
    InvalidInput,
    NotFoundError,
    SearchError,
    TemplateError,
)
from anki.buildinfo import version as anki_version  # noqa: E402

from . import cards, decks, fsrs, media, notes, notetypes, review, sync, transfer  # noqa: E402
from .core import Fail, iso, plain  # noqa: E402
from .store import STORE  # noqa: E402


def configure(args: dict[str, Any]) -> dict[str, Any]:
    account = args.get("sync") or {}
    sync.ACCOUNT.configure(
        bool(account.get("wanted")),
        account.get("endpoint", ""),
        account.get("username", ""),
        account.get("password", ""),
        account.get("problem"),
    )
    # A sync account that cannot work (no password, AnkiWeb) fails sync only; the collection opens.
    opened = STORE.open(args["folder"], sync.ACCOUNT.configured)
    return {"anki": anki_version, **opened}


def watch(_: dict[str, Any]) -> dict[str, Any]:
    """What the worker compares between checks to raise anki::on-due and anki::on-deck-finished."""
    col = STORE.need()
    start = (col.sched.day_cutoff - 86400) * 1000
    reviewed = dict(
        col.db.all(f"select c.did, count() from revlog r join cards c on c.id = r.cid where r.id >= {start} group by c.did")  # noqa: S608
    )
    tree = decks.due_tree(col)
    return {
        "today": int(col.sched.today),
        "decks": [
            {
                "id": deck["id"],
                "name": deck["name"],
                "new": deck["new"],
                "learning": deck["learning"],
                "review": deck["review"],
                "reviewed_today": int(reviewed.get(deck["id"], 0)),
            }
            for deck in tree
        ],
    }


OPS: dict[str, Callable[[dict[str, Any]], Any]] = {
    "operations": lambda _: sorted(OPS),
    "configure": configure,
    "watch": watch,
    "media.size": media.size,
    "sync": sync.sync,
    "sync.status": sync.status,
    "sync.full-download": sync.full_download,
    "sync.full-download.preview": sync.full_download_preview,
    "sync.full-upload": sync.full_upload,
    "backups.list": transfer.backups_list,
    "backups.create": transfer.backups_create,
    "decks.list": decks.list_decks,
    "decks.create": decks.create,
    "decks.create-filtered": decks.create_filtered,
    "decks.rename": decks.rename,
    "decks.study": review.study,
    "decks.delete": decks.delete,
    "decks.delete.preview": decks.delete_preview,
    "decks.options.get": decks.options_get,
    "decks.options.set": decks.options_set,
    "note-types.list": notetypes.list_types,
    "note-types.get": notetypes.get,
    "note-types.create": notetypes.create,
    "note-types.edit": notetypes.edit,
    "note-types.delete": notetypes.delete,
    "note-types.delete.preview": notetypes.delete_preview,
    "notes.find": notes.find,
    "notes.get": notes.get,
    "notes.add": notes.add,
    "notes.add-many": notes.add_many,
    "notes.update": notes.update,
    "notes.delete": notes.delete,
    "notes.delete.preview": notes.delete_preview,
    "notes.change-type": notes.change_type,
    "notes.change-type.preview": notes.change_type_preview,
    "notes.find-replace": notes.find_replace,
    "notes.find-replace.preview": notes.find_replace_preview,
    "tags.list": notes.tags_list,
    "tags.add": notes.tags_add,
    "tags.remove": notes.tags_remove,
    "tags.remove.preview": notes.tags_remove_preview,
    "tags.rename": notes.tags_rename,
    "cards.find": cards.find,
    "cards.get": cards.get,
    "cards.suspend": cards.suspend,
    "cards.unsuspend": cards.unsuspend,
    "cards.bury": cards.bury,
    "cards.unbury": cards.unbury,
    "cards.move": cards.move,
    "cards.flag": cards.flag,
    "cards.reschedule": cards.reschedule,
    "cards.reschedule.preview": cards.overwrite_preview,
    "cards.forget": cards.forget,
    "cards.forget.preview": cards.overwrite_preview,
    "review.next": review.next_card,
    "review.answer": review.answer,
    "review.undo": review.undo,
    "fsrs.set": fsrs.set_fsrs,
    "fsrs.switch": fsrs.switch,
    "fsrs.switch.preview": fsrs.switch_preview,
    "fsrs.optimize": fsrs.optimize,
    "fsrs.optimize.preview": fsrs.optimize_preview,
    "due": review.due,
    "reviews.list": review.reviews_list,
    "stats": review.stats,
    "media.add": media.add,
    "media.get": media.get,
    "media.list": media.list_media,
    "media.delete": media.delete,
    "media.delete.preview": media.delete_preview,
    "media.check": media.check,
    "import": transfer.import_file,
    "export": transfer.export,
}

# Sync, recovery and backups must still work before the first sync.
COLLECTION_READS = {
    "cards.find",
    "cards.get",
    "decks.list",
    "decks.options.get",
    "due",
    "export",
    "media.get",
    "media.list",
    "note-types.get",
    "note-types.list",
    "notes.find",
    "notes.get",
    "review.next",
    "reviews.list",
    "stats",
    "tags.list",
}

# What a person decides about while a full sync is owed.
WHILE_OWED = {"sync.full-download.preview"}

INPUT_ERRORS = (SearchError, InvalidInput, ExistsError, FilteredDeckError, CustomStudyError, TemplateError, CardTypeError)


def changed_at() -> int | None:
    """When the open collection last changed, by Anki's own record; None when none is open."""
    return None if STORE.col is None else int(STORE.col.mod)


def first_line(error: Exception) -> str:
    return plain((str(error).strip().splitlines() or [type(error).__name__])[0][:500])


def handle(request: dict[str, Any]) -> dict[str, Any]:
    rid = request.get("id")
    op = OPS.get(request.get("op", ""))
    if op is None:
        return {"id": rid, "ok": False, "defect": f"unknown operation {request.get('op')!r}"}
    before = changed_at()
    try:
        if request["op"].endswith(".preview") and request["op"] not in WHILE_OWED:
            STORE.may_write()
        reading = request["op"] in COLLECTION_READS
        # media.get checks size first. The due watch must not take an empty placeholder as its baseline.
        last = STORE.may_read() if reading or request["op"] in {"media.size", "watch"} else None
        result = op(request.get("args") or {})
        if reading:
            result["last_sync"] = iso(last / 1000) if last else None
            result["sync_configured"] = STORE.sync_configured
        return {"id": rid, "ok": True, "result": result, "wrote": changed_at() != before}
    except Fail as failure:
        return {"id": rid, "ok": False, "failure": {"_tag": failure.tag, **failure.fields}, "wrote": changed_at() != before}
    except SearchError:
        # Anki's message quotes the search, which often holds a card's words: say where to look.
        reason = "the search is not valid in Anki's query language (https://docs.ankiweb.net/searching.html)"
        return {"id": rid, "ok": False, "failure": {"_tag": "BadInput", "reason": reason}, "wrote": changed_at() != before}
    except INPUT_ERRORS as error:
        failure = {"_tag": "BadInput", "reason": first_line(error)}
        return {"id": rid, "ok": False, "failure": failure, "wrote": changed_at() != before}
    except NotFoundError as error:
        failure = {"_tag": "NotFound", "kind": "item", "ref": first_line(error)}
        return {"id": rid, "ok": False, "failure": failure, "wrote": changed_at() != before}
    except Exception as error:  # noqa: BLE001 - every other failure is a defect the worker reports
        traceback.print_exc(file=sys.stderr)
        try:
            wrote = changed_at() != before
        except Exception:  # noqa: BLE001 - a collection that cannot be read may have changed
            wrote = True
        return {"id": rid, "ok": False, "defect": f"{type(error).__name__}: {first_line(error)}", "wrote": wrote}


def main() -> None:
    # Anki's messages and its HTML stripping (duplicate checks) need a language, as its apps set one.
    anki.lang.set_lang("en_US")
    PROTOCOL.write(json.dumps({"ready": True, "anki": anki_version}) + "\n")
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            request = json.loads(line)
        except json.JSONDecodeError:
            PROTOCOL.write(json.dumps({"id": None, "ok": False, "defect": "a request that is not JSON"}) + "\n")
            continue
        PROTOCOL.write(json.dumps(handle(request)) + "\n")
    STORE.close()
