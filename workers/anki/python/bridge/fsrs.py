"""FSRS, the scheduler Anki offers beside SM-2: switching it on or off, and fitting its parameters
to a preset's review history, as Anki's deck options do. Both sync normally."""

from __future__ import annotations

from typing import Any

from anki.collection import Collection
from anki.deck_config_pb2 import UpdateDeckConfigsMode

from .core import Fail, bad
from .decks import deck_id
from .store import STORE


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


def set_fsrs(args: dict[str, Any]) -> dict[str, Any]:
    enabled = bool(args["enabled"])

    def run(col: Collection) -> dict[str, Any]:
        apply(col, 1, fsrs=enabled)
        return {"fsrs": bool(col.get_config("fsrs", False))}

    return STORE.write("fsrs::set", run)


def optimize(args: dict[str, Any]) -> dict[str, Any]:
    """Fits FSRS's parameters to the review history of the decks sharing a deck's preset."""
    col = STORE.need()
    did = deck_id(col, args["deck"])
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
    params = [round(value, 4) for value in fitted.params]
    result = {"preset": conf["name"], "reviews_used": int(fitted.fsrs_items), "params": params}
    if not params:
        raise Fail("BadInput", reason=f"too few reviews to fit FSRS for the preset {conf['name']!r} ({fitted.fsrs_items})")
    if args.get("dry_run", True):
        return {"dry_run": True, **result}

    def run(col: Collection) -> dict[str, Any]:
        apply(col, did, fsrs=bool(col.get_config("fsrs", False)), params={int(conf["id"]): list(fitted.params)})
        return {"dry_run": False, **result}

    return STORE.write("fsrs::optimize", run)
