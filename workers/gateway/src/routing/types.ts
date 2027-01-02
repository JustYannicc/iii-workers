import { Schema } from "effect";
import type { Effect, Redacted } from "effect";
import type { SqlClient } from "effect/sql";
import type { Generation } from "iii-effect-adapters/generation";
import type { Questions } from "iii-effect-adapters/questions";
import type { Route, Scope } from "pool-routing";

import type { Costs } from "./costs.ts";

/** The fields used from the private verifier. Never deserialize these from relay requests. */
export interface Principal {
  readonly caller: string;
  readonly credential: string;
  readonly team: string;
  readonly maxConcurrent: number;
  readonly admin: boolean;
  readonly expiresAt: number;
  readonly entitlements: readonly (Scope & { readonly provider: string })[];
}
export interface Model {
  readonly provider: string;
  readonly model: string;
}
export interface Request {
  /** Cancels a queue wait only, never a reservation or settlement write. */
  readonly signal?: AbortSignal;
  readonly metered?: boolean;
  readonly provider?: string | undefined;
  readonly model: string;
  readonly sessionId?: string | undefined;
  readonly estimate: Readonly<Record<string, number>>;
  readonly principal: Principal;
  readonly verify: Effect.Effect<Principal, unknown>;
  /** What takes long, before the turn. Repeat it before sending: the queue can
   * have taken seconds since. */
  readonly prepare?: Effect.Effect<void, RoutingError>;
}
export interface Ticket extends Model {
  readonly id: string;
  readonly account: string;
  readonly attempt: 1 | 2;
  readonly peakStreams: number;
}
export interface Rejection {
  readonly kind: "rejected";
  readonly retryAfterSeconds: number;
  /** The sidecar refused on its own quota evidence. No provider was asked. */
  readonly unsent?: true;
}
/** Refused before the send only because the account began to renew its
 * sign-in. It is back in a moment, and nothing has left. */
export interface Renewing {
  readonly kind: "never_dispatched";
  readonly renewing: true;
}
/** The proxy refused before the request left it. That says nothing against the
 * account, which is back in a moment. */
export interface Refused {
  readonly kind: "never_dispatched";
  readonly refused: true;
}
export type Outcome =
  | Rejection
  /** The relay positively established that this attempt never reached dispatch. */
  | {
      readonly kind: "never_dispatched";
      readonly renewing?: true;
      readonly refused?: true;
    }
  | {
      readonly kind: "interrupted";
      /** An error status came back instead of an answer. */
      readonly failed?: true;
    }
  | {
      readonly kind: "completed";
      readonly actual?: Readonly<Record<string, number>> | undefined;
    };
/** Refused before any answer, so another account may still serve the turn. */
export const reselectable = (
  outcome: Outcome
): outcome is Rejection | Renewing | Refused =>
  outcome.kind === "rejected" ||
  (outcome.kind === "never_dispatched" &&
    (outcome.renewing === true || outcome.refused === true));
export type Hook = Effect.Effect<void, unknown, SqlClient.SqlClient>;
export interface Slot {
  readonly provider: string;
  readonly account: string;
}
/** An account kept out for now. `renewing` says that a renewal of its sign-in
 * is under way and nothing else is known against it. */
export interface Exclusion extends Slot {
  readonly renewing?: true;
}
/** An exclusion with this provider blocks its account on every provider. */
export const anyProvider = "*";
/** Whether an exclusion blocks this provider's account. */
export const blocks = (exclusion: Slot, slot: Slot) =>
  exclusion.account === slot.account &&
  (exclusion.provider === slot.provider || exclusion.provider === anyProvider);
export interface RouterOptions {
  /** Check admission prerequisites under the pool lock, without gating settlement. */
  readonly admissionCheck?: Hook;
  /** Opt into grant coordination. Verify the store and read exclusions under the pool lock. */
  readonly grantExclusions?: Effect.Effect<
    readonly Exclusion[],
    unknown,
    SqlClient.SqlClient
  >;
  readonly pool: string;
  readonly generation: number;
  /** Check the task's original generation using the current SQL transaction. */
  readonly check: Hook;
  /** The lease behind `check`. With it a write's first and last check travel with
   * its first reads and its last writes. */
  readonly lease?: Generation;
  /** What `admissionCheck` and then `grantExclusions` answer, as questions that
   * travel with the route state's lock. Used in place of those two. */
  readonly exclusions?: Questions<
    readonly Exclusion[],
    unknown,
    SqlClient.SqlClient
  >;
  readonly inventory: Effect.Effect<readonly Route[], unknown>;
  /** Only service slots marked inactive by the trusted operator configuration. */
  readonly inactiveAccounts?: readonly string[];
  /** What requests were seen to take. Without it every one books the estimate. */
  readonly costs?: Costs;
  readonly key: Redacted.Redacted;
  readonly maxQueue: number;
  readonly maxWaitMs: number;
  readonly pinMs: number;
  readonly maxAgeMs: number;
  /** Told each time a request was booked or settled for good, or was refused
   * under the lock because the accounts are full. */
  readonly onDecided?: () => void;
}
export class RoutingError extends Schema.TaggedError<RoutingError>()(
  "RoutingError",
  {
    reason: Schema.Literals([
      "model_unavailable",
      "capacity",
      "queue_full",
      "denied",
      "forbidden",
      "rate_limited",
      "conflict",
      "unavailable",
    ]),
    retryAfterSeconds: Schema.Int,
    // Only a provider limit or full account slots establish blocked demand.
    accountLimit: Schema.optionalKey(Schema.Literal(true)),
    // The caller has as many requests running as one person may.
    ownLimit: Schema.optionalKey(Schema.Literal(true)),
    // On a second choice: when another account is known to be back. The hint
    // above can be just a moment to look again.
    backInSeconds: Schema.optionalKey(Schema.Int),
    inventory: Schema.optionalKey(
      Schema.Literals(["unreadable", "timeout", "renewing"])
    ),
  }
) {}
/** The place is free the moment one of the caller's own answers ends. A longer
 * wait would leave it empty. */
export const ownLimit = () =>
  new RoutingError({
    reason: "capacity",
    ownLimit: true,
    retryAfterSeconds: 1,
  });
export const refusal = (
  reason: RoutingError["reason"],
  retryAfterSeconds = 1
) => new RoutingError({ reason, retryAfterSeconds });
