"""Decks, their option presets, and filtered decks."""

from __future__ import annotations

from typing import Any

from anki.collection import Collection

from .core import Fail, bad, not_approved, not_found, seen
from .store import STORE


def deck_id(col: Collection, name: str) -> int:
    found = col.decks.id_for_name(name)
    if found is None:
        raise not_found("deck", name)
    return int(found)


def own_deck_id(col: Collection, name: str) -> int:
    """The deck a change that asks names. Anki finds one in any case; the person reads the name the
    call gives, so it has to be the deck's own."""
    did = deck_id(col, name)
    if deck_name(col, did) != name:
        raise not_found("deck", name)
    return did


def deck_name(col: Collection, did: int) -> str:
    deck = col.decks.get(did, default=False)
    return deck["name"] if deck else str(did)


def flatten(node: Any, prefix: str = "") -> list[dict[str, Any]]:
    out = []
    for child in node.children:
        name = f"{prefix}{child.name}"
        out.append(
            {
                "id": int(child.deck_id),
                "name": name,
                "new": int(child.new_count),
                "learning": int(child.learn_count),
                "review": int(child.review_count),
                "filtered": bool(child.filtered),
            }
        )
        out.extend(flatten(child, f"{name}::"))
    return out


def due_tree(col: Collection) -> list[dict[str, Any]]:
    return flatten(col.sched.deck_due_tree())


def list_decks(_: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    decks = due_tree(col)
    counts = dict(col.db.all("select did, count() from cards group by did"))
    for deck in decks:
        deck["cards"] = int(counts.get(deck["id"], 0))
    return {"decks": decks}


def create(args: dict[str, Any]) -> dict[str, Any]:
    name = args["name"].strip()
    if name == "":
        raise bad("a deck needs a name")

    def run(col: Collection) -> dict[str, Any]:
        existed = col.decks.id_for_name(name) is not None
        did = col.decks.id(name, create=True)
        return {"id": int(did), "name": deck_name(col, did), "created": not existed}

    return STORE.write("decks::create", run)


def create_filtered(args: dict[str, Any]) -> dict[str, Any]:
    def run(col: Collection) -> dict[str, Any]:
        deck = col.sched.get_or_create_filtered_deck(deck_id=0)
        deck.name = args["name"]
        terms = deck.config.search_terms
        terms[0].search = args["search"]
        terms[0].limit = int(args.get("limit") or 100)
        order = args.get("order")
        if order is not None:
            labels = list(col.sched.filtered_deck_order_labels())
            if order not in range(len(labels)):
                raise bad(f"order is 0 to {len(labels) - 1}: {', '.join(labels)}")
            terms[0].order = order
        deck.config.reschedule = bool(args.get("reschedule", True))
        out = col.sched.add_or_update_filtered_deck(deck)
        did = int(out.id)
        return {"id": did, "name": deck_name(col, did), "cards": len(col.find_cards(f"did:{did}"))}

    return STORE.write("decks::create-filtered", run)


def rename(args: dict[str, Any]) -> dict[str, Any]:
    def run(col: Collection) -> dict[str, Any]:
        did = deck_id(col, args["deck"])
        col.decks.rename(did, args["name"])
        return {"id": did, "name": deck_name(col, did)}

    return STORE.write("decks::rename", run)


def going(col: Collection, name: str) -> tuple[int, list[int], list[str]]:
    """The deck's id, the cards that go with it, and its subdecks by name."""
    did = own_deck_id(col, name)
    if did == 1:
        raise bad("the Default deck cannot be deleted")
    # By id, not by name: a name with quotes, _ or * would read as a search. Only normal decks'
    # cards go with them; a filtered deck only borrows its cards and gives them back.
    family = [each for each in col.decks.deck_and_child_ids(did) if not col.decks.is_filtered(each)]
    cards = col.find_cards(f"did:{','.join(map(str, family))}") if family else []
    return did, [int(each) for each in cards], [child for child, _ in col.decks.children(did)]


def delete_preview(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    _, cards, subdecks = going(col, args["deck"])
    return {"deck": args["deck"], "seen": seen(col, cards, notes=False), "subdecks": subdecks}


def delete(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    did, cards, subdecks = going(col, args["deck"])
    if subdecks != args.get("subdecks_now") or seen(col, cards, notes=False) != args.get("seen"):
        raise not_approved("deck")

    def run(col: Collection) -> dict[str, Any]:
        out = col.decks.remove([did])
        return {"deck": args["deck"], "cards": int(out.count), "subdecks": subdecks}

    return STORE.write("decks::delete", run)


# Options: the preset a deck uses. A preset can be shared by several decks.

OPTION_PATHS: dict[str, tuple[str, ...]] = {
    "new_per_day": ("new", "perDay"),
    "reviews_per_day": ("rev", "perDay"),
    "learning_steps": ("new", "delays"),
    "relearning_steps": ("lapse", "delays"),
    "maximum_interval": ("rev", "maxIvl"),
    "starting_ease": ("new", "initialFactor"),
    "leech_threshold": ("lapse", "leechFails"),
    "bury_new": ("new", "bury"),
    "bury_reviews": ("rev", "bury"),
    "bury_interday_learning": ("buryInterdayLearning",),
    "desired_retention": ("desiredRetention",),
}


def read_path(conf: dict[str, Any], path: tuple[str, ...]) -> Any:
    value: Any = conf
    for key in path:
        value = value.get(key) if isinstance(value, dict) else None
    return value


def write_path(conf: dict[str, Any], path: tuple[str, ...], value: Any) -> None:
    target = conf
    for key in path[:-1]:
        target = target.setdefault(key, {})
    target[path[-1]] = value


def options_view(col: Collection, conf: dict[str, Any]) -> dict[str, Any]:
    view = {name: read_path(conf, path) for name, path in OPTION_PATHS.items()}
    view["starting_ease"] = (view["starting_ease"] or 0) / 1000
    view["learning_steps"] = [float(each) for each in view["learning_steps"] or []]
    view["relearning_steps"] = [float(each) for each in view["relearning_steps"] or []]
    ints = read_path(conf, ("new", "ints")) or [1, 4]
    view["graduating_interval"] = int(ints[0])
    view["easy_interval"] = int(ints[1])
    view["leech_action"] = "suspend" if read_path(conf, ("lapse", "leechAction")) == 0 else "tag"
    for key in ("bury_new", "bury_reviews", "bury_interday_learning"):
        view[key] = bool(view[key])
    view["desired_retention"] = float(view["desired_retention"] or 0.9)
    return {
        "preset": conf["name"],
        "preset_id": int(conf["id"]),
        "shared_with": [deck_name(col, did) for did in col.decks.decks_using_config(conf)],
        "fsrs": bool(col.get_config("fsrs", False)),
        "options": view,
    }


def options_get(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    did = deck_id(col, args["deck"])
    if col.decks.is_filtered(did):
        raise Fail("BadInput", reason="a filtered deck has no option preset; its cards' home decks do")
    return options_view(col, col.decks.config_dict_for_deck_id(did))


def options_set(args: dict[str, Any]) -> dict[str, Any]:
    changes: dict[str, Any] = args["options"]

    def run(col: Collection) -> dict[str, Any]:
        did = deck_id(col, args["deck"])
        if col.decks.is_filtered(did):
            raise Fail("BadInput", reason="a filtered deck has no option preset")
        conf = col.decks.config_dict_for_deck_id(did)
        was = options_view(col, conf)["options"]
        for name, value in changes.items():
            if name == "starting_ease":
                write_path(conf, OPTION_PATHS[name], round(value * 1000))
            elif name in ("graduating_interval", "easy_interval"):
                ints = list(read_path(conf, ("new", "ints")) or [1, 4, 0])
                ints[0 if name == "graduating_interval" else 1] = int(value)
                write_path(conf, ("new", "ints"), ints)
            elif name == "leech_action":
                write_path(conf, ("lapse", "leechAction"), 0 if value == "suspend" else 1)
            elif name in OPTION_PATHS:
                write_path(conf, OPTION_PATHS[name], value)
            else:
                raise bad(f"no option {name}")
        col.decks.update_config(conf)
        now = options_view(col, col.decks.config_dict_for_deck_id(did))
        return {**now, "before": {name: was[name] for name in changes}}

    return STORE.write("decks::options::set", run)
