/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The shapes of changes(): what a worker gives it, what a poll answers, and what a look says.
import type { Duration, Effect } from "effect";
import { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";

import type { Owner } from "./owner.ts";

/**
 * The poll could not read the service now. The next tick waits at least `retry_after_ms`, a day at
 * most.
 */
export class PollFailed extends Schema.TaggedError<PollFailed>()("PollFailed", {
  reason: Schema.String,
  retry_after_ms: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
  ),
}) {}

/**
 * A service's refusal as a poll says it, the wait it asked for kept: connect's `ServiceRefused`
 * carries its Retry-After as `retry_after`, in seconds.
 */
export const refusedPoll = (error: {
  readonly message: string;
  readonly retry_after?: number | undefined;
}) =>
  error.retry_after === undefined
    ? new PollFailed({ reason: error.message })
    : new PollFailed({
        reason: error.message,
        retry_after_ms: error.retry_after * 1000,
      });

/** Why a poll started again from now, though it had a cursor. */
export const RestartReason = Schema.Literals([
  // The service no longer accepts the cursor (a sync token expired, an answer that is a full sync).
  "token_dropped",
  // The cursor was another account's.
  "account_changed",
  // A setting the cursor depends on changed (which calendar, which list).
  "settings_changed",
]);
export type RestartReason = typeof RestartReason.Type;

/** What one poll found: the changes since `cursor`, oldest first, and where the next one starts. */
export interface Poll<C> {
  readonly changes: readonly C[];
  readonly cursor: string;
  /** The service has more after this page: poll again now instead of waiting a tick. */
  readonly more?: boolean;
  /**
   * The poll could not use the cursor and starts again from now: `cursor` is where now is, and
   * `changes` is empty. The look raises nothing and says why on its wide event.
   */
  readonly restarted?: RestartReason | undefined;
  /**
   * The connected account this was read from. Kept beside the cursor, so the records go when the
   * person removes the account: hand `kept` to `forgetsRemoved` (package removed-accounts).
   */
  readonly owner?: Owner | undefined;
  /** What the poll skipped because it could not read it, said on the wide event. */
  readonly unreadable?: readonly string[] | undefined;
  /** Codes of the worker's own (`beyond_newest`), said beside the helper's, in `said`. */
  readonly said?: readonly string[] | undefined;
}

/** A change as the helper raises it: its `event_id` depends only on the change (README). */
export interface Change {
  readonly event_id: string;
}

export interface ChangesOptions<C extends Change, R, RE> {
  /**
   * The event: `<worker>::on-<thing>`, `private: true`, the change as both input and output.
   * Served here. Its input is what every subscriber sees: what identifies the change, and what
   * is public about it, never private content (a message's text, a health value, a service-side
   * account name, email or id, a membership's amount); the person's own account label may go.
   */
  readonly event: FunctionSpec<C, C, never>;
  /**
   * More events the same look raises, of the same change (an upload, a live stream): served here
   * too, and polled for while any of them is observed. `route` says which event a change goes to.
   */
  readonly also?: readonly FunctionSpec<C, C, never>[];
  readonly route?: (change: C) => FunctionSpec<C, C, never>;
  /**
   * The keys that each keep a record of their own (one per account), read every look: point it
   * at a setting. Each key has its own cursor, counts of attempts, due list and lock, and `poll`
   * is asked once per key; one key failing does not hold the others, and waits by itself, longer
   * each time, before it is asked again. One record, keyed "", unless given.
   */
  readonly keys?: Effect.Effect<readonly string[], never, RE>;
  /**
   * Asks the service what changed since `cursor` (absent the first time: answer only where now
   * is, with no changes). One upstream call. A failure the service asked to be retried later
   * (429, 5xx, a timeout) is a `PollFailed`, with its `Retry-After` when it gave one.
   */
  readonly poll: (
    cursor: string | undefined,
    key: string
  ) => Effect.Effect<Poll<C>, PollFailed, R>;
  /** How long between polls, read before every wait: point it at a setting. Never below 10 s. */
  readonly every: Effect.Effect<Duration.Input, never, RE>;
  /**
   * How many looks a change may stay due before it is passed over, read every look: point it at
   * a setting. 5 unless given; never below 1.
   */
  readonly attempts?: Effect.Effect<number, never, RE>;
  /**
   * How many changes may wait to be raised before a look says `due_full`, read every look: point
   * it at a setting. 1,000 unless given; never below 1. The changes wait at the service, from the
   * held cursor, and a held look never moves the cursor.
   */
  readonly dueLimit?: Effect.Effect<number, never, RE>;
  /**
   * How many raises one look makes at most, read every look: point it at a setting. 25 unless
   * given. The rest stay due, unclaimed, and the look says `more_due` and polls again soon.
   */
  readonly raisesPerLook?: Effect.Effect<number, never, RE>;
  /**
   * How long one look may take, read every look: point it at a setting. Two minutes unless given.
   * A look past it fails, as after a call lost in an engine restart; its lock's lease is this and
   * 30 seconds.
   */
  readonly lookLimit?: Effect.Effect<Duration.Input, never, RE>;
  /**
   * Whether to look only while something observes an event (the default). `false` looks at every
   * tick, for a worker whose starting point or tracking must run with nobody observing.
   */
  readonly whileObserved?: boolean;
  /** Where the cursor is kept in `state`; scope `changes` and the event's id unless given. */
  readonly slot?: { readonly key?: string; readonly scope: string };
}

export const SkipReason = Schema.Literals([
  "nobody observes",
  "already polling",
  "another copy is looking",
  "first poll: starting from now",
  // One of several keys whose last look failed: not asked again before its wait is over.
  "waiting after a refusal",
  // One of several keys that was looked at less than `every` ago, while another reads on.
  "its turn is later",
]);

/** What a look says on its wide event when something did not go as planned. */
export const ProblemCode = Schema.Literals([
  // The engine refused a raise before it reached anyone (`function_not_found`, `FORBIDDEN`): it
  // never landed and stays due, without bound; the look goes on to the next change.
  "raise_refused",
  // A raise failed after it may have landed (`TIMEOUT`, interrupted, its answer lost): it stays
  // due and its try counts towards `attempts`; the look goes on to the next change.
  "raise_failed",
  // A write of the look's records failed: state did not answer (the write may have landed). What
  // the look raised and did not record is raised again by a later look.
  "not_recorded",
  // Another copy of the worker wrote the key's records since this look read them (a compare it
  // lost), or a reset and another look came between this look's reads: this look stops and the
  // other carries on from what it wrote.
  "another_copy",
  // A change that landed (or may have) on `attempts` looks without being recorded: not raised
  // again.
  "gave_up",
  // Started again from now (`restarted` says why).
  "restarted",
  // The poll skipped something it could not read.
  "unreadable",
  // A held look with `dueLimit` or more changes waiting: the cursor stays until they go out.
  "due_full",
  // A first look, or a restart: what exists now is recorded as the starting point, nothing raised.
  "starting_point",
  // The stored record cannot be read: the look stops, raises nothing and moves nothing until a
  // person clears it with `<event>::poll::reset`.
  "record_unreadable",
  // The look made `raisesPerLook` raises and left the rest due, unclaimed: the next look is soon.
  "more_due",
]);
export type ProblemCode = typeof ProblemCode.Type;

// What one look says: one key's.
const lookFields = {
  codes: Schema.optionalKey(Schema.Array(ProblemCode)),
  emitted: Schema.Int,
  // The ids this look gave up on: each reported once, then never raised again.
  gave_up: Schema.optionalKey(Schema.Array(Schema.String)),
  more: Schema.Boolean,
  restarted: Schema.optionalKey(RestartReason),
  // The worker's own codes, as its poll said them.
  said: Schema.optionalKey(Schema.Array(Schema.String)),
  skipped: Schema.optionalKey(SkipReason),
};
export const LookOutput = Schema.Struct(lookFields);
export type LookOutput = typeof LookOutput.Type;

/**
 * What the poll function answers, and its wide event says. With `keys`, the sum of the keys'
 * looks and each look in `looks`, a key that failed with its reason.
 */
export const PollOutput = Schema.Struct({
  ...lookFields,
  looks: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        ...lookFields,
        failed: Schema.optionalKey(Schema.String),
        key: Schema.String,
      })
    )
  ),
});
export type PollOutput = typeof PollOutput.Type;
export type KeyLook = NonNullable<PollOutput["looks"]>[number];

/** `<worker>::on-<thing>` polls with `<worker>::on-<thing>::poll`. */
export const pollId = (eventId: string) => `${eventId}::poll`;
