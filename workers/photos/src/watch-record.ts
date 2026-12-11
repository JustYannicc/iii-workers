// What photos remembers of each library, in iii's `state` (scope `photos`, one key per library,
// backend and account): the photos its looks listed, those photos::add raised, and the
// photos::on-added events still due, each with the raises it has had. Written by compare-and-set,
// so copies of the worker, and an add and a look at once, never undo each other's.
import { Clock, Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";

import type { Route } from "./route.ts";

const SCOPE = "photos";
// How many ids of a library are remembered: more than a look reads.
export const REMEMBERED = 2000;
// Lost compare-and-set races a write tolerates before it gives up (and the next look repeats).
const ATTEMPTS = 20;

/** The key of one library's record: a change of backend or account starts afresh. */
const keyOf = (route: Route) =>
  `seen:${route.name}:${route.worker}:${route.account ?? ""}`;

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * One photos::on-added event waiting to be raised: the raises counted that may have landed, how
 * many of them are still out (sent, their end not yet recorded), and when the last was counted.
 */
export const DueEvent = Schema.Struct({
  added_by: Schema.NullOr(Schema.String),
  at: Schema.String,
  attempts: Count,
  event_id: Schema.String,
  raised_at: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null))
  ),
  raising: Count.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  source: Schema.Literals(["add", "library"]),
});
export type Due = typeof DueEvent.Type;

/**
 * One library's record. `polled`: the ids the watcher listed (where its next look stops).
 * `added`: the ids photos::add raised since (never raised again, never where a look stops).
 * `due`: the events still to raise. `empty`: a full read found the library empty.
 */
export const Seen = Schema.Struct({
  added: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([]))
  ),
  due: Schema.Array(DueEvent).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([]))
  ),
  empty: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false))
  ),
  polled: Schema.Array(Schema.String),
});
export type SeenRecord = typeof Seen.Type;
const decodeSeen = Schema.decodeUnknownOption(Seen);
const encodeSeen = Schema.encodeSync(Seen);

/** The record photos::add starts when no look has written one: nothing listed yet. */
export const unwritten: SeenRecord = {
  added: [],
  due: [],
  empty: false,
  polled: [],
};

/** Whether no look has listed this library yet: no record, or one only photos::add wrote. */
export const unlooked = (record: SeenRecord | undefined) =>
  record === undefined || (record.polled.length === 0 && !record.empty);

/** Whether two records say the same, as state would compare them. */
export const same = (a: SeenRecord, b: SeenRecord) =>
  JSON.stringify(encodeSeen(a)) === JSON.stringify(encodeSeen(b));

// How long one call to the state worker may take, so a batch of raises and the writes around it
// end well within due-record.ts's lease.
const STATE_TIMEOUT = "5 seconds";

export const seenIn = (route: Route) =>
  call(
    stateGet,
    { key: keyOf(route), scope: SCOPE },
    { timeout: STATE_TIMEOUT }
  ).pipe(
    Effect.map((stored) => ({
      record: Option.getOrUndefined(decodeSeen(stored)),
      stored,
    }))
  );

/** What a change decided: the record to write (none: leave it as it is) and what to act on. */
export interface Decided<A> {
  readonly next: SeenRecord | undefined;
  readonly result: A;
}

/**
 * Change one library's record by compare-and-set. `change` gets the record (undefined when there
 * is none, or what is there cannot be read, which is then replaced) and the time of this attempt,
 * and decides; it runs again on the record another copy wrote when that copy wrote first. Answers
 * whether the decision was written, and the decision itself: what was written is what to act on.
 */
export const update = <A>(
  route: Route,
  change: (record: SeenRecord | undefined, now: number) => Decided<A>
) =>
  Effect.gen(function* updated() {
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const { record, stored } = yield* seenIn(route);
      const decided = change(record, yield* Clock.currentTimeMillis);
      if (decided.next === undefined) {
        return { recorded: true, result: decided.result };
      }
      const swap = {
        key: keyOf(route),
        scope: SCOPE,
        value: encodeSeen(decided.next),
      };
      // Without a record there, only if there is still none. When the answer is lost, the write
      // may have landed: what is there now says whether it did.
      const written = decided.next;
      const swapped = yield* call(
        stateSwap,
        stored === undefined || stored === null
          ? swap
          : { ...swap, expected: stored },
        { timeout: STATE_TIMEOUT }
      ).pipe(
        Effect.map((answer) => answer.swapped),
        Effect.catch(() =>
          seenIn(route).pipe(
            Effect.map(
              ({ record: now }) => now !== undefined && same(now, written)
            )
          )
        )
      );
      if (swapped) {
        return { recorded: true, result: decided.result };
      }
    }
    return { recorded: false, result: undefined };
  }).pipe(
    // The state worker away or slow: nothing is known to be written, which the caller reports.
    Effect.catch(() => Effect.succeed({ recorded: false, result: undefined }))
  );
