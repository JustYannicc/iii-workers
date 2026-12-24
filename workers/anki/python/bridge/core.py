"""What every operation shares: typed failures, times, text from card HTML, and selections."""

from __future__ import annotations

import base64
import hashlib
import html
import json
import re
import time
from datetime import datetime, timezone
from typing import Any


class Fail(Exception):
    """A failure the worker's contracts declare: its tag and fields travel to TypeScript as is."""

    def __init__(self, tag: str, **fields: Any) -> None:
        super().__init__(tag)
        self.tag = tag
        self.fields = fields


def bad(reason: str) -> Fail:
    return Fail("BadInput", reason=reason)


def not_found(kind: str, ref: str | int) -> Fail:
    return Fail("NotFound", kind=kind, ref=str(ref))


def from_base64(data: str) -> bytes:
    try:
        return base64.b64decode(data, validate=True)
    except ValueError as error:
        raise bad("data is not base64") from error


def deck_names(col: Any) -> dict[int, str]:
    """Every deck's full name by id, read once per request instead of once per card."""
    return {int(each.id): each.name for each in col.decks.all_names_and_ids()}


def iso(seconds: float | int | None) -> str | None:
    if seconds is None:
        return None
    return datetime.fromtimestamp(seconds, tz=timezone.utc).isoformat().replace("+00:00", "Z")


def parse_iso(value: str | None) -> float | None:
    if value is None or value == "":
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except ValueError as error:
        raise bad(f"{value!r} is not an ISO 8601 time") from error


def now() -> float:
    return time.time()


_STYLE = re.compile(r"<style[\s\S]*?</style>|<script[\s\S]*?</script>", re.I)
_BREAK = re.compile(r"<br\s*/?>|</div>|</p>|</li>|<hr[^>]*>", re.I)
_TAG = re.compile(r"<[^>]+>")
_SPACE = re.compile(r"[ \t]+")
_LINES = re.compile(r"\n\s*\n+")


_ISOLATES = str.maketrans("", "", "\u2066\u2067\u2068\u2069")


def plain(text: str) -> str:
    """Anki's own messages without the invisible direction marks its translations put around values."""
    return text.translate(_ISOLATES)


def text_of(markup: str) -> str:
    """Card HTML as plain text: what a person would read, for agents and chat surfaces."""
    text = _STYLE.sub("", markup)
    text = _BREAK.sub("\n", text)
    text = _TAG.sub("", text)
    text = html.unescape(text)
    text = _SPACE.sub(" ", text)
    return _LINES.sub("\n", text).strip()


def ids_or_query(col: Any, args: dict[str, Any], *, notes: bool) -> list[int]:
    """The ids a write acts on: `ids` as given, or what `query` finds. Exactly one of the two."""
    ids = args.get("ids")
    query = args.get("query")
    if (ids is None) == (query is None):
        raise bad("give either ids or query, not both and not neither")
    if ids is not None:
        return [int(each) for each in ids]
    found = col.find_notes(query) if notes else col.find_cards(query)
    return [int(each) for each in found]


def page(items: list[Any], args: dict[str, Any], default: int = 50) -> tuple[list[Any], int]:
    limit = int(args.get("limit") or default)
    offset = int(args.get("offset") or 0)
    return items[offset : offset + limit], len(items)


SAMPLE = 20
EXAMPLES = 3
EXAMPLE_CHARS = 80


_IMAGE = re.compile(r"<img[^>]*?src=[\"']?([^\"'>]+)", re.I)


def label(fields: list[str]) -> str:
    """What a person knows a note by: the first field that reads as something, else its picture."""
    for field in fields:
        text = text_of(field)
        if text:
            return text[:EXAMPLE_CHARS]
    picture = _IMAGE.search(" ".join(fields))
    return f"picture {html.unescape(picture.group(1))}"[:EXAMPLE_CHARS] if picture else "nothing in it"


def among(ids: list[int]) -> str:
    """Ids for an `in (…)`; they are integers, so nothing of a caller's words gets into the SQL."""
    return ",".join(str(int(each)) for each in ids) or "0"


def cards_of(col: Any, notes: list[int]) -> int:
    return int(col.db.scalar(f"select count() from cards where nid in ({among(notes)})") or 0)  # noqa: S608


def selected(col: Any, args: dict[str, Any], *, notes: bool) -> list[int]:
    """The notes or cards a change that asks acts on, each once and every one of them there."""
    ids = list(dict.fromkeys(ids_or_query(col, args, notes=notes)))
    table = "notes" if notes else "cards"
    there = {int(each) for each in col.db.list(f"select id from {table} where id in ({among(ids)})")}  # noqa: S608
    for each in ids:
        if each not in there:
            raise not_found("note" if notes else "card", each)
    return ids


def fingerprint(col: Any, ids: list[int], *, notes: bool) -> str:
    """What these notes or cards are and say: another one, or another word in any field, changes it.
    When a card is due is left out, since that changes as the person studies."""
    if notes:
        rows = col.db.execute(f"select id, mid, flds from notes where id in ({among(ids)}) order by id")  # noqa: S608
        cards = col.db.execute(f"select id, nid from cards where nid in ({among(ids)}) order by id")  # noqa: S608
    else:
        cards = col.db.execute(f"select id, nid from cards where id in ({among(ids)}) order by id")  # noqa: S608
        rows = col.db.execute(f"select id, mid, flds from notes where id in ({among([nid for _, nid in cards])}) order by id")  # noqa: S608
    digest = hashlib.sha256()
    for row in [*rows, *cards]:
        digest.update(json.dumps(list(row)).encode() + b"\n")
    return digest.hexdigest()[:16]


def seen(col: Any, ids: list[int], *, notes: bool) -> dict[str, Any]:
    """What a person reads of a selection before it is deleted or overwritten: how many, the start
    of the first ones, and a fingerprint of all of them, their text included."""
    first = "id from notes" if notes else "nid from cards"
    shown = col.db.list(f"select {first} where id in ({among(ids)}) order by id limit {EXAMPLES}")  # noqa: S608
    return {
        "matched": len(ids),
        "examples": [label(list(col.get_note(each).fields)) for each in shown],
        "selection": fingerprint(col, ids, notes=notes),
    }


def not_approved(what: str) -> Fail:
    return Fail("NotWhatWasApproved", what=what)


def hold(col: Any, ids: list[int], args: dict[str, Any], *, notes: bool) -> None:
    """Refuses unless the selection is the one the person read about, as the preview gave it."""
    if args.get("seen") != seen(col, ids, notes=notes):
        raise not_approved("notes" if notes else "cards")


def previewed(col: Any, ids: list[int], *, notes: bool, **extra: Any) -> dict[str, Any]:
    """What a preview says of a selection; `seen` is what the call that changes it takes back."""
    return {"matched": len(ids), "sample": ids[:SAMPLE], "seen": seen(col, ids, notes=notes), **extra}


def changed(ids: list[int], count: int, **extra: Any) -> dict[str, Any]:
    return {"matched": len(ids), "changed": count, "sample": ids[:SAMPLE], **extra}


def dry(matched: list[int], **extra: Any) -> dict[str, Any]:
    """What a dry run of a bulk write says: how many, and the first few ids."""
    return {"dry_run": True, "matched": len(matched), "sample": matched[:SAMPLE], **extra}


def done(matched: list[int], changed: int, **extra: Any) -> dict[str, Any]:
    return {"dry_run": False, "matched": len(matched), "changed": changed, "sample": matched[:SAMPLE], **extra}
