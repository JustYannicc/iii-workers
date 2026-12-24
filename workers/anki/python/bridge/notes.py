"""Notes and their tags: search with Anki's own query language, read, add, edit, delete."""

from __future__ import annotations

import os
from typing import Any

from anki.collection import AddNoteRequest, Collection, SearchNode
from anki.errors import NotFoundError
from anki.notes import Note, NoteFieldsCheckResult
from anki.utils import field_checksum

from .core import Fail, bad, deck_names, done, dry, ids_or_query, not_found, page
from .decks import deck_id
from .notetypes import by_name
from .store import STORE
from .transfer import scratch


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


def delete(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    ids = ids_or_query(col, args, notes=True)
    cards = int(col.db.scalar(f"select count() from cards where nid in ({','.join(map(str, ids)) or 0})") or 0)  # noqa: S608
    if args.get("dry_run", True):
        return dry(ids, cards=cards)
    return STORE.write("notes::delete", lambda col: done(ids, int(col.remove_notes(ids).count), cards=cards))


def change_type(args: dict[str, Any]) -> dict[str, Any]:
    """Moves notes to another note type, fields matched by name. Anki marks this as a change that
    needs a full sync, so while the collection syncs the store's guard undoes and refuses it."""
    col = STORE.need()
    ids = ids_or_query(col, args, notes=True)
    if not ids:
        raise bad("no notes matched")
    target = by_name(col, args["note_type"])
    if args.get("dry_run", True):
        return dry(ids)

    def run(col: Collection) -> dict[str, Any]:
        source = load(col, ids[0]).note_type()
        info = col.models.change_notetype_info(old_notetype_id=source["id"], new_notetype_id=target["id"])
        request = info.input
        request.note_ids.extend(ids)
        col.models.change_notetype_of_notes(request)
        return done(ids, len(ids))

    return STORE.write("notes::change-type", run)


def find_replace(args: dict[str, Any]) -> dict[str, Any]:
    """Anki's Find and Replace. Its dry run makes the change on a copy of the collection, so the
    count is Anki's own and the collection itself is never touched."""
    col = STORE.need()
    ids = ids_or_query(col, args, notes=True)

    def replace(target: Collection) -> int:
        out = target.find_and_replace(
            note_ids=ids,
            search=args["search"],
            replacement=args["replacement"],
            regex=bool(args.get("regex", False)),
            field_name=args.get("field"),
            match_case=bool(args.get("match_case", False)),
        )
        return int(out.count)

    if args.get("dry_run", True):
        with scratch(STORE.folder) as folder:
            trial = STORE.copy(os.path.join(folder, "copy.anki2"))
            try:
                return {**dry(ids), "changed": replace(trial)}
            finally:
                trial.close()
    return STORE.write("notes::find-replace", lambda col: done(ids, replace(col)))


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


def tags_remove(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    ids = ids_or_query(col, args, notes=True)
    tags = " ".join(args["tags"])
    if args.get("dry_run", True):
        return dry(ids)
    return STORE.write("tags::remove", lambda col: done(ids, int(col.tags.bulk_remove(ids, tags).count)))


def tags_rename(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    old, new = args["from"], args["to"]
    # A tag search finds the tag and its children; built by Anki, so any name is escaped.
    ids = [int(each) for each in col.find_notes(col.build_search_string(SearchNode(tag=old)))]
    if args.get("dry_run", True):
        return dry(ids)
    return STORE.write("tags::rename", lambda col: done(ids, int(col.tags.rename(old, new).count)))
