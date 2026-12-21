// Whether a redemption applied, judged only from fresh provider state.
import type {
  GrantProviderObservation,
  GrantProviderSnapshot,
} from "./policy.ts";
import type { GrantAttempt, Reconciliation } from "./store.ts";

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
