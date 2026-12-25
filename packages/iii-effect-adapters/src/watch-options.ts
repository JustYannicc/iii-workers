// What a worker gives `watching` about its thing.
import type { Duration, Effect } from "effect";

import type { Owner } from "./owner.ts";
import type { WatchContract } from "./watch-contract.ts";
import type { Judge, Limits, Seen } from "./watch-record.ts";
import type { Quota } from "./watch-rest.ts";

/** Why a look found nothing. A failure of a `connect` service is one as it is. */
export interface LookFailure {
  readonly _tag?: string | undefined;
  readonly message: string;
  /** How long the service asked to be left alone, in seconds. */
  readonly retry_after?: number | undefined;
  /** The HTTP status, when the service answered with one. */
  readonly status?: number | undefined;
}

const NOT_REACHED = new Set(["CallFailed", "ServiceUnavailable"]);
const ASKS_FOR_TIME = new Set([408, 429]);

/** Whether the service was down or asked for time, rather than answered something unreadable. */
export const isDown = ({ _tag, status }: LookFailure) =>
  (_tag !== undefined && NOT_REACHED.has(_tag)) ||
  (status !== undefined && (status >= 500 || ASKS_FOR_TIME.has(status)));

/** A thing with its account named, and which account that is; undefined when connect gives no id. */
export interface Named<Thing> {
  readonly owner: Owner | undefined;
  readonly thing: Thing;
}

export interface WatchOptions<
  Thing,
  Snapshot,
  E extends LookFailure,
  R,
  RE,
> extends Judge<Snapshot> {
  readonly contract: WatchContract<Thing, Snapshot>;
  /**
   * Reads the thing: one request. `before` is the last look of any watch of it, absent on the
   * first. A thing that was there and is gone is an answer (a snapshot that says so); one that was
   * never there, and the service not answering, are failures.
   */
  readonly look: (
    thing: Thing,
    before: Seen<Snapshot> | undefined
  ) => Effect.Effect<Seen<Snapshot>, E, R>;
  /**
   * The thing with its account named, when the watch starts: which one is the default may change
   * later, and the watch must not go on in another. Asks connect alone, never the service: it runs
   * before the account's wait is looked up. `owner` (`ownerOf` of removed-accounts) says whose the
   * record is; hand `kept` to `forgetsRemoved`, and it goes with the account.
   */
  readonly withAccount?: (
    thing: Thing
  ) => Effect.Effect<Named<Thing>, LookFailure, R>;
  /** The same for what only the service can say, such as which site: not asked during a wait. */
  readonly pin?: (thing: Thing) => Effect.Effect<Thing, E, R>;
  /** How long between two looks at one thing, read before every look. Never below 30 s. */
  readonly every: Effect.Effect<Duration.Input, never, RE>;
  readonly limits?: Partial<Limits>;
  /**
   * Whose requests the service counts together: after a refusal with a wait, all of them wait.
   * `quotaPerAccount()`, shared by the worker's watches; without it each thing waits alone.
   */
  readonly quota?: Quota<Thing>;
}
