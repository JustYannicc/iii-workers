"""Note types: their fields, card templates and styling."""

from __future__ import annotations

from typing import Any

from anki.collection import Collection
from anki.notetypes_pb2 import StockNotetype
from anki.stdmodels import _get_stock_notetype

from .core import bad, not_found
from .store import STORE

Kind = StockNotetype.Kind
STOCK = {
    "basic": Kind.KIND_BASIC,
    "basic-reversed": Kind.KIND_BASIC_AND_REVERSED,
    "basic-optional-reversed": Kind.KIND_BASIC_OPTIONAL_REVERSED,
    "basic-typing": Kind.KIND_BASIC_TYPING,
    "cloze": Kind.KIND_CLOZE,
    "image-occlusion": Kind.KIND_IMAGE_OCCLUSION,
}


def by_name(col: Collection, name: str) -> dict[str, Any]:
    found = col.models.by_name(name)
    if found is None:
        raise not_found("note type", name)
    return found


def summary(col: Collection, m: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(m["id"]),
        "name": m["name"],
        "cloze": m["type"] == 1,
        "fields": [f["name"] for f in m["flds"]],
        "templates": [t["name"] for t in m["tmpls"]],
        "notes": int(col.models.use_count(m)),
    }


def detail(col: Collection, m: dict[str, Any]) -> dict[str, Any]:
    return {
        **summary(col, m),
        "css": m["css"],
        "sort_field": m["flds"][m["sortf"]]["name"] if m["flds"] else None,
        "field_details": [
            {"name": f["name"], "font": f.get("font", ""), "size": int(f.get("size", 20)), "rtl": bool(f.get("rtl", False))}
            for f in m["flds"]
        ],
        "template_details": [{"name": t["name"], "front": t["qfmt"], "back": t["afmt"]} for t in m["tmpls"]],
    }


def list_types(_: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    return {"note_types": [summary(col, col.models.get(each.id)) for each in col.models.all_names_and_ids()]}


def get(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    return detail(col, by_name(col, args["note_type"]))


def create(args: dict[str, Any]) -> dict[str, Any]:
    name = args["name"].strip()

    def run(col: Collection) -> dict[str, Any]:
        if col.models.by_name(name) is not None:
            raise bad(f"a note type {name!r} already exists")
        if args.get("copy_of"):
            m = col.models.copy(by_name(col, args["copy_of"]), add=False)
        else:
            kind = args.get("kind") or "basic"
            m = _get_stock_notetype(col, STOCK[kind])
        m["name"] = name
        fields = args.get("fields")
        if fields:
            m["flds"] = []
            for field in fields:
                col.models.add_field(m, col.models.new_field(field))
        templates = args.get("templates")
        if templates:
            m["tmpls"] = []
            for each in templates:
                template = col.models.new_template(each["name"])
                template["qfmt"] = each["front"]
                template["afmt"] = each["back"]
                col.models.add_template(m, template)
        if args.get("css") is not None:
            m["css"] = args["css"]
        m["id"] = 0
        col.models.add_dict(m)
        return detail(col, by_name(col, name))

    return STORE.write("note-types::create", run)


def edit(args: dict[str, Any]) -> dict[str, Any]:
    """Changes a note type. Renames, styling and template text sync normally; adding a field or a
    card template forces a full sync, so the store's guard refuses it while the collection syncs."""

    def run(col: Collection) -> dict[str, Any]:
        m = by_name(col, args["note_type"])
        for change in args.get("rename_fields") or []:
            field = next((f for f in m["flds"] if f["name"] == change["from"]), None)
            if field is None:
                raise not_found("field", change["from"])
            col.models.rename_field(m, field, change["to"])
        for each in args.get("templates") or []:
            template = next((t for t in m["tmpls"] if t["name"] == each["name"]), None)
            if template is None:
                raise not_found("card template", each["name"])
            if each.get("front") is not None:
                template["qfmt"] = each["front"]
            if each.get("back") is not None:
                template["afmt"] = each["back"]
        for field in args.get("add_fields") or []:
            col.models.add_field(m, col.models.new_field(field))
        for each in args.get("add_templates") or []:
            template = col.models.new_template(each["name"])
            template["qfmt"] = each["front"]
            template["afmt"] = each["back"]
            col.models.add_template(m, template)
        if args.get("css") is not None:
            m["css"] = args["css"]
        if args.get("name"):
            m["name"] = args["name"]
        col.models.update_dict(m)
        return detail(col, col.models.get(m["id"]))

    return STORE.write("note-types::edit", run)


def delete(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    m = by_name(col, args["note_type"])
    notes = int(col.models.use_count(m))
    if args.get("dry_run", True):
        return {"dry_run": True, "note_type": m["name"], "notes": notes}

    def run(col: Collection) -> dict[str, Any]:
        col.models.remove(m["id"])
        return {"dry_run": False, "note_type": m["name"], "notes": notes}

    return STORE.write("note-types::delete", run)
