/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What changes() keeps in `state` for one key, as two records, each written by its own
// compare-and-set: where the service's changes go on (the cursor), and what is due behind it
// (the tries of each change, the changes raised while the cursor is held, those given up on).
import { Schema } from "effect";

import { Owner } from "./owner.ts";

/** The cursor: the service's place, as the worker's poll gave it. */
export const Place = Schema.Struct({
  cursor: Schema.String,
  // The account it was read from, when the poll said; what is due behind it is that account's too.
  owner: Schema.optionalKey(Owner),
  // Grows by one at every write: a stale read never compares equal to a later record.
  version: Schema.optionalKey(Schema.Int),
});
export type Place = typeof Place.Type;
export const readPlace = Schema.decodeUnknownOption(Place);

/** What is due behind the cursor. Empty once the cursor moves past everything. */
export const Due = Schema.Struct({
  // How many tries each change has had, each claimed right before its raise.
  attempts: Schema.optionalKey(Schema.Record(Schema.String, Schema.Int)),
  // Raised and taken while the cursor is held: not raised again.
  done: Schema.optionalKey(Schema.Array(Schema.String)),
  // Given up on: never raised again, reported once.
  gave_up: Schema.optionalKey(Schema.Array(Schema.String)),
  // The look that wrote it: a look gives a try back only over its own write.
  look: Schema.optionalKey(Schema.String),
  // Grows by one at every write, the emptying ones included: a copy that read the list, stalled,
  // and claims after another copy emptied it never compares equal to the list it read.
  version: Schema.optionalKey(Schema.Int),
  // The cursor's version the list was planned from: a look whose cursor is older stops, one whose
  // cursor is newer (the cursor moved and the list was not emptied after it) starts it afresh.
  cursor_version: Schema.optionalKey(Schema.Int),
});
export type Due = typeof Due.Type;
export const readDue = Schema.decodeUnknownOption(Due);

/** `due` with `id` counted `n` tries, written by `look`. */
export const withTries = (
  due: Due,
  id: string,
  n: number,
  look: string
): Due => ({ ...due, attempts: { ...due.attempts, [id]: n }, look });

/** `due` with `id` raised and taken. */
export const withDone = (due: Due, id: string): Due => ({
  ...due,
  done: [...(due.done ?? []), id],
});

/** `due` with `id` given up on, for good. */
export const withGivenUp = (due: Due, id: string): Due => ({
  ...due,
  gave_up: [...(due.gave_up ?? []), id],
});

/** `due` keeping only what the service still reports; a refused change keeps its entry at 0. */
export const keptFor = (
  due: Due,
  changes: readonly { readonly event_id: string }[]
): Due => {
  const ids = new Set(changes.map((c) => c.event_id));
  const tries = Object.fromEntries(
    Object.entries(due.attempts ?? {}).flatMap((entry) =>
      ids.has(entry[0]) ? [entry] : []
    )
  );
  const only = (list: readonly string[] | undefined) =>
    (list ?? []).flatMap((id) => (ids.has(id) ? [id] : []));
  const kept: Due = {
    attempts: tries,
    done: only(due.done),
    gave_up: only(due.gave_up),
  };
  return due.look === undefined ? kept : { ...kept, look: due.look };
};
