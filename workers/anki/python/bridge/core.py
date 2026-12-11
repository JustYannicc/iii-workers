"""What every operation shares: typed failures, times, text from card HTML, and selections."""

from __future__ import annotations

import base64
import html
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


def dry(matched: list[int], **extra: Any) -> dict[str, Any]:
    """What a dry run of a bulk write says: how many, and the first few ids."""
    return {"dry_run": True, "matched": len(matched), "sample": matched[:SAMPLE], **extra}


def done(matched: list[int], changed: int, **extra: Any) -> dict[str, Any]:
    return {"dry_run": False, "matched": len(matched), "changed": changed, "sample": matched[:SAMPLE], **extra}
