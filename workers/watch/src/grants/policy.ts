/** A quota bucket affected by a grant, including the provider's reset cadence. */
export interface GrantWindow {
  readonly id: string;
  readonly capacity: number;
  readonly remaining: number;
  readonly nextResetAt: number;
  readonly periodMs: number;
}

/** Demand routed to one account after healthy routes have been considered. */
export interface GrantDemand {
  readonly at: number;
  readonly units: Readonly<Record<string, number>>;
}

/** How a provider grant changes one quota bucket. */
export interface GrantEffect {
  readonly windowId: string;
  readonly units: number;
  /** `restart` replaces that bucket's scheduled refill with a new full period. */
  readonly reset: "refill" | "restart";
  readonly periodMs?: number;
}

export interface GrantQuotaSnapshot {
  readonly windowId: string;
  readonly balance: number;
  readonly nextRefillAt: number;
}

export interface GrantProviderSnapshot {
  readonly remainingGrantCount: number;
  readonly windows: readonly GrantQuotaSnapshot[];
}

export interface GrantProviderObservation {
  /** Only an authoritative final rejection that rules out delayed application. */
  readonly rejectedAttemptId?: string;
  readonly observedAt: number | null;
  readonly remainingGrantCount: number | null;
  readonly windows: readonly {
    readonly windowId: string;
    readonly balance: number | null;
    readonly nextRefillAt: number | null;
  }[];
}

export interface GrantSnapshotPair {
  readonly before: GrantProviderSnapshot;
  readonly expected: GrantProviderSnapshot;
}

/** State persisted immediately before the sole external redemption call. */
export const grantSnapshots = (
  forecast: GrantForecast,
  grant: BankedGrant,
  redeemAt: number
): GrantSnapshotPair => {
  const windows = new Map(
    forecast.windows.map((window) => [window.id, window])
  );
  const affected = grant.effects.map((effect) => {
    const window = windows.get(effect.windowId);
    if (window === undefined) {
      throw new Error(`Grant effect names unknown window ${effect.windowId}`);
    }
    const availableAt = redeemAt + grant.redemptionLatencyMs;
    const periodMs = effect.periodMs ?? window.periodMs;
    return {
      before: {
        balance: window.remaining,
        nextRefillAt: window.nextResetAt,
        windowId: window.id,
      },
      expected: {
        balance: Math.min(
          window.capacity,
          Math.max(window.remaining, effect.units)
        ),
        nextRefillAt:
          effect.reset === "restart"
            ? availableAt + periodMs
            : window.nextResetAt,
        windowId: window.id,
      },
    };
  });
  return {
    before: {
      remainingGrantCount: grant.remainingGrantCount,
      windows: affected.map(({ before }) => before),
    },
    expected: {
      remainingGrantCount: grant.remainingGrantCount - 1,
      windows: affected.map(({ expected }) => expected),
    },
  };
};

/** Provider supplied details needed to decide whether a banked grant is safe to use. */
export interface BankedGrant {
  readonly accountId: string;
  readonly grantId: string;
  readonly provider: string;
  /** Other offers remain observation-only until a provider's effects are verified. */
  readonly offerKind: "banked" | "promotion" | "paid_reset" | "usage_credit";
  /** Canonical model route scope and the exact quota windows the offer can refill. */
  readonly scope: {
    readonly models: readonly string[];
    readonly windows: readonly string[];
  };
  readonly remainingGrantCount: number;
  readonly expiresAt: number;
  readonly redemptionLatencyMs: number;
  readonly unattendedPermission: "allowed" | "denied" | "unknown";
  readonly semanticsVerified: boolean;
  readonly effects: readonly GrantEffect[];
  /** The provider's next known points at which a redemption can start. */
  readonly eligibleAt: readonly number[];
}

export interface GrantForecast {
  readonly now: number;
  readonly horizonEndsAt: number;
  readonly windows: readonly GrantWindow[];
  readonly demand: readonly GrantDemand[];
  readonly grants: readonly BankedGrant[];
}

export interface SimulationResult {
  readonly blockedEvents: number;
  /** Sum of the quota units requested by turns that could not be admitted. */
  readonly blockedDemand: number;
  readonly shortfallByWindow: Readonly<Record<string, number>>;
  readonly blockedAt: readonly number[];
  readonly blockedTurns: readonly number[];
}

export type GrantDecision =
  | {
      readonly kind: "redeem";
      readonly accountId: string;
      readonly grantId: string;
      readonly provider: string;
      readonly redeemAt: number;
      readonly blockedDemandBefore: number;
      readonly blockedDemandAfter: number;
      readonly expectedBlockedEvents: number;
      readonly reason: "capacity_gap";
    }
  | {
      readonly kind: "hold";
      readonly blockedDemand: number;
      readonly reason: "no_immediate_gap" | "grant_does_not_help";
    }
  | {
      readonly kind: "learning";
      readonly reason: "unknown_reset" | "insufficient_horizon";
    };

interface CandidatePlan {
  readonly grant: BankedGrant;
  readonly redeemAt: number;
  readonly result: SimulationResult;
}

const isFiniteNonNegative = (value: number) =>
  Number.isFinite(value) && value >= 0;

const validateForecast = (forecast: GrantForecast) => {
  if (
    !Number.isFinite(forecast.now) ||
    !Number.isFinite(forecast.horizonEndsAt) ||
    forecast.horizonEndsAt <= forecast.now
  ) {
    return "insufficient_horizon" as const;
  }

  for (const window of forecast.windows) {
    if (
      !isFiniteNonNegative(window.capacity) ||
      !isFiniteNonNegative(window.remaining) ||
      window.remaining > window.capacity ||
      !Number.isFinite(window.nextResetAt) ||
      window.nextResetAt < forecast.now ||
      !Number.isFinite(window.periodMs) ||
      window.periodMs <= 0
    ) {
      return "unknown_reset" as const;
    }
  }

  for (const item of forecast.demand) {
    if (
      !Number.isFinite(item.at) ||
      item.at < forecast.now ||
      item.at > forecast.horizonEndsAt ||
      Object.values(item.units).some((units) => !isFiniteNonNegative(units))
    ) {
      return "unknown_reset" as const;
    }
  }
  return null;
};

interface TimedDemand extends GrantDemand {
  readonly index: number;
}

const balanceAfterResets = (
  window: GrantWindow,
  balance: number,
  resetAt: number,
  at: number,
  horizonEndsAt: number
) => {
  const dueThrough = Math.min(at, horizonEndsAt);
  if (resetAt > dueThrough) {
    return { balance, resetAt };
  }
  const resets = Math.floor((dueThrough - resetAt) / window.periodMs) + 1;
  return {
    balance: window.capacity,
    resetAt: resetAt + resets * window.periodMs,
  };
};

const applyGrantAt = (
  grant: BankedGrant,
  availableAt: number,
  windows: ReadonlyMap<string, GrantWindow>,
  balances: Map<string, number>,
  nextResetAt: Map<string, number>
) => {
  for (const effect of grant.effects) {
    const window = windows.get(effect.windowId);
    if (window === undefined) {
      continue;
    }
    const present = balances.get(effect.windowId) ?? 0;
    balances.set(
      effect.windowId,
      Math.min(window.capacity, Math.max(present, effect.units))
    );
    if (effect.reset === "restart") {
      nextResetAt.set(
        effect.windowId,
        availableAt + (effect.periodMs ?? window.periodMs)
      );
    }
  }
};

const consumeIfAvailable = (
  item: TimedDemand,
  windows: ReadonlyMap<string, GrantWindow>,
  balances: Map<string, number>,
  shortfallByWindow: Record<string, number>
) => {
  let canServe = true;
  for (const [windowId, units] of Object.entries(item.units)) {
    const window = windows.get(windowId);
    if (window === undefined) {
      canServe = false;
      shortfallByWindow[windowId] = (shortfallByWindow[windowId] ?? 0) + units;
      continue;
    }
    const balance = balances.get(windowId) ?? 0;
    if (balance < units) {
      canServe = false;
      shortfallByWindow[windowId] =
        (shortfallByWindow[windowId] ?? 0) + (units - balance);
    }
  }
  if (canServe) {
    for (const [windowId, units] of Object.entries(item.units)) {
      balances.set(windowId, (balances.get(windowId) ?? 0) - units);
    }
  }
  return canServe;
};

const validateGrant = (
  forecast: GrantForecast,
  grant: BankedGrant,
  windows: ReadonlyMap<string, GrantWindow>
) => {
  if (
    grant.offerKind !== "banked" ||
    grant.unattendedPermission !== "allowed" ||
    !grant.semanticsVerified ||
    grant.scope.models.length === 0 ||
    grant.scope.windows.length === 0 ||
    !Number.isSafeInteger(grant.remainingGrantCount) ||
    grant.remainingGrantCount < 1 ||
    grant.effects.some(
      (effect) => !grant.scope.windows.includes(effect.windowId)
    ) ||
    !Number.isFinite(grant.expiresAt) ||
    !Number.isFinite(grant.redemptionLatencyMs) ||
    grant.redemptionLatencyMs < 0 ||
    grant.effects.length === 0 ||
    new Set(grant.effects.map(({ windowId }) => windowId)).size !==
      grant.effects.length ||
    grant.effects.some((effect) => {
      const window = windows.get(effect.windowId);
      const periodMs = effect.periodMs ?? window?.periodMs;
      return (
        window === undefined ||
        !isFiniteNonNegative(effect.units) ||
        !Number.isFinite(periodMs) ||
        (effect.reset === "restart" &&
          (periodMs === undefined || periodMs <= 0))
      );
    })
  ) {
    return "ineligible" as const;
  }

  if (
    grant.effects.some((effect) => {
      const window = windows.get(effect.windowId);
      return window !== undefined && window.nextResetAt < forecast.now;
    })
  ) {
    return "unknown_reset" as const;
  }

  return null;
};

/** Simulates overlapping quota windows, their resets, the turn stream and one redemption. */
export const simulateGrant = (
  forecast: GrantForecast,
  grant?: BankedGrant,
  redeemAt?: number
): SimulationResult => {
  const balances = new Map(
    forecast.windows.map((window) => [window.id, window.remaining])
  );
  const nextResetAt = new Map(
    forecast.windows.map((window) => [window.id, window.nextResetAt])
  );
  const windows = new Map(
    forecast.windows.map((window) => [window.id, window])
  );
  const effectsAt =
    grant === undefined || redeemAt === undefined
      ? undefined
      : redeemAt + grant.redemptionLatencyMs;
  const demandByTime = new Map<number, TimedDemand[]>();
  for (const [index, item] of forecast.demand.entries()) {
    const timed = { ...item, index };
    const atTime = demandByTime.get(item.at);
    if (atTime === undefined) {
      demandByTime.set(item.at, [timed]);
    } else {
      atTime.push(timed);
    }
  }
  const shortfallByWindow: Record<string, number> = {};
  const blockedAt: number[] = [];
  const blockedTurns: number[] = [];
  let blockedDemand = 0;
  const times = [
    ...new Set([
      ...demandByTime.keys(),
      ...(effectsAt === undefined ? [] : [effectsAt]),
    ]),
  ].toSorted((left, right) => left - right);

  for (const currentAt of times) {
    for (const window of forecast.windows) {
      const resetAt = nextResetAt.get(window.id) ?? Number.POSITIVE_INFINITY;
      const updated = balanceAfterResets(
        window,
        balances.get(window.id) ?? 0,
        resetAt,
        currentAt,
        forecast.horizonEndsAt
      );
      balances.set(window.id, updated.balance);
      nextResetAt.set(window.id, updated.resetAt);
    }

    if (effectsAt === currentAt && grant !== undefined) {
      applyGrantAt(grant, currentAt, windows, balances, nextResetAt);
    }

    for (const item of demandByTime.get(currentAt) ?? []) {
      if (!consumeIfAvailable(item, windows, balances, shortfallByWindow)) {
        blockedAt.push(currentAt);
        blockedTurns.push(item.index);
        blockedDemand += Object.values(item.units).reduce(
          (total, units) => total + units,
          0
        );
      }
    }
  }

  return {
    blockedAt,
    blockedDemand,
    blockedEvents: blockedAt.length,
    blockedTurns,
    shortfallByWindow,
  };
};

const hasTwoResetBoundaries = (
  forecast: GrantForecast,
  grant: BankedGrant,
  redeemAt: number,
  windows: ReadonlyMap<string, GrantWindow>
) =>
  grant.effects.every((effect) => {
    const window = windows.get(effect.windowId);
    if (window === undefined) {
      return false;
    }
    const availableAt = redeemAt + grant.redemptionLatencyMs;
    if (effect.reset === "restart") {
      return (
        forecast.horizonEndsAt >=
        availableAt + 2 * (effect.periodMs ?? window.periodMs)
      );
    }
    const cyclesPassed = Math.max(
      0,
      Math.floor((availableAt - window.nextResetAt) / window.periodMs) + 1
    );
    const firstAfterAction =
      window.nextResetAt + cyclesPassed * window.periodMs;
    return forecast.horizonEndsAt >= firstAfterAction + window.periodMs;
  });

const worsensAnyTurn = (
  baseline: SimulationResult,
  result: SimulationResult
) => {
  const baselineBlocked = new Set(baseline.blockedTurns);
  return result.blockedTurns.some((turn) => !baselineBlocked.has(turn));
};

/**
 * Chooses the narrowest safe banked grant after simulating the hold and every eligible redemption
 * point. Demand should already exclude capacity from healthy routes. A complete forecast needs to
 * include at least two reset boundaries for each affected quota window.
 */
export const evaluateGrantPolicy = (forecast: GrantForecast): GrantDecision => {
  const invalidForecast = validateForecast(forecast);
  if (invalidForecast !== null) {
    return { kind: "learning", reason: invalidForecast };
  }

  const windows = new Map(
    forecast.windows.map((window) => [window.id, window])
  );
  const baseline = simulateGrant(forecast);
  const eligibleGrants = forecast.grants.filter(
    (grant) => validateGrant(forecast, grant, windows) === null
  );
  if (baseline.blockedDemand === 0) {
    const needsLongerHorizon = eligibleGrants.some((grant) =>
      grant.eligibleAt.some(
        (redeemAt) =>
          Number.isFinite(redeemAt) &&
          redeemAt >= forecast.now &&
          redeemAt + grant.redemptionLatencyMs <= grant.expiresAt &&
          !hasTwoResetBoundaries(forecast, grant, redeemAt, windows)
      )
    );
    return needsLongerHorizon
      ? { kind: "learning", reason: "insufficient_horizon" }
      : { kind: "hold", blockedDemand: 0, reason: "no_immediate_gap" };
  }

  if (eligibleGrants.length === 0) {
    const hasUnknownReset = forecast.grants.some(
      (grant) => validateGrant(forecast, grant, windows) === "unknown_reset"
    );
    if (hasUnknownReset) {
      return { kind: "learning", reason: "unknown_reset" };
    }
    return {
      kind: "hold",
      blockedDemand: baseline.blockedDemand,
      reason: "grant_does_not_help",
    };
  }

  const plans: CandidatePlan[] = [];
  let insufficientHorizon = false;
  for (const grant of eligibleGrants) {
    for (const redeemAt of grant.eligibleAt) {
      const availableAt = redeemAt + grant.redemptionLatencyMs;
      if (
        !Number.isFinite(redeemAt) ||
        redeemAt < forecast.now ||
        availableAt > grant.expiresAt ||
        availableAt > forecast.horizonEndsAt
      ) {
        continue;
      }
      if (!hasTwoResetBoundaries(forecast, grant, redeemAt, windows)) {
        insufficientHorizon = true;
        continue;
      }
      const result = simulateGrant(forecast, grant, redeemAt);
      if (
        result.blockedDemand < baseline.blockedDemand &&
        !worsensAnyTurn(baseline, result)
      ) {
        plans.push({ grant, redeemAt, result });
      }
    }
  }

  const [selected] = plans.toSorted(
    (left, right) =>
      left.result.blockedDemand - right.result.blockedDemand ||
      scopeBreadth(left.grant) - scopeBreadth(right.grant) ||
      left.grant.expiresAt - right.grant.expiresAt ||
      right.redeemAt - left.redeemAt ||
      left.grant.grantId.localeCompare(right.grant.grantId)
  );

  if (selected === undefined) {
    if (insufficientHorizon) {
      return { kind: "learning", reason: "insufficient_horizon" };
    }
    return {
      kind: "hold",
      blockedDemand: baseline.blockedDemand,
      reason: "grant_does_not_help",
    };
  }

  return {
    kind: "redeem",
    accountId: selected.grant.accountId,
    blockedDemandAfter: selected.result.blockedDemand,
    blockedDemandBefore: baseline.blockedDemand,
    expectedBlockedEvents: selected.result.blockedEvents,
    grantId: selected.grant.grantId,
    provider: selected.grant.provider,
    reason: "capacity_gap",
    redeemAt: selected.redeemAt,
  };
};

const scopeBreadth = (grant: BankedGrant) =>
  (grant.scope.models.includes("*")
    ? Number.MAX_SAFE_INTEGER
    : grant.scope.models.length) + grant.scope.windows.length;
