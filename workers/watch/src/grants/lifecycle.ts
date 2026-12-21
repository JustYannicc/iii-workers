// One grant attempt's life after planning: wait out live requests, start once, settle, and
// reconcile. Every move is fenced by the router's lease (transitions.ts, drain.ts).
import { Effect } from "effect";
import type { SqlClient, SqlError } from "effect/sql";

import { drainGrantAttempt, releaseExpiredDrain } from "./drain.ts";
import type { GrantDrain } from "./drain.ts";
import type { GrantLease, GrantUnavailable } from "./fence.ts";
import type {
  BankedGrant,
  GrantDecision,
  GrantForecast,
  GrantProviderObservation,
} from "./policy.ts";
import { classifyGrantReconciliation } from "./reconcile.ts";
import { findActiveGrantAttempt, findGrantAttempt } from "./store.ts";
import type {
  GrantAttempt,
  GrantAttemptState,
  PrepareGrantAttempt,
  Reconciliation,
} from "./store.ts";
import {
  abandonGrantAttempt,
  moveGrantAttempt,
  startGrantAttempt,
} from "./transitions.ts";

type Failure = SqlError.SqlError | GrantUnavailable;

export type RedemptionResult = "accepted" | "rejected" | "unknown";

export interface GrantIntegration {
  /** Reads account inventory, eligibility, permission, quota and reset data afresh. */
  readonly inspect: (
    accountId: string,
    grantId: string
  ) => Effect.Effect<GrantForecast>;
  /** Performs the one redemption attempt. Network ambiguity must return `unknown`. */
  readonly redeem: (
    grant: BankedGrant,
    attemptId: string
  ) => Effect.Effect<RedemptionResult>;
  /** Reads provider state to establish whether a prior attempt applied. */
  readonly reconcile: (
    attempt: GrantAttempt
  ) => Effect.Effect<GrantProviderObservation>;
}

export type GrantExecutionResult =
  | { readonly kind: "skipped"; readonly decision: GrantDecision }
  | {
      readonly kind: "wait";
      readonly until: number;
      readonly attemptId?: string;
    }
  | { readonly kind: "stale"; readonly decision: GrantDecision }
  | { readonly kind: "account_busy"; readonly attempt: GrantAttempt }
  /** The drain bound ran out before the account's live requests finished. Nothing was sent. */
  | { readonly kind: "abandoned"; readonly attempt: GrantAttempt }
  /** The provider's answer is unknown. Held for an operator, never retried. */
  | { readonly kind: "uncertain"; readonly attempt: GrantAttempt }
  | { readonly kind: "confirmed"; readonly attempt: GrantAttempt }
  | { readonly kind: "not_applied"; readonly attempt: GrantAttempt }
  | { readonly kind: "quarantined"; readonly attempt: GrantAttempt };

const TERMINAL: ReadonlySet<GrantAttemptState> = new Set([
  "reconciled",
  "not_applied",
]);
// Only an accepted redemption is reconciled automatically. `uncertain` and `quarantined` wait
// for an operator, and `started` without an answer becomes `uncertain` on recovery.
const RECONCILABLE: readonly GrantAttemptState[] = ["pending_reconciliation"];

/** What one execution needs: the provider boundary, the router's lease and the drain. */
export interface Run {
  readonly integration: GrantIntegration;
  readonly lease: GrantLease;
  readonly drain: GrantDrain;
  readonly now: () => number;
}

type Step<A> = Effect.Effect<A, Failure, SqlClient.SqlClient>;

const reread = (run: Run, attempt: GrantAttempt) =>
  findGrantAttempt(
    run.lease.pool,
    attempt.provider,
    attempt.accountId,
    attempt.grantId
  );

const settle = (
  run: Run,
  attempt: GrantAttempt,
  to: GrantAttemptState,
  reconciliation: Reconciliation,
  quarantineReason?: string
): Step<GrantAttempt> =>
  Effect.gen(function* settleAttempt() {
    const moved = yield* moveGrantAttempt(run.lease, attempt, {
      at: run.now(),
      from: RECONCILABLE,
      quarantineReason,
      reconciliation,
      to,
    });
    return moved ?? (yield* reread(run, attempt)) ?? attempt;
  });

/** Reports where an attempt stands, reconciling only an accepted redemption. */
export const reconcileAttempt = (
  run: Run,
  attempt: GrantAttempt
): Step<GrantExecutionResult> =>
  Effect.gen(function* reconcileAttemptRun() {
    if (TERMINAL.has(attempt.state)) {
      return attempt.state === "reconciled"
        ? { attempt, kind: "confirmed" }
        : { attempt, kind: "not_applied" };
    }
    if (attempt.state === "uncertain") {
      return { attempt, kind: "uncertain" };
    }
    if (attempt.state === "quarantined") {
      return { attempt, kind: "quarantined" };
    }
    if (!RECONCILABLE.includes(attempt.state)) {
      // Draining, prepared or started: another execution owns it right now.
      return { attempt, kind: "account_busy" };
    }
    const observed = classifyGrantReconciliation(
      attempt,
      yield* run.integration.reconcile(attempt)
    );
    if (observed === "applied") {
      return {
        attempt: yield* settle(run, attempt, "reconciled", observed),
        kind: "confirmed",
      };
    }
    if (observed === "not_applied") {
      return {
        attempt: yield* settle(run, attempt, "not_applied", observed),
        kind: "not_applied",
      };
    }
    const held = yield* settle(
      run,
      attempt,
      "quarantined",
      observed,
      "provider_state_inconclusive"
    );
    return { attempt: held, kind: "quarantined" };
  });

export type PriorAttemptResult =
  | { readonly kind: "continue"; readonly attempt: GrantAttempt | undefined }
  | { readonly kind: "finished"; readonly result: GrantExecutionResult };

/** Finds what earlier work on this account or grant means for a new execution. */
export const lookupPriorAttempt = (
  run: Run,
  provider: string,
  accountId: string,
  grantId: string
): Step<PriorAttemptResult> =>
  Effect.gen(function* lookupPriorAttemptRun() {
    // A drain past its bound whose waiter stopped would otherwise answer busy until a sweep.
    yield* releaseExpiredDrain(run.lease, accountId, run.now());
    const active = yield* findActiveGrantAttempt(run.lease.pool, accountId);
    const same =
      active !== undefined &&
      active.provider === provider &&
      active.grantId === grantId;
    if (
      active !== undefined &&
      active.provider !== provider &&
      active.state !== "prepared"
    ) {
      // Another provider's attempt: this integration cannot read its state, so wait for it.
      // A `prepared` one was never sent and is released below like any other grant's.
      return {
        kind: "finished",
        result: { attempt: active, kind: "account_busy" },
      };
    }
    if (active !== undefined && !same) {
      if (active.state !== "prepared") {
        return {
          kind: "finished",
          result: yield* reconcileAttempt(run, active),
        };
      }
      // Never sent: release it so this grant may drain instead.
      const released = yield* abandonGrantAttempt(run.lease, active, run.now());
      if (released === undefined) {
        return {
          kind: "finished",
          result: { attempt: active, kind: "account_busy" },
        };
      }
    }
    if (active !== undefined && same && active.state !== "prepared") {
      return { kind: "finished", result: yield* reconcileAttempt(run, active) };
    }
    const existing = yield* findGrantAttempt(
      run.lease.pool,
      provider,
      accountId,
      grantId
    );
    if (existing !== undefined && TERMINAL.has(existing.state)) {
      return {
        kind: "finished",
        result: yield* reconcileAttempt(run, existing),
      };
    }
    return { attempt: existing, kind: "continue" };
  });

export type PreparedResult =
  | { readonly kind: "ready"; readonly attempt: GrantAttempt }
  | { readonly kind: "finished"; readonly result: GrantExecutionResult };

/**
 * Reaches `prepared` only through a drain: a `draining` row, then `prepared` in a transaction
 * that counted no live holds on the account. A bound that runs out abandons the attempt.
 */
export const prepareAttempt = (
  run: Run,
  existing: GrantAttempt | undefined,
  input: PrepareGrantAttempt
): Step<PreparedResult> =>
  Effect.gen(function* prepareAttemptRun() {
    if (
      existing?.state === "prepared" &&
      existing.generation === run.lease.generation
    ) {
      return { attempt: existing, kind: "ready" };
    }
    if (existing !== undefined) {
      return {
        kind: "finished",
        result: yield* reconcileAttempt(run, existing),
      };
    }
    const drained = yield* drainGrantAttempt(
      run.lease,
      run.drain,
      input,
      run.now
    );
    if (drained.kind === "prepared") {
      return { attempt: drained.attempt, kind: "ready" };
    }
    if (drained.kind === "abandoned") {
      return {
        kind: "finished",
        result: { attempt: drained.attempt, kind: "abandoned" },
      };
    }
    if (
      drained.attempt.provider !== input.provider ||
      drained.attempt.grantId !== input.grantId
    ) {
      return {
        kind: "finished",
        result: { attempt: drained.attempt, kind: "account_busy" },
      };
    }
    return {
      kind: "finished",
      result: yield* reconcileAttempt(run, drained.attempt),
    };
  });

/** Gives up a prepared attempt before its call, or reports whatever it became meanwhile. */
export const abandonPrepared = (
  run: Run,
  attempt: GrantAttempt,
  result: GrantExecutionResult
): Step<GrantExecutionResult> =>
  Effect.gen(function* abandonPreparedRun() {
    if (
      (yield* abandonGrantAttempt(run.lease, attempt, run.now())) !== undefined
    ) {
      return result;
    }
    const latest = yield* reread(run, attempt);
    return latest === undefined ? result : yield* reconcileAttempt(run, latest);
  });

/**
 * Commits `started`, makes the one provider call, and records its answer: accepted or rejected
 * waits for reconciliation, unknown is `uncertain` and held for an operator.
 */
export const startOnceAndReconcile = (
  run: Run,
  decision: GrantDecision,
  attempt: GrantAttempt,
  grant: BankedGrant
): Step<GrantExecutionResult> =>
  Effect.gen(function* startOnceAndReconcileRun() {
    const began = yield* startGrantAttempt(run.lease, attempt, run.now());
    if (began === undefined) {
      const latest = yield* reread(run, attempt);
      return latest === undefined
        ? { decision, kind: "stale" }
        : yield* reconcileAttempt(run, latest);
    }
    const outcome = yield* run.integration.redeem(grant, attempt.attemptId);
    const settled = yield* moveGrantAttempt(run.lease, began, {
      at: run.now(),
      from: ["started"],
      redemptionOutcome: outcome === "unknown" ? "uncertain" : outcome,
      // A definite answer is checked against provider state; only an unknown one is held.
      to: outcome === "unknown" ? "uncertain" : "pending_reconciliation",
    });
    const latest = settled ?? (yield* reread(run, began));
    return latest === undefined
      ? { attempt: began, kind: "uncertain" }
      : yield* reconcileAttempt(run, latest);
  });
