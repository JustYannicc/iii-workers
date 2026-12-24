"""Notes and their tags: search with Anki's own query language, read, add, edit, delete."""

from __future__ import annotations

import re
from typing import Any

from anki.collection import AddNoteRequest, Collection, SearchNode
from anki.errors import NotFoundError
from anki.notes import Note, NoteFieldsCheckResult
from anki.utils import field_checksum

from .core import Fail, among, bad, cards_of, changed, deck_names, done, dry, hold, ids_or_query, not_approved, not_found, page, previewed, selected
from .decks import deck_id
from .notetypes import by_name, by_own_name
from .store import STORE
from .transfer import trial


def load(col: Collection, nid: int) -> Note:
    try:
        return col.get_note(nid)
    except NotFoundError as error:
        raise not_found("note", nid) from error


def view(col: Collection, note: Note, names: dict[int, str] | None = None) -> dict[str, Any]:
    names = names if names is not None else deck_names(col)
    m = note.note_type()
    rows = col.db.all("select id, did from cards where nid = ? order by ord", int(note.id))
    cards = [cid for cid, _ in rows]
    decks = sorted({names.get(int(did), str(did)) for _, did in rows})
    return {
        "id": int(note.id),
        "note_type": m["name"] if m else "",
        "fields": dict(note.items()),
        "tags": list(note.tags),
        "cards": [int(each) for each in cards],
        "decks": decks,
        "modified": int(note.mod),
    }


def find(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    ids = [int(each) for each in col.find_notes(args["query"], order="n.id desc")]
    shown, total = page(ids, args)
    names = deck_names(col)
    return {"notes": [view(col, load(col, nid), names) for nid in shown], "total": total}


def get(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    names = deck_names(col)
    return {"notes": [view(col, load(col, int(nid)), names) for nid in args["ids"]]}


def build(col: Collection, spec: dict[str, Any]) -> tuple[Note, int]:
    m = by_name(col, spec["note_type"])
    did = deck_id(col, spec["deck"])
    note = col.new_note(m)
    names = set(note.keys())
    for name, value in spec["fields"].items():
        if name not in names:
            raise bad(f"{m['name']} has no field {name!r}; it has {', '.join(note.keys())}")
        note[name] = value
    note.tags = list(spec.get("tags") or [])
    return note, did


def check(col: Collection, note: Note, allow_duplicate: bool) -> None:
    state = note.fields_check()
    if state == NoteFieldsCheckResult.EMPTY:
        raise bad("the first field is empty")
    if state == NoteFieldsCheckResult.MISSING_CLOZE:
        raise bad("a cloze note needs at least one {{c1::…}} deletion")
    if state == NoteFieldsCheckResult.DUPLICATE and not allow_duplicate:
        first = note.keys()[0]
        rows = col.db.all("select id from notes where mid = ? and csum = ?", note.mid, field_checksum(note.fields[0]))
        raise Fail("DuplicateNote", field=first, existing=[int(nid) for (nid,) in rows])


def add(args: dict[str, Any]) -> dict[str, Any]:
    def run(col: Collection) -> dict[str, Any]:
        note, did = build(col, args)
        check(col, note, bool(args.get("allow_duplicate", False)))
        col.add_note(note, did)
        if not note.card_ids():
            raise bad("the note makes no cards with these fields")
        return view(col, load(col, int(note.id)))

    return STORE.write("notes::add", run)


def add_many(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    allow = bool(args.get("allow_duplicate", False))
    planned: list[tuple[Note, int]] = []
    refused: list[dict[str, Any]] = []
    for index, spec in enumerate(args["notes"]):
        try:
            note, did = build(col, spec)
            check(col, note, allow)
            planned.append((note, did))
        except Fail as failure:
            refused.append({"index": index, "failure": failure.tag, **failure.fields})
    if args.get("dry_run", True):
        return {"dry_run": True, "would_add": len(planned), "refused": refused, "added": []}

    def run(col: Collection) -> dict[str, Any]:
        if planned:
            col.add_notes([AddNoteRequest(note=note, deck_id=did) for note, did in planned])
        return {"dry_run": False, "would_add": len(planned), "refused": refused, "added": [int(note.id) for note, _ in planned]}

    return STORE.write("notes::add-many", run)


def update(args: dict[str, Any]) -> dict[str, Any]:
    def run(col: Collection) -> dict[str, Any]:
        note = load(col, int(args["id"]))
        expected = args.get("expected_modified")
        if expected is not None and int(expected) != int(note.mod):
            raise Fail("ChangedSince", id=int(note.id), modified=int(note.mod))
        names = set(note.keys())
        fields = args.get("fields") or {}
        before: dict[str, Any] = {}
        for name, value in fields.items():
            if name not in names:
                raise bad(f"the note has no field {name!r}; it has {', '.join(note.keys())}")
            before.setdefault("fields", {})[name] = note[name]
            note[name] = value
        if args.get("tags") is not None:
            before["tags"] = list(note.tags)
            note.tags = list(args["tags"])
        col.update_note(note)
        return {**view(col, load(col, int(note.id))), "before": before}

    return STORE.write("notes::update", run)


def delete_preview(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    ids = selected(col, args, notes=True)
    return previewed(col, ids, notes=True, cards=cards_of(col, ids))


def delete(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    ids = selected(col, args, notes=True)
    hold(col, ids, args, notes=True)
    cards = cards_of(col, ids)
    if cards != args.get("cards_now"):
        raise not_approved("notes")
    return STORE.write("notes::delete", lambda col: changed(ids, int(col.remove_notes(ids).count), cards=cards))


def type_move(col: Collection, ids: list[int], name: str) -> Any:
    """Anki's own request for moving these notes, all of one type, to another: it matches fields and
    card templates by name, and fills what is left by position."""
    if not ids:
        raise bad("no notes matched")
    target = by_own_name(col, name)
    types = col.db.list(f"select distinct mid from notes where id in ({among(ids)})")  # noqa: S608
    if len(types) > 1:
        raise bad(f"these notes are of {len(types)} note types, whose fields differ: move those of one type at a time")
    if int(types[0]) == int(target["id"]):
        raise bad("these notes are of that note type already")
    request = col.models.change_notetype_info(old_notetype_id=types[0], new_notetype_id=target["id"]).input
    request.note_ids.extend(ids)
    return request


def type_losses(col: Collection, ids: list[int], request: Any) -> dict[str, Any]:
    """What goes with the move: the cards Anki deletes, counted on a copy, and the fields with
    something in them that the new type has no place for."""
    fields = [each["name"] for each in col.models.get(request.old_notetype_id)["flds"]]
    dropped = [at for at in range(len(fields)) if at not in request.new_fields]
    rows = [flds.split("\x1f") for flds in col.db.list(f"select flds from notes where id in ({among(ids)})")]  # noqa: S608
    with trial() as copy:
        before = set(copy.db.list(f"select id from cards where nid in ({among(ids)})"))  # noqa: S608
        copy.models.change_notetype_of_notes(request)
        after = set(copy.db.list(f"select id from cards where nid in ({among(ids)})"))  # noqa: S608
    return {
        "cards_lost": len(before - after),
        "fields_lost": [fields[at] for at in dropped if any(row[at].strip() for row in rows)],
    }


def type_moves(col: Collection, request: Any) -> list[dict[str, str]]:
    """Where each field goes. A new field that nothing goes to has no place among the old ones: Anki says -1."""
    old = [each["name"] for each in col.models.get(request.old_notetype_id)["flds"]]
    new = [each["name"] for each in col.models.get(request.new_notetype_id)["flds"]]
    return [{"from": old[at], "to": name} for name, at in zip(new, request.new_fields) if 0 <= at < len(old)]


def change_type_preview(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    STORE.no_full_sync("notes::change-type")
    ids = selected(col, args, notes=True)
    request = type_move(col, ids, args["note_type"])
    return previewed(col, ids, notes=True, moves=type_moves(col, request), **type_losses(col, ids, request))


def change_type(args: dict[str, Any]) -> dict[str, Any]:
    """Moves notes to another note type. Anki marks this as a change that needs a full sync, so while
    the collection syncs the store's guard undoes and refuses it."""
    col = STORE.need()
    ids = selected(col, args, notes=True)
    request = type_move(col, ids, args["note_type"])
    hold(col, ids, args, notes=True)
    said = {"cards_lost": args.get("cards_lost_now"), "fields_lost": args.get("fields_lost_now")}
    if type_moves(col, request) != args.get("moves_now") or type_losses(col, ids, request) != said:
        raise not_approved("notes")

    def run(col: Collection) -> dict[str, Any]:
        # Asked for again: the request names the schema it was made for, and a backup came between.
        col.models.change_notetype_of_notes(type_move(col, ids, args["note_type"]))
        return changed(ids, len(ids))

    return STORE.write("notes::change-type", run)


def replace_in(target: Collection, ids: list[int], args: dict[str, Any]) -> int:
    out = target.find_and_replace(
        note_ids=ids,
        search=args["search"],
        replacement=args["replacement"],
        regex=bool(args.get("regex", False)),
        field_name=args.get("field"),
        match_case=bool(args.get("match_case", False)),
    )
    return int(out.count)


def would_replace(ids: list[int], args: dict[str, Any]) -> int:
    with trial() as copy:
        return replace_in(copy, ids, args)


def find_replace_preview(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    ids = selected(col, args, notes=True)
    return previewed(col, ids, notes=True, would_change=would_replace(ids, args))


def find_replace(args: dict[str, Any]) -> dict[str, Any]:
    """Anki's Find and Replace, on the notes the person read about, as they read then."""
    col = STORE.need()
    ids = selected(col, args, notes=True)
    hold(col, ids, args, notes=True)
    if would_replace(ids, args) != args.get("would_change_now"):
        raise not_approved("notes")
    return STORE.write("notes::find-replace", lambda col: changed(ids, replace_in(col, ids, args)))


# Tags


def tags_list(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    tags = sorted(col.tags.all(), key=str.lower)
    prefix = (args.get("prefix") or "").lower()
    return {"tags": [tag for tag in tags if tag.lower().startswith(prefix)]}


def tags_add(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    ids = ids_or_query(col, args, notes=True)
    tags = " ".join(args["tags"])
    if args.get("dry_run", True):
        return dry(ids)
    return STORE.write("tags::add", lambda col: done(ids, int(col.tags.bulk_add(ids, tags).count)))


def tags_by_note(col: Collection, ids: list[int] | None = None) -> dict[int, set[str]]:
    where = "" if ids is None else f" where id in ({among(ids)})"
    return {int(nid): set(tags.split()) for nid, tags in col.db.all(f"select id, tags from notes{where}")}  # noqa: S608


def tags_going(col: Collection, ids: list[int], tags: list[str]) -> list[str]:
    """Every tag that taking these off takes off, asked of a copy: Anki takes those below one along
    (lang takes lang::es), in any case, and reads a space as the end of a tag."""
    for tag in tags:
        if re.search(r"\s", tag):
            raise bad("a tag has no space in it; give each tag by itself")
    before = tags_by_note(col, ids)
    with trial() as copy:
        copy.tags.bulk_remove(ids, " ".join(tags))
        after = tags_by_note(copy, ids)
    return sorted({tag for nid, had in before.items() for tag in had - after[nid]}, key=str.lower)


def tags_remove_preview(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    ids = selected(col, args, notes=True)
    return previewed(col, ids, notes=True, tags_going=tags_going(col, ids, args["tags"]))


def tags_remove(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    ids = selected(col, args, notes=True)
    hold(col, ids, args, notes=True)
    if tags_going(col, ids, args["tags"]) != args.get("tags_going_now"):
        raise not_approved("tags")
    tags = " ".join(args["tags"])
    return STORE.write("tags::remove", lambda col: changed(ids, int(col.tags.bulk_remove(ids, tags).count)))


def tagged(col: Collection, tag: str) -> list[int]:
    """The notes with a tag or one below it; the search is built by Anki, so any name is escaped."""
    return [int(each) for each in col.find_notes(col.build_search_string(SearchNode(tag=tag)))]


def merges(old: str, new: str) -> bool:
    """Whether renaming would put a tag on another that notes have: nothing could part them again.
    Asked of a copy, since Anki writes the new name its own way (accents joined, no empty part)."""
    with trial() as copy:
        before = tags_by_note(copy)
        copy.tags.rename(old, new)
        after = tags_by_note(copy)
    arrived: set[str] = set()
    stayed: set[str] = set()
    for nid, had in before.items():
        came = after[nid] - had
        if len(came) < len(had - after[nid]):
            return True
        arrived |= {tag.lower() for tag in came}
        stayed |= {tag.lower() for tag in had & after[nid]}
    return bool(arrived & stayed)


def tags_rename(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    old, new = args["from"], args["to"]
    if merges(old, new):
        raise bad(
            "notes already have a tag of the new name, and renaming onto it would merge the two for good;"
            " to merge them, add the new tag with anki::tags::add and take the old one off with anki::tags::remove"
        )
    ids = tagged(col, old)
    if args.get("dry_run", True):
        return dry(ids)
    return STORE.write("tags::rename", lambda col: done(ids, int(col.tags.rename(old, new).count)))
