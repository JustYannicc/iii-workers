"""Studying outside Anki's apps: the next card, answering it, what is due and when, the review
history and statistics."""

from __future__ import annotations

import time
from typing import Any

from anki.collection import Collection
from anki.scheduler.v3 import CardAnswer

from .cards import day_start, load, view
from .core import Fail, bad, deck_names, iso, parse_iso, plain, text_of
from .decks import deck_id, deck_name, due_tree
from .store import STORE

RATINGS = {"again": CardAnswer.AGAIN, "hard": CardAnswer.HARD, "good": CardAnswer.GOOD, "easy": CardAnswer.EASY}
NAMES = ["again", "hard", "good", "easy"]
KINDS = {0: "learning", 1: "review", 2: "relearning", 3: "filtered", 4: "manual", 5: "rescheduled"}


def deck_ids(col: Collection, name: str | None) -> list[int] | None:
    if not name:
        return None
    return [int(each) for each in col.decks.deck_and_child_ids(deck_id(col, name))]


def within(column: str, ids: list[int] | None) -> str:
    return "" if ids is None else f" and {column} in ({','.join(map(str, ids)) or 0})"


def counts(queued: Any) -> dict[str, int]:
    return {"new": int(queued.new_count), "learning": int(queued.learning_count), "review": int(queued.review_count)}


def next_card(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    # It only reads: choosing another deck is saved in the collection, as in Anki, so it is a write
    # of its own (anki::decks::study), refused here rather than done quietly.
    if args.get("deck") and col.decks.get_current_id() != deck_id(col, args["deck"]):
        current = deck_name(col, col.decks.get_current_id())
        raise bad(f"{args['deck']} is not the deck being studied ({current}); anki::decks::study chooses it")
    queued = col.sched.get_queued_cards(fetch_limit=1)
    deck = deck_name(col, col.decks.get_current_id())
    if not queued.cards:
        return {"deck": deck, "card": None, "buttons": [], "remaining": counts(queued)}
    entry = queued.cards[0]
    card = load(col, entry.card.id)
    question, answer = card.question(), card.answer()
    labels = col.sched.describe_next_states(entry.states)
    return {
        "deck": deck,
        "card": {
            **view(col, card),
            "question": text_of(question),
            "answer": text_of(answer),
            "question_html": question,
            "answer_html": answer,
        },
        "buttons": [{"rating": NAMES[index], "next": plain(label)} for index, label in enumerate(labels)],
        "remaining": counts(queued),
    }


def study(args: dict[str, Any]) -> dict[str, Any]:
    """Chooses the deck to study, saved in the collection as clicking it in Anki does."""
    col = STORE.need()
    did = deck_id(col, args["deck"])
    if col.decks.get_current_id() != did:
        STORE.write("decks::study", lambda col: col.decks.select(did))
    return {"deck": deck_name(col, did), "id": int(did)}


def answer(args: dict[str, Any]) -> dict[str, Any]:
    rating = RATINGS[args["rating"]]

    def run(col: Collection) -> dict[str, Any]:
        card = load(col, int(args["card_id"]))
        if card.queue < 0:
            raise bad("the card is suspended or buried; unsuspend or unbury it first")
        if card.queue in (2, 3) and card.due > col.sched.today:
            raise bad(f"the card is not due until {day_start(col, card.due - col.sched.today)}")
        states = col._backend.get_scheduling_states(card.id)  # noqa: SLF001 - pylib's own scheduler does the same
        card.timer_started = time.time() - float(args.get("seconds") or 0)
        col.sched.answer_card(col.sched.build_answer(card=card, states=states, rating=rating))
        LAST_ANSWER["card"] = int(card.id)
        return {"card": view(col, load(col, card.id)), "rating": args["rating"]}

    return STORE.write("review::answer", run)


# The answer review.answer made last, so review.undo takes back only that answer, never another
# change that happened to be the collection's last.
LAST_ANSWER: dict[str, int] = {}


def undo(args: dict[str, Any]) -> dict[str, Any]:
    card_id = int(args["card_id"])

    def run(col: Collection) -> dict[str, Any]:
        if LAST_ANSWER.get("card") != card_id or col.undo_status().undo != LAST_ANSWER_LABEL:
            raise Fail(
                "NotOffered",
                reason="only the last answer given here can be taken back, while nothing else changed the collection since",
            )
        col.undo()
        LAST_ANSWER.clear()
        return {"card": view(col, load(col, card_id))}

    return STORE.write("review::undo", run)


LAST_ANSWER_LABEL = "Answer Card"


def due(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    ids = deck_ids(col, args.get("deck"))
    decks = [deck for deck in due_tree(col) if ids is None or deck["id"] in ids]
    for deck in decks:
        deck["total"] = deck["new"] + deck["learning"] + deck["review"]
    today = col.sched.today
    days = int(args.get("days") or 7)
    learning = col.db.scalar(f"select min(due) from cards where queue = 1{within('did', ids)}")  # noqa: S608
    rows = dict(
        col.db.all(
            f"select max(due - {today}, 0) as d, count() from cards where queue in (2, 3) and due < {today + days}{within('did', ids)} group by d"  # noqa: S608
        )
    )
    return {
        "decks": decks,
        "next_learning_due": iso(learning) if learning else None,
        "day_ends_at": iso(col.sched.day_cutoff),
        "forecast": [{"date": day_start(col, offset), "in_days": offset, "reviews": int(rows.get(offset, 0))} for offset in range(days)],
    }


def reviews_list(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    where = ["1 = 1"]
    if args.get("card_id"):
        where.append(f"r.cid = {int(args['card_id'])}")
    if args.get("note_id"):
        where.append(f"c.nid = {int(args['note_id'])}")
    ids = deck_ids(col, args.get("deck"))
    if ids is not None:
        where.append(f"c.did in ({','.join(map(str, ids)) or 0})")
    since, until = parse_iso(args.get("since")), parse_iso(args.get("until"))
    if since is not None:
        where.append(f"r.id >= {int(since * 1000)}")
    if until is not None:
        where.append(f"r.id < {int(until * 1000)}")
    clause = " and ".join(where)
    total = int(col.db.scalar(f"select count() from revlog r left join cards c on c.id = r.cid where {clause}") or 0)  # noqa: S608
    limit, offset = int(args.get("limit") or 100), int(args.get("offset") or 0)
    rows = col.db.all(
        f"select r.id, r.cid, c.nid, c.did, r.ease, r.type, r.ivl, r.lastIvl, r.factor, r.time from revlog r left join cards c on c.id = r.cid where {clause} order by r.id desc limit {limit} offset {offset}"  # noqa: S608
    )

    names = deck_names(col)

    def days(interval: int) -> float:
        # Positive intervals are days; negative ones are seconds (learning steps).
        return float(interval) if interval >= 0 else round(-interval / 86400, 4)

    return {
        "reviews": [
            {
                "at": iso(rid / 1000),
                "card_id": int(cid),
                "note_id": int(nid) if nid is not None else None,
                "deck": names.get(int(did), str(did)) if did is not None else None,
                "rating": NAMES[ease - 1] if 1 <= ease <= 4 else None,
                "kind": KINDS.get(kind, str(kind)),
                "interval_days": days(ivl),
                "last_interval_days": days(last),
                "ease": factor / 1000 if factor else None,
                "seconds": round(ms / 1000, 1),
            }
            for rid, cid, nid, did, ease, kind, ivl, last, factor, ms in rows
        ],
        "total": total,
    }


def stats(args: dict[str, Any]) -> dict[str, Any]:
    col = STORE.need()
    ids = deck_ids(col, args.get("deck"))
    period = int(args.get("days") or 30)
    start_today = (col.sched.day_cutoff - 86400) * 1000
    start_period = (col.sched.day_cutoff - 86400 * period) * 1000
    join = f"from revlog r join cards c on c.id = r.cid where r.type in (0, 1, 2, 3){within('c.did', ids)}"
    reviews_today, seconds_today, again_today = col.db.first(
        f"select count(), coalesce(sum(r.time), 0) / 1000.0, coalesce(sum(r.ease = 1), 0) {join} and r.id >= {start_today}"  # noqa: S608
    )
    reviews_period, seconds_period = col.db.first(f"select count(), coalesce(sum(r.time), 0) / 1000.0 {join} and r.id >= {start_period}")  # noqa: S608

    def retention(condition: str) -> float | None:
        passed, total = col.db.first(
            f"select coalesce(sum(r.ease > 1), 0), count() {join} and r.type = 1 and r.id >= {start_period} and {condition}"  # noqa: S608
        )
        return round(passed / total, 4) if total else None

    deck_clause = within("did", ids)
    new, learning, young, mature, suspended, buried, total = col.db.first(
        f"""select coalesce(sum(type = 0 and queue >= 0), 0), coalesce(sum(type in (1, 3) and queue >= 0), 0),
            coalesce(sum(type = 2 and ivl < 21 and queue >= 0), 0), coalesce(sum(type = 2 and ivl >= 21 and queue >= 0), 0),
            coalesce(sum(queue = -1), 0), coalesce(sum(queue in (-2, -3)), 0), count() from cards where 1 = 1{deck_clause}"""  # noqa: S608
    )
    return {
        "deck": args.get("deck"),
        "days": period,
        "today": {"reviews": int(reviews_today), "seconds": round(seconds_today, 1), "again": int(again_today)},
        "period": {
            "reviews": int(reviews_period),
            "seconds": round(seconds_period, 1),
            "reviews_per_day": round(reviews_period / period, 2),
            "retention": retention("1 = 1"),
            "retention_young": retention("r.lastIvl < 21"),
            "retention_mature": retention("r.lastIvl >= 21"),
        },
        "cards": {
            "new": int(new),
            "learning": int(learning),
            "young": int(young),
            "mature": int(mature),
            "suspended": int(suspended),
            "buried": int(buried),
            "total": int(total),
        },
        "studied_today": plain(col.studied_today()),
    }
