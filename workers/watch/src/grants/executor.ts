import { Effect } from "effect";
import type { SqlClient, SqlError } from "effect/sql";

import type {
  BankedGrant,
  GrantDecision,
  GrantForecast,
  GrantProviderObservation,
  GrantProviderSnapshot,
} from "./policy.ts";
import { evaluateGrantPolicy, grantSnapshots } from "./policy.ts";
import {
  clearPreparedGrantAttempt,
  findActiveGrantAttempt,
  findGrantAttempt,
  listGrantAttemptsForRecovery,
  prepareGrantAttempt,
  recordGrantDecisionAudit,
  transitionGrantAttempt,
} from "./store.ts";
import type {
  GrantAttempt,
  GrantAttemptState,
  GrantDecisionAudit,
  Reconciliation,
} from "./store.ts";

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

/**
 * Runtime supplies its shared provider/account fence. It must remain held across inspect, durable
 * attempt creation, provider call and reconciliation, and it must serialize all grants for one
 * account across worker restarts and concurrent instances.
 */
export type GrantFence = <A, E, R>(
  key: string,
  effect: Effect.Effect<A, E, R>
) => Effect.Effect<A, E, R>;

export type GrantExecutionResult =
  | { readonly kind: "skipped"; readonly decision: GrantDecision }
  | {
      readonly kind: "wait";
      readonly until: number;
      readonly attemptId?: string;
    }
  | { readonly kind: "stale"; readonly decision: GrantDecision }
  | { readonly kind: "account_busy"; readonly attempt: GrantAttempt }
  | { readonly kind: "confirmed"; readonly attempt: GrantAttempt }
  | { readonly kind: "not_applied"; readonly attempt: GrantAttempt }
  | { readonly kind: "quarantined"; readonly attempt: GrantAttempt };

export interface GrantCoordinatorOptions {
  readonly fence: GrantFence;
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

const fenceKey = (provider: string, accountId: string) =>
  JSON.stringify(["watch-grant", provider, accountId]);

const TERMINAL: ReadonlySet<GrantAttemptState> = new Set([
  "reconciled",
  "not_applied",
]);
const RECONCILABLE: readonly GrantAttemptState[] = [
  "started",
  "pending_reconciliation",
  "uncertain",
  "quarantined",
];

const sameNumber = (actual: number | null, expected: number) =>
  actual !== null &&
  Number.isFinite(actual) &&
  Math.abs(actual - expected) <= 1e-8;

/** Confirms a grant from observed quota balances, remaining grant count and refill schedule. */
export const classifyGrantReconciliation = (
  attempt: GrantAttempt,
  observed: GrantProviderObservation
): Reconciliation => {
  if (
    observed.observedAt === null ||
    !Number.isFinite(observed.observedAt) ||
    observed.observedAt < attempt.updatedAt
  ) {
    return "unknown";
  }

  const matches = (expected: GrantProviderSnapshot) =>
    observed.remainingGrantCount === expected.remainingGrantCount &&
    expected.windows.every((expectedWindow) => {
      const actualWindows = observed.windows.filter(
        (window) => window.windowId === expectedWindow.windowId
      );
      const [actual] = actualWindows;
      return (
        actualWindows.length === 1 &&
        actual !== undefined &&
        sameNumber(actual.balance, expectedWindow.balance) &&
        sameNumber(actual.nextRefillAt, expectedWindow.nextRefillAt)
      );
    });

  if (observed.rejectedAttemptId === undefined && matches(attempt.expected)) {
    return "applied";
  }
  // A balance can lag behind a successful request, even on a fresh read.
  if (
    observed.rejectedAttemptId === attempt.attemptId &&
    matches(attempt.before)
  ) {
    return "not_applied";
  }
  return "unknown";
};

const transitionAndRead = (
  attempt: GrantAttempt,
  state: GrantAttemptState,
  now: () => number,
  reconciliation: Reconciliation,
  from: readonly GrantAttemptState[],
  quarantineReason: string | null = null
) =>
  Effect.gen(function* transitionAndReadRun() {
    yield* transitionGrantAttempt(
      attempt.attemptId,
      from,
      state,
      now(),
      null,
      reconciliation,
      quarantineReason
    );
    return (
      (yield* findGrantAttempt(
        attempt.provider,
        attempt.accountId,
        attempt.grantId
      )) ?? {
        ...attempt,
        state,
        updatedAt: now(),
      }
    );
  });

const reconcileAttempt = (
  attempt: GrantAttempt,
  integration: GrantIntegration,
  now: () => number
): Effect.Effect<
  GrantExecutionResult,
  SqlError.SqlError,
  SqlClient.SqlClient
> =>
  Effect.gen(function* reconcileAttemptRun() {
    if (TERMINAL.has(attempt.state)) {
      return attempt.state === "reconciled"
        ? { attempt, kind: "confirmed" }
        : { attempt, kind: "not_applied" };
    }
    if (!RECONCILABLE.includes(attempt.state)) {
      return { attempt, kind: "quarantined" };
    }

    const observed = classifyGrantReconciliation(
      attempt,
      yield* integration.reconcile(attempt)
    );
    if (observed === "applied") {
      const updated = yield* transitionAndRead(
        attempt,
        "reconciled",
        now,
        observed,
        RECONCILABLE
      );
      return { attempt: updated, kind: "confirmed" };
    }
    if (observed === "not_applied") {
      const updated = yield* transitionAndRead(
        attempt,
        "not_applied",
        now,
        observed,
        RECONCILABLE
      );
      return { attempt: updated, kind: "not_applied" };
    }
    const updated = yield* transitionAndRead(
      attempt,
      "quarantined",
      now,
      observed,
      RECONCILABLE,
      "provider_state_inconclusive"
    );
    return { attempt: updated, kind: "quarantined" };
  });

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

type PriorAttemptResult =
  | { readonly kind: "continue"; readonly attempt: GrantAttempt | undefined }
  | { readonly kind: "finished"; readonly result: GrantExecutionResult };

const lookupPriorAttempt = (
  provider: string,
  accountId: string,
  grantId: string,
  integration: GrantIntegration,
  now: () => number
): Effect.Effect<PriorAttemptResult, SqlError.SqlError, SqlClient.SqlClient> =>
  Effect.gen(function* lookupPriorAttemptRun() {
    const active = yield* findActiveGrantAttempt(provider, accountId);
    if (active !== undefined && active.grantId !== grantId) {
      if (active.state !== "prepared") {
        return {
          kind: "finished",
          result: yield* reconcileAttempt(active, integration, now),
        };
      }
      const cleared = yield* clearPreparedGrantAttempt(active.attemptId);
      if (!cleared) {
        return {
          kind: "finished",
          result: { attempt: active, kind: "account_busy" },
        };
      }
    }
    if (active !== undefined && RECONCILABLE.includes(active.state)) {
      return {
        kind: "finished",
        result: yield* reconcileAttempt(active, integration, now),
      };
    }

    const existing = yield* findGrantAttempt(provider, accountId, grantId);
    if (existing !== undefined && TERMINAL.has(existing.state)) {
      return {
        kind: "finished",
        result: yield* reconcileAttempt(existing, integration, now),
      };
    }
    return { attempt: existing, kind: "continue" };
  });

type PreparedResult =
  | { readonly kind: "ready"; readonly attempt: GrantAttempt }
  | { readonly kind: "finished"; readonly result: GrantExecutionResult };

const prepareAttempt = (
  existing: GrantAttempt | undefined,
  decision: PlannedGrant,
  forecast: GrantForecast,
  grant: BankedGrant,
  options: Required<Pick<GrantCoordinatorOptions, "newId" | "now">>,
  integration: GrantIntegration
): Effect.Effect<PreparedResult, SqlError.SqlError, SqlClient.SqlClient> =>
  Effect.gen(function* prepareAttemptRun() {
    if (existing !== undefined && existing.state === "prepared") {
      return { attempt: existing, kind: "ready" };
    }
    if (existing !== undefined) {
      return {
        kind: "finished",
        result: yield* reconcileAttempt(existing, integration, options.now),
      };
    }

    const snapshots = grantSnapshots(forecast, grant, decision.redeemAt);
    const prepared = yield* prepareGrantAttempt({
      accountId: decision.accountId,
      attemptId: options.newId(),
      createdAt: options.now(),
      grantId: decision.grantId,
      provider: decision.provider,
      audit: decisionAudit(decision, options),
      before: snapshots.before,
      expected: snapshots.expected,
    });
    if (prepared.attempt.grantId !== decision.grantId) {
      return {
        kind: "finished",
        result: { attempt: prepared.attempt, kind: "account_busy" },
      };
    }
    if (prepared.attempt.state !== "prepared") {
      return {
        kind: "finished",
        result: yield* reconcileAttempt(
          prepared.attempt,
          integration,
          options.now
        ),
      };
    }
    return { attempt: prepared.attempt, kind: "ready" };
  });

const abandonPrepared = (
  attempt: GrantAttempt,
  result: GrantExecutionResult,
  integration: GrantIntegration,
  now: () => number
) =>
  Effect.gen(function* abandonPreparedRun() {
    if (yield* clearPreparedGrantAttempt(attempt.attemptId)) {
      return result;
    }
    const latest = yield* findGrantAttempt(
      attempt.provider,
      attempt.accountId,
      attempt.grantId
    );
    return latest === undefined
      ? result
      : yield* reconcileAttempt(latest, integration, now);
  });

const startOnceAndReconcile = (
  decision: PlannedGrant,
  attempt: GrantAttempt,
  grant: BankedGrant,
  integration: GrantIntegration,
  now: () => number
): Effect.Effect<
  GrantExecutionResult,
  SqlError.SqlError,
  SqlClient.SqlClient
> =>
  Effect.gen(function* startOnceAndReconcileRun() {
    const began = yield* transitionGrantAttempt(
      attempt.attemptId,
      ["prepared"],
      "started",
      now()
    );
    if (!began) {
      const latest = yield* findGrantAttempt(
        attempt.provider,
        attempt.accountId,
        attempt.grantId
      );
      return latest === undefined
        ? { decision, kind: "stale" }
        : yield* reconcileAttempt(latest, integration, now);
    }

    const outcome = yield* integration.redeem(grant, attempt.attemptId);
    const nextState =
      outcome === "accepted" ? "pending_reconciliation" : "uncertain";
    const persistedOutcome = outcome === "unknown" ? "uncertain" : outcome;
    yield* transitionGrantAttempt(
      attempt.attemptId,
      ["started"],
      nextState,
      now(),
      persistedOutcome
    );
    const latest = yield* findGrantAttempt(
      attempt.provider,
      attempt.accountId,
      attempt.grantId
    );
    return latest === undefined
      ? { attempt, kind: "quarantined" }
      : yield* reconcileAttempt(latest, integration, now);
  });

const recheckBeforeStart = (
  requested: PlannedGrant,
  prepared: GrantAttempt,
  initialGrant: BankedGrant,
  integration: GrantIntegration,
  now: () => number,
  options: Required<Pick<GrantCoordinatorOptions, "newId" | "now">>
): Effect.Effect<
  GrantExecutionResult,
  SqlError.SqlError,
  SqlClient.SqlClient
> =>
  Effect.gen(function* recheckBeforeStartRun() {
    const fresh = yield* planFreshGrant(
      requested.provider,
      requested.accountId,
      requested.grantId,
      integration,
      now,
      options
    );
    if (fresh.kind === "finished") {
      return yield* abandonPrepared(prepared, fresh.result, integration, now);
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
      const result: GrantExecutionResult = {
        decision: fresh.decision,
        kind: "stale",
      };
      yield* recordGrantDecisionAudit(
        decisionAudit(fresh.decision, options, "provider_state_changed")
      );
      return yield* abandonPrepared(prepared, result, integration, now);
    }

    const eligibility = currentEligibility(
      fresh.grant,
      fresh.decision.redeemAt,
      now()
    );
    if (eligibility.kind === "wait") {
      return yield* abandonPrepared(
        prepared,
        { kind: "wait", until: eligibility.until },
        integration,
        now
      );
    }
    if (eligibility.kind === "stale") {
      return yield* abandonPrepared(
        prepared,
        { decision: fresh.decision, kind: "stale" },
        integration,
        now
      );
    }
    return yield* startOnceAndReconcile(
      fresh.decision,
      prepared,
      fresh.grant,
      integration,
      now
    );
  });

/**
 * Coordinates policy, the SQL attempt ledger and a synthetic provider boundary. A production
 * integration is deliberately not provided until its permission and reset semantics are verified.
 */
export const makeGrantCoordinator = (options: GrantCoordinatorOptions) => {
  const now = options.now ?? Date.now;
  const newId = options.newId ?? (() => globalThis.crypto.randomUUID());
  const required = { newId, now };

  const execute = (
    requested: GrantDecision,
    integration: GrantIntegration
  ): Effect.Effect<
    GrantExecutionResult,
    SqlError.SqlError,
    SqlClient.SqlClient
  > => {
    if (requested.kind !== "redeem") {
      return Effect.succeed({ kind: "skipped", decision: requested });
    }

    const { accountId, grantId } = requested;
    return options.fence(
      fenceKey(requested.provider, accountId),
      Effect.gen(function* executeUnderFence() {
        const prior = yield* lookupPriorAttempt(
          requested.provider,
          accountId,
          grantId,
          integration,
          now
        );
        if (prior.kind === "finished") {
          return prior.result;
        }

        const planned = yield* planFreshGrant(
          requested.provider,
          accountId,
          grantId,
          integration,
          now,
          required
        );
        if (planned.kind === "finished") {
          return planned.result;
        }

        const prepared = yield* prepareAttempt(
          prior.attempt,
          planned.decision,
          planned.forecast,
          planned.grant,
          required,
          integration
        );
        if (prepared.kind === "finished") {
          return prepared.result;
        }

        return yield* recheckBeforeStart(
          planned.decision,
          prepared.attempt,
          planned.grant,
          integration,
          now,
          required
        );
      })
    );
  };

  const recover = (
    integration: GrantIntegration
  ): Effect.Effect<
    readonly GrantExecutionResult[],
    SqlError.SqlError,
    SqlClient.SqlClient
  > =>
    Effect.gen(function* recoverGrantAttempts() {
      const attempts = yield* listGrantAttemptsForRecovery;
      return yield* Effect.forEach(
        attempts,
        (attempt) =>
          options.fence(
            fenceKey(attempt.provider, attempt.accountId),
            reconcileAttempt(attempt, integration, now)
          ),
        { concurrency: 4 }
      );
    });

  return { execute, recover };
};
