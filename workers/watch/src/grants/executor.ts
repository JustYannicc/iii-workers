import { Effect, Exit } from "effect";
import type { SqlClient, SqlError } from "effect/sql";

import type { GrantDrain } from "./drain.ts";
import type { GrantLease, GrantUnavailable } from "./fence.ts";
import {
  abandonPrepared,
  lookupPriorAttempt,
  prepareAttempt,
  reconcileAttempt,
  startOnceAndReconcile,
} from "./lifecycle.ts";
import type {
  GrantExecutionResult,
  GrantIntegration,
  Run,
} from "./lifecycle.ts";
import type {
  BankedGrant,
  GrantDecision,
  GrantForecast,
  GrantProviderSnapshot,
} from "./policy.ts";
import { evaluateGrantPolicy, grantSnapshots } from "./policy.ts";
import { recordGrantDecisionAudit } from "./store.ts";
import type { GrantAttempt, GrantDecisionAudit } from "./store.ts";
import {
  abandonGrantAttempt,
  recoverGrantAttempts as recoverAttempts,
} from "./transitions.ts";

type Failure = SqlError.SqlError | GrantUnavailable;

/**
 * Runtime supplies its shared provider/account fence. It must remain held across inspect, durable
 * attempt creation, provider call and reconciliation, and it must serialize all grants for one
 * account across worker restarts and concurrent instances.
 */
export type GrantFence = <A, E, R>(
  key: string,
  effect: Effect.Effect<A, E, R>
) => Effect.Effect<A, E, R>;

export interface GrantCoordinatorOptions {
  readonly fence: GrantFence;
  /** The router's lease token. Every move of an attempt is checked against it. */
  readonly lease: GrantLease;
  /** How a redemption waits out live requests on its account. */
  readonly drain: GrantDrain;
  readonly now?: () => number;
  readonly newId?: () => string;
}

const decisionAudit = (
  decision: GrantDecision,
  options: Required<Pick<GrantCoordinatorOptions, "newId" | "now">>,
  reason: string = decision.reason
): GrantDecisionAudit => {
  const redeem = decision.kind === "redeem" ? decision : undefined;
  const blockedDemand = decision.kind === "hold" ? decision.blockedDemand : 0;
  return {
    accountId: redeem?.accountId ?? null,
    blockedDemandAfter: redeem?.blockedDemandAfter ?? blockedDemand,
    blockedDemandBefore: redeem?.blockedDemandBefore ?? blockedDemand,
    decision: decision.kind,
    decisionId: options.newId(),
    expectedBlockedEvents: redeem?.expectedBlockedEvents ?? 0,
    grantId: redeem?.grantId ?? null,
    provider: redeem?.provider ?? null,
    reason,
    redeemAt: redeem?.redeemAt ?? null,
    recordedAt: options.now(),
  };
};

// One account, whatever the provider: routing excludes the whole account while any grant runs.
const fenceKey = (accountId: string) =>
  JSON.stringify(["watch-grant", accountId]);

const decisionFromForecast = (
  forecast: GrantForecast,
  provider: string,
  accountId: string,
  grantId: string
) => {
  const grant = forecast.grants.find(
    (candidate) =>
      candidate.provider === provider &&
      candidate.accountId === accountId &&
      candidate.grantId === grantId
  );
  return { decision: evaluateGrantPolicy(forecast), grant };
};

type PlannedGrant = Extract<GrantDecision, { readonly kind: "redeem" }>;

type PlanStatus =
  | {
      readonly kind: "ready";
      readonly decision: PlannedGrant;
      readonly grant: BankedGrant;
      readonly forecast: GrantForecast;
    }
  | { readonly kind: "finished"; readonly result: GrantExecutionResult };

const currentEligibility = (
  grant: BankedGrant,
  redeemAt: number,
  currentTime: number
):
  | { readonly kind: "ready" }
  | { readonly kind: "wait"; readonly until: number }
  | { readonly kind: "stale" } => {
  if (redeemAt > currentTime) {
    return { kind: "wait", until: redeemAt };
  }
  if (
    !grant.eligibleAt.some((eligibleAt) => eligibleAt <= currentTime) ||
    currentTime + grant.redemptionLatencyMs > grant.expiresAt ||
    grant.offerKind !== "banked" ||
    grant.unattendedPermission !== "allowed" ||
    !grant.semanticsVerified
  ) {
    const [waitUntil] = grant.eligibleAt
      .filter((eligibleAt) => eligibleAt > currentTime)
      .toSorted((left, right) => left - right);
    return waitUntil !== undefined && waitUntil < grant.expiresAt
      ? { kind: "wait", until: waitUntil }
      : { kind: "stale" };
  }
  return { kind: "ready" };
};

const planFreshGrant = (
  provider: string,
  accountId: string,
  grantId: string,
  integration: GrantIntegration,
  now: () => number,
  options: Required<Pick<GrantCoordinatorOptions, "newId" | "now">>
): Effect.Effect<PlanStatus, SqlError.SqlError, SqlClient.SqlClient> =>
  Effect.gen(function* planFreshGrantRun() {
    const forecast = yield* integration.inspect(accountId, grantId);
    const { decision, grant } = decisionFromForecast(
      forecast,
      provider,
      accountId,
      grantId
    );
    if (
      decision.kind !== "redeem" ||
      decision.provider !== provider ||
      decision.accountId !== accountId ||
      decision.grantId !== grantId ||
      grant === undefined ||
      grant.provider !== provider
    ) {
      yield* recordGrantDecisionAudit(
        decisionAudit(decision, options, "stale_before_redemption")
      );
      return { kind: "finished", result: { decision, kind: "stale" } };
    }

    const eligibility = currentEligibility(grant, decision.redeemAt, now());
    if (eligibility.kind === "wait") {
      yield* recordGrantDecisionAudit(
        decisionAudit(decision, options, "wait_until")
      );
      return {
        kind: "finished",
        result: { kind: "wait", until: eligibility.until },
      };
    }
    if (eligibility.kind === "stale") {
      yield* recordGrantDecisionAudit(
        decisionAudit(decision, options, "eligibility_changed")
      );
      return { kind: "finished", result: { decision, kind: "stale" } };
    }
    return { decision, forecast, grant, kind: "ready" };
  });

const sameNumbers = (left: readonly number[], right: readonly number[]) =>
  left.length === right.length &&
  left.every((value, index) => value === right[index]);

const sameStrings = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length &&
  left.every((value, index) => value === right[index]);

const sameGrantTerms = (left: BankedGrant, right: BankedGrant) =>
  left.accountId === right.accountId &&
  left.grantId === right.grantId &&
  left.provider === right.provider &&
  left.offerKind === right.offerKind &&
  left.expiresAt === right.expiresAt &&
  left.redemptionLatencyMs === right.redemptionLatencyMs &&
  left.remainingGrantCount === right.remainingGrantCount &&
  left.unattendedPermission === right.unattendedPermission &&
  left.semanticsVerified === right.semanticsVerified &&
  sameNumbers(left.eligibleAt, right.eligibleAt) &&
  sameStrings(left.scope.models, right.scope.models) &&
  sameStrings(left.scope.windows, right.scope.windows) &&
  left.effects.length === right.effects.length &&
  left.effects.every((effect, index) => {
    const other = right.effects[index];
    return (
      other !== undefined &&
      effect.windowId === other.windowId &&
      effect.units === other.units &&
      effect.reset === other.reset &&
      effect.periodMs === other.periodMs
    );
  });

const sameSnapshot = (
  left: GrantProviderSnapshot,
  right: GrantProviderSnapshot
) =>
  left.remainingGrantCount === right.remainingGrantCount &&
  left.windows.length === right.windows.length &&
  left.windows.every((window) =>
    right.windows.some(
      (other) =>
        other.windowId === window.windowId &&
        other.balance === window.balance &&
        other.nextRefillAt === window.nextRefillAt
    )
  );

const recheckBeforeStart = (
  run: Run,
  requested: PlannedGrant,
  prepared: GrantAttempt,
  initialGrant: BankedGrant,
  options: Required<Pick<GrantCoordinatorOptions, "newId" | "now">>
): Effect.Effect<GrantExecutionResult, Failure, SqlClient.SqlClient> =>
  Effect.gen(function* recheckBeforeStartRun() {
    const fresh = yield* planFreshGrant(
      requested.provider,
      requested.accountId,
      requested.grantId,
      run.integration,
      run.now,
      options
    );
    if (fresh.kind === "finished") {
      return yield* abandonPrepared(run, prepared, fresh.result);
    }

    const freshSnapshots = grantSnapshots(
      fresh.forecast,
      fresh.grant,
      fresh.decision.redeemAt
    );
    if (
      fresh.decision.redeemAt !== requested.redeemAt ||
      !sameGrantTerms(initialGrant, fresh.grant) ||
      !sameSnapshot(prepared.before, freshSnapshots.before) ||
      !sameSnapshot(prepared.expected, freshSnapshots.expected)
    ) {
      yield* recordGrantDecisionAudit(
        decisionAudit(fresh.decision, options, "provider_state_changed")
      );
      return yield* abandonPrepared(run, prepared, {
        decision: fresh.decision,
        kind: "stale",
      });
    }

    const eligibility = currentEligibility(
      fresh.grant,
      fresh.decision.redeemAt,
      run.now()
    );
    if (eligibility.kind === "wait") {
      return yield* abandonPrepared(run, prepared, {
        kind: "wait",
        until: eligibility.until,
      });
    }
    if (eligibility.kind === "stale") {
      return yield* abandonPrepared(run, prepared, {
        decision: fresh.decision,
        kind: "stale",
      });
    }
    return yield* startOnceAndReconcile(
      run,
      fresh.decision,
      prepared,
      fresh.grant
    );
  });

/**
 * Coordinates policy, the SQL attempt ledger and a synthetic provider boundary. A production
 * integration is deliberately not provided until its permission and reset semantics are verified,
 * so nothing outside tests passes `prepared`. Every attempt waits out live requests on its
 * account first, and every move is checked against the router's lease.
 */
export const makeGrantCoordinator = (options: GrantCoordinatorOptions) => {
  const now = options.now ?? Date.now;
  const newId = options.newId ?? (() => globalThis.crypto.randomUUID());
  const required = { newId, now };
  const { drain, lease } = options;

  const execute = (
    requested: GrantDecision,
    integration: GrantIntegration
  ): Effect.Effect<GrantExecutionResult, Failure, SqlClient.SqlClient> => {
    if (requested.kind !== "redeem") {
      return Effect.succeed({ kind: "skipped", decision: requested });
    }
    const run: Run = { drain, integration, lease, now };
    const { accountId, grantId, provider } = requested;
    return options.fence(
      fenceKey(accountId),
      Effect.gen(function* executeUnderFence() {
        const prior = yield* lookupPriorAttempt(
          run,
          provider,
          accountId,
          grantId
        );
        if (prior.kind === "finished") {
          return prior.result;
        }

        const planned = yield* planFreshGrant(
          provider,
          accountId,
          grantId,
          integration,
          now,
          required
        );
        if (planned.kind === "finished") {
          return planned.result;
        }

        const snapshots = grantSnapshots(
          planned.forecast,
          planned.grant,
          planned.decision.redeemAt
        );
        const prepared = yield* prepareAttempt(run, prior.attempt, {
          accountId,
          attemptId: newId(),
          audit: decisionAudit(planned.decision, required),
          before: snapshots.before,
          createdAt: now(),
          expected: snapshots.expected,
          grantId,
          provider,
        });
        if (prepared.kind === "finished") {
          return prepared.result;
        }

        // Until `started` commits nothing was sent: a failure or an interruption in the recheck
        // releases the account rather than leave it excluded. After `started`, the transition
        // table refuses to abandon the attempt. A `prepared` row left by an interruption just
        // before this point is reused or released by the next execution on the account, and
        // abandoned by recovery after a takeover.
        return yield* recheckBeforeStart(
          run,
          planned.decision,
          prepared.attempt,
          planned.grant,
          required
        ).pipe(
          Effect.onExit((exit) =>
            Exit.isFailure(exit)
              ? abandonGrantAttempt(lease, prepared.attempt, now()).pipe(
                  Effect.tapCause(() =>
                    Effect.logWarning("grant_prepared_abandon_failed")
                  ),
                  Effect.ignoreCause
                )
              : Effect.void
          )
        );
      })
    );
  };

  /** After a takeover: settle what an older generation left, then reconcile accepted calls. */
  const recover = (
    integration: GrantIntegration
  ): Effect.Effect<
    readonly GrantExecutionResult[],
    Failure,
    SqlClient.SqlClient
  > =>
    Effect.gen(function* recoverGrantAttempts() {
      const run: Run = { drain, integration, lease, now };
      const { reconcile } = yield* recoverAttempts(lease, now());
      return yield* Effect.forEach(
        reconcile,
        (attempt) =>
          options.fence(
            fenceKey(attempt.accountId),
            reconcileAttempt(run, attempt)
          ),
        { concurrency: 4 }
      );
    });

  return { execute, recover };
};
