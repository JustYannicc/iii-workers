import { claudeWindowApplies, resetLead } from "pool-routing/claude-windows";

import { nextBoundary } from "./calendar.ts";
import type { RouteReading, WindowReading } from "./readings.ts";

/** A limit whose terms and next refill are known. */
export interface Known extends WindowReading {
  readonly limit: number;
  readonly resetAt: number;
  readonly periodMs: number;
  readonly cadence: "fixed" | "calendar_month" | "calendar_day";
  /** The provider gave no date, so `resetAt` is the earliest one possible. */
  readonly undated?: true;
}

const verified = (w: WindowReading): w is Known =>
  w.limit !== null &&
  w.limit > 0 &&
  w.remaining >= 0 &&
  w.remaining <= w.limit &&
  w.periodMs !== null &&
  w.periodMs > 0 &&
  w.resetAt !== null &&
  w.resetAt > w.observedAt &&
  w.cadence !== undefined &&
  (w.cadence === "fixed" ||
    nextBoundary(w.resetAt, w.cadence, w.timeZone) !== null);

/** Claude dates a limit only once it was used. Until then its period starts
 * with the next request, so from this answer on at the earliest. */
export const known = (w: WindowReading): Known | undefined => {
  const dated =
    w.resetAt === null &&
    w.claudeWindow !== undefined &&
    w.cadence === "fixed" &&
    w.periodMs !== null
      ? {
          ...w,
          resetAt: w.observedAt + w.periodMs,
          undated: true as const,
        }
      : w;
  return verified(dated) ? dated : undefined;
};

export const advance = (w: Known, reset: number, at: number) => {
  if (w.cadence !== "fixed") {
    return nextBoundary(reset, w.cadence, w.timeZone);
  }
  const elapsed = Math.floor((at - reset) / w.periodMs) + 1;
  const next = reset + elapsed * w.periodMs;
  return Number.isSafeInteger(next) ? next : null;
};

const sameTerms = (before: Known, after: Known) =>
  before.limit === after.limit &&
  before.unit === after.unit &&
  before.shared === after.shared &&
  before.kind === after.kind &&
  before.cadence === after.cadence &&
  (before.cadence !== "fixed" || before.periodMs === after.periodMs) &&
  before.timeZone === after.timeZone &&
  after.observedAt >= before.observedAt;

const startOf = (w: Known) => w.resetAt - w.periodMs;

/** What was used between two readings of a limit. Undefined if they contradict
 * each other. After a scheduled refill, `since` says when it was. `lead` is how
 * far the provider's dates can be off, and above zero its periods start with the
 * first use, not when the last one ended. */
export const consumed = (
  before: Known,
  after: Known,
  lead: number
): { readonly used: number; readonly since?: number } | undefined => {
  if (!sameTerms(before, after)) {
    return;
  }
  const used = before.remaining - after.remaining;
  if (Math.abs(after.resetAt - before.resetAt) <= lead) {
    return used < 0 ? undefined : { used };
  }
  // Unused quota expires. The new balance measures only work after the refill.
  const refilled = after.limit - after.remaining;
  if (lead > 0 && before.cadence === "fixed") {
    const unused = (w: Known) => startOf(w) >= w.observedAt - lead;
    if (unused(before) && unused(after)) {
      return { used: Math.max(0, used) };
    }
    // A date that goes away for a while before its time ends no period.
    if (after.undated && before.resetAt > after.observedAt && used >= 0) {
      return { used };
    }
    if (startOf(after) >= before.observedAt - lead) {
      return { used: refilled };
    }
    // A first date can come minutes late. Its period had begun by then.
    return before.undated && used >= 0 ? { used } : undefined;
  }
  return before.resetAt > after.observedAt ||
    advance(before, before.resetAt, before.resetAt) !== after.resetAt
    ? undefined
    : { used: refilled, since: before.resetAt };
};

/** How far a provider's dates can be off. */
export const leadOf = (route: RouteReading) => resetLead(route);

/** Whether a limit holds back this model. Every account reports the weeks of
 * all model families. */
export const holdsBack = (model: string, w: WindowReading) =>
  w.claudeWindow === undefined || claudeWindowApplies(model, w.claudeWindow);

/** Limits with the same key take the same amount for the same work. A
 * percentage says nothing about another limit's percentage. */
export const measureOf = (w: WindowReading) =>
  w.unit === "basis_points"
    ? JSON.stringify([w.unit, w.periodMs, w.claudeWindow])
    : w.unit;
