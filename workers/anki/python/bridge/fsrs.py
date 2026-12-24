"""FSRS, the scheduler Anki offers beside SM-2: switching it on or off, and fitting its parameters
to a preset's review history, as Anki's deck options do. Both sync normally."""

from __future__ import annotations

import json
from typing import Any

from anki.collection import Collection
from anki.deck_config_pb2 import UpdateDeckConfigsMode

from .core import Fail, bad, not_approved
from .decks import own_deck_id
from .store import STORE
from .transfer import trial


def apply(col: Collection, did: int, *, fsrs: bool, params: dict[int, list[float]] | None = None) -> None:
    """Saves the deck options as Anki's options screen does, with FSRS on or off."""
    current = col._backend.get_deck_configs_for_update(did)  # noqa: SLF001 - the options screen's own call
    # Anki puts the deck on the last preset in this list: keep it on its own one.
    configs = sorted(
        (each.config for each in current.all_config),
        key=lambda config: config.id == current.current_deck.config_id,
    )
    for config in configs:
        if params is not None and config.id in params:
            del config.config.fsrs_params_6[:]
            config.config.fsrs_params_6.extend(params[config.id])
    col._backend.update_deck_configs(  # noqa: SLF001
        target_deck_id=did,
        configs=configs,
        removed_config_ids=[],
        mode=UpdateDeckConfigsMode.UPDATE_DECK_CONFIGS_MODE_NORMAL,
        card_state_customizer=current.card_state_customizer,
        limits=current.current_deck.limits,
        new_cards_ignore_review_limit=current.new_cards_ignore_review_limit,
        fsrs=fsrs,
        apply_all_parent_limits=current.apply_all_parent_limits,
        fsrs_reschedule=False,
        fsrs_health_check=False,
    )


def kept(data: str) -> dict[str, Any]:
    """What Anki keeps of a card beside its schedule. An older Anki left the text empty where this
    one writes {}, and the order of its names says nothing."""
    try:
        read = json.loads(data or "{}")
    except ValueError:
        read = data
    return read if isinstance(read, dict) else {"": read}


def memory(col: Collection) -> dict[int, str]:
    """What FSRS remembers of each card: its stability and difficulty."""
    cards = {int(card): kept(data) for card, data in col.db.all("select id, data from cards")}
    return {card: json.dumps([data.get("s"), data.get("d")]) for card, data in cards.items()}


def differing(one: dict[int, str], other: dict[int, str]) -> int:
    return sum(1 for card, was in one.items() if other.get(card) != was)


def whole(col: Collection) -> dict[int, tuple[str, dict[str, Any]]]:
    """Everything a switch may touch on each card: its schedule, and what is kept beside it."""
    rows = col.db.all("select id, type, queue, due, ivl, factor, reps, lapses, odue, odid, data from cards")
    return {int(card): (json.dumps(schedule), kept(data)) for card, *schedule, data in rows}


# What the deck options say, which Anki copies onto the card; 25.02 and older kept no decay there.
FROM_OPTIONS = {"dr", "decay"}
# Anki rounds what it stores at every answer, and that adds up: what comes back no further off than
# this (or, for the stability, half a percent of it) is the same memory.
STABILITY, DIFFICULTY = 0.005, 0.01


def near(one: Any, other: Any, least: float, share: float = 0) -> bool:
    if isinstance(one, (int, float)) and isinstance(other, (int, float)):
        return abs(one - other) <= max(least, share * abs(one))
    return one == other


def comes_back(was: tuple[str, dict[str, Any]], now: tuple[str, dict[str, Any]] | None) -> bool:
    """Whether a card has again what it had, but for the last digits of what FSRS remembers."""
    if now is None or was[0] != now[0]:
        return False
    before, after = was[1], now[1]
    apart = {"s", "d"} | FROM_OPTIONS
    return (
        near(before.get("s"), after.get("s"), STABILITY, share=0.005)
        and near(before.get("d"), after.get("d"), DIFFICULTY)
        and all(before.get(name) == after.get(name) for name in (before.keys() | after.keys()) - apart)
    )


def is_on(col: Collection) -> bool:
    return bool(col.get_config("fsrs", False))


def switched(enabled: bool) -> dict[str, int]:
    """What switching does, asked of a copy: how many cards' memory it changes, and how many do not
    come back as they are now when it is switched back. Anki works a card's memory out again from its
    entries in the review log here, so one with only a part of them gets another than it had, and
    one with only a manual reschedule gets none."""
    with trial() as copy:
        was, before = whole(copy), memory(copy)
        apply(copy, 1, fsrs=enabled)
        cards = differing(before, memory(copy))
        apply(copy, 1, fsrs=not enabled)
        back = whole(copy)
        lost = sum(1 for card, had in was.items() if not comes_back(had, back.get(card)))
        return {"cards": cards, "cards_lost": lost}


def write_switch(operation: str, enabled: bool) -> dict[str, Any]:
    def run(col: Collection) -> dict[str, Any]:
        apply(col, 1, fsrs=enabled)
        return {"fsrs": is_on(col)}

    return STORE.write(operation, run)


def set_fsrs(args: dict[str, Any]) -> dict[str, Any]:
    """Switches FSRS on when switching it off again would give everything back; the rest asks."""
    enabled = bool(args["enabled"])
    if is_on(STORE.need()) == enabled:
        return {"fsrs": enabled}
    if not enabled or switched(enabled)["cards_lost"] > 0:
        raise Fail("AsksFirst", function_id="anki::fsrs::switch")
    return write_switch("fsrs::set", enabled)


def switch_preview(args: dict[str, Any]) -> dict[str, Any]:
    enabled = bool(args["enabled"])
    if is_on(STORE.need()) == enabled:
        raise bad(f"FSRS is {'on' if enabled else 'off'} already")
    return switched(enabled)


def switch(args: dict[str, Any]) -> dict[str, Any]:
    if switch_preview(args) != {"cards": args.get("cards_now"), "cards_lost": args.get("cards_lost_now")}:
        raise not_approved("cards")
    return write_switch("fsrs::switch", bool(args["enabled"]))


def fit(col: Collection, deck: str) -> tuple[int, dict[str, Any], list[float]]:
    """FSRS's parameters fitted to the review history of the decks sharing a deck's preset: the same
    reviews always give the same ones."""
    did = own_deck_id(col, deck)
    if col.decks.is_filtered(did):
        raise bad("a filtered deck has no option preset; its cards' home decks do")
    conf = col.decks.config_dict_for_deck_id(did)
    decks = [int(each) for each in col.decks.decks_using_config(conf)]
    relearning = len((conf.get("lapse") or {}).get("delays") or [])
    fitted = col._backend.compute_fsrs_params(  # noqa: SLF001 - the options screen's own call
        search=f"did:{','.join(map(str, decks))}",
        current_params=list(conf.get("fsrsParams6") or []),
        ignore_revlogs_before_ms=0,
        num_of_relearning_steps=relearning,
        health_check=False,
    )
    params = list(fitted.params)
    if not params:
        raise bad(f"too few reviews to fit FSRS for the preset {conf['name']!r} ({fitted.fsrs_items})")
    return int(conf["id"]), {
        "decks": len(decks),
        "params": [round(value, 4) for value in params],
        "preset": conf["name"],
        "reviews": int(fitted.fsrs_items),
    }, params


def fitting(deck: str) -> tuple[int, dict[str, Any], list[float]]:
    """The fit, with how many cards' memory it changes, asked of a copy."""
    preset, found, params = fit(STORE.need(), deck)
    with trial() as copy:
        before = memory(copy)
        apply(copy, own_deck_id(copy, deck), fsrs=is_on(copy), params={preset: params})
        cards = differing(before, memory(copy))
    return preset, {**found, "cards": cards}, params


def optimize_preview(args: dict[str, Any]) -> dict[str, Any]:
    return fitting(args["deck"])[1]


def optimize(args: dict[str, Any]) -> dict[str, Any]:
    preset, found, params = fitting(args["deck"])
    if found != {name: args.get(f"{name}_now") for name in found}:
        raise not_approved("preset")

    def run(col: Collection) -> dict[str, Any]:
        apply(col, own_deck_id(col, args["deck"]), fsrs=is_on(col), params={preset: params})
        return {"params": found["params"], "preset": found["preset"]}

    return STORE.write("fsrs::optimize", run)
