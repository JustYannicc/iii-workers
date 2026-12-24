"""Cards: find, read, and the Browse window's card actions (suspend, bury, move, flag, reschedule,
forget)."""

from __future__ import annotations

from typing import Any

from anki.cards import Card
from anki.collection import Collection
from anki.errors import NotFoundError

from .core import bad, changed, deck_names, done, dry, hold, ids_or_query, iso, not_found, page, previewed, selected, text_of
from .decks import deck_id
from .store import STORE

TYPES = {0: "new", 1: "learning", 2: "review", 3: "relearning"}
QUEUES = {-3: "buried", -2: "buried", -1: "suspended", 0: "new", 1: "learning", 2: "review", 3: "learning", 4: "preview"}


def load(col: Collection, cid: int) -> Card:
    try:
        return col.get_card(cid)
    except NotFoundError as error:
        raise not_found("card", cid) from error


def day_start(col: Collection, offset: int) -> str | None:
    """When day `today + offset` begins in the collection's own day (its next-day-starts-at hour)."""
    return iso(col.sched.day_cutoff - 86400 + offset * 86400)


def due_of(col: Collection, card: Card) -> dict[str, Any]:
    due = card.odue if card.odid and card.odue else card.due
    if card.type == 0:
        return {"kind": "position", "position": int(due), "at": None, "in_days": None}
    if due > 1_000_000_000:
        # A learning step due later today: a time, whatever queue the card is in now (buried,
        # suspended, filtered). A step that crosses the collection's day rollover Anki keeps as a
        # day number instead (a day-learning card), which falls through to the day below.
        return {"kind": "time", "position": None, "at": iso(due), "in_days": 0}
    offset = int(due) - col.sched.today
    return {"kind": "day", "position": None, "at": day_start(col, offset), "in_days": offset}


def view(col: Collection, card: Card, names: dict[int, str] | None = None) -> dict[str, Any]:
    names = names if names is not None else deck_names(col)
    template = card.template()
    memory = card.memory_state
    return {
        "id": int(card.id),
        "note_id": int(card.nid),
        "deck": names.get(int(card.did), str(card.did)),
        "original_deck": names.get(int(card.odid), str(card.odid)) if card.odid else None,
        "template": template["name"],
        "type": TYPES.get(card.type, str(card.type)),
        "queue": QUEUES.get(card.queue, str(card.queue)),
        "due": due_of(col, card),
        "interval_days": int(card.ivl),
        "ease": card.factor / 1000 if card.factor else None,
        "reviews": int(card.reps),
        "lapses": int(card.lapses),
        "flag": int(card.user_flag()),
        "stability": round(memory.stability, 4) if memory else None,
        "difficulty": round(memory.difficulty, 4) if memory else None,
        "modified": int(card.mod),
    }


def find(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    ids = [int(each) for each in col.find_cards(args["query"], order="c.id desc")]
    shown, total = page(ids, args)
    names = deck_names(col)
    return {"cards": [view(col, load(col, cid), names) for cid in shown], "total": total}


def get(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    out = []
    names = deck_names(col)
    for cid in args["ids"]:
        card = load(col, int(cid))
        question, answer = card.question(), card.answer()
        stats = col.card_stats_data(card.id)
        out.append(
            {
                **view(col, card, names),
                "question": text_of(question),
                "answer": text_of(answer),
                "question_html": question,
                "answer_html": answer,
                "added": iso(stats.added),
                "first_review": iso(stats.first_review) if stats.HasField("first_review") else None,
                "latest_review": iso(stats.latest_review) if stats.HasField("latest_review") else None,
                "total_seconds": round(stats.total_secs, 1),
                "retrievability": round(stats.fsrs_retrievability, 4) if stats.HasField("fsrs_retrievability") else None,
            }
        )
    return {"cards": out}


def bulk(name: str, args: dict[str, Any], act: Any) -> dict[str, Any]:
    """A card action on ids or a search: a dry run by default, else one write."""
    col = STORE.need()
    ids = ids_or_query(col, args, notes=False)
    if args.get("dry_run", True):
        return dry(ids)

    def run(col: Collection) -> dict[str, Any]:
        out = act(col, ids)
        count = getattr(out, "count", None)
        return done(ids, int(count) if count is not None else len(ids))

    return STORE.write(name, run)


def suspend(args: dict[str, Any]) -> dict[str, Any]:
    return bulk("cards::suspend", args, lambda col, ids: col.sched.suspend_cards(ids))


def unsuspend(args: dict[str, Any]) -> dict[str, Any]:
    return bulk("cards::unsuspend", args, lambda col, ids: col.sched.unsuspend_cards(ids))


def bury(args: dict[str, Any]) -> dict[str, Any]:
    return bulk("cards::bury", args, lambda col, ids: col.sched.bury_cards(ids, manual=True))


def unbury(args: dict[str, Any]) -> dict[str, Any]:
    return bulk("cards::unbury", args, lambda col, ids: col.sched.unbury_cards(ids))


def move(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    target = deck_id(col, args["deck"])
    if col.decks.is_filtered(target):
        raise bad("cards cannot be moved into a filtered deck; build one with decks::create-filtered")
    return bulk("cards::move", args, lambda col, ids: col.set_deck(ids, target))


def flag(args: dict[str, Any]) -> dict[str, Any]:
    value = int(args["flag"])
    return bulk("cards::flag", args, lambda col, ids: col.set_user_flag_for_cards(value, ids))


def overwrite(name: str, args: dict[str, Any], act: Any) -> dict[str, Any]:
    """A card action that loses the cards' schedule: only on the cards the person read about."""
    col = STORE.need()
    ids = selected(col, args, notes=False)
    hold(col, ids, args, notes=False)

    def run(col: Collection) -> dict[str, Any]:
        out = act(col, ids)
        count = getattr(out, "count", None)
        return changed(ids, int(count) if count is not None else len(ids))

    return STORE.write(name, run)


def overwrite_preview(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    return previewed(col, selected(col, args, notes=False), notes=False)


def reschedule(args: dict[str, Any]) -> dict[str, Any]:
    days = str(args["days"])
    return overwrite("cards::reschedule", args, lambda col, ids: col.sched.set_due_date(ids, days))


def forget(args: dict[str, Any]) -> dict[str, Any]:
    keep_position = bool(args.get("restore_position", True))
    reset_counts = bool(args.get("reset_counts", False))
    return overwrite(
        "cards::forget",
        args,
        lambda col, ids: col.sched.schedule_cards_as_new(ids, restore_position=keep_position, reset_counts=reset_counts),
    )
