// The page's state, data and calls, as Effect atoms: no React here, so tests read them directly.
// Each call goes through the worker's own contract (src/contracts.ts), typed failures included.
import * as Atom from "effect/reactivity/Atom";
import { action, noAnswer, query } from "iii-effect-ui";

import {
  DictionaryRefused,
  add,
  approve,
  list,
  onChange,
  remove,
} from "../../src/contracts.ts";

/**
 * Every entry, active and suggested. It reads again whenever the list changes, from this page or
 * anywhere else (a device's suggestion, an import): dictionary::on-change is raised on every change. The page's
 * own calls are named too, so a word removed right before leaving is not back on the next visit.
 */
export const entries = query(list, {}, [onChange, add, approve, remove], {
  unavailable: (failure) =>
    noAnswer(failure) ||
    (failure instanceof DictionaryRefused &&
      (failure.reason === "busy" || failure.reason === "unavailable")),
});

/** The word typed in the add form. */
export const word = Atom.make("");

/** What a recogniser hears instead, typed as phrases separated by commas. */
export const heardAs = Atom.make("");

/** The phrases of `heardAs`, trimmed, the empty ones left out. */
export const phrases = (typed: string): readonly string[] =>
  typed
    .split(",")
    .map((phrase) => phrase.trim())
    .filter((phrase) => phrase !== "");

/** dictionary::add, from the page: the person's own word, active at once. */
export const addWord = action(add);

/** dictionary::approve: a suggestion becomes one of the person's words. */
export const approveWord = action(approve);

/** dictionary::remove: a word, or only its suggestion. */
export const removeWord = action(remove);
