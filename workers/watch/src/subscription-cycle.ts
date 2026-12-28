import { RESET_LEAD_MS, resetLead } from "pool-routing/claude-windows";

import { cycleStart } from "./calendar.ts";
import type { RouteReading, WindowReading } from "./readings.ts";

type Plan = Pick<RouteReading, "provider" | "billing">;

const undated = ({ provider }: Plan, w: WindowReading) =>
  (provider === "claude" || provider === "codex") &&
  w.cadence === "fixed" &&
  w.resetAt === null;

/** With some of the limit used, a missing reset time contradicts the balance. */
export const contradictory = (plan: Plan, w: WindowReading) =>
  undated(plan, w) && w.remaining !== w.limit;

/** Whether a plan can rest on this limit now. Claude and Codex have no reset time
 * while a limit is unused: the whole allowance is left and no clock runs. The plan
 * takes no balance from the latest reading, so a missing date changes nothing
 * in it. Refusing one would show the minute somebody starts. */
export const knownCycle = (plan: Plan, w: WindowReading) =>
  undated(plan, w) || cycleStart(w, resetLead(plan)) !== undefined;

interface Next {
  readonly observedAt: number;
  readonly periodMs: number;
  readonly resetAt: number | null;
}

/** From when a limit counts as whole that ended after its answer. The date can
 * lie up to a minute late, and the next answer before it. */
export const refilledFrom = (observedAt: number, resetAt: number) =>
  Math.max(observedAt, resetAt - RESET_LEAD_MS);

/** Whether a later reading shows that the cycle dated `last` is over. A date
 * can lie up to a minute late, so the limit can refill that much before it. */
export const renewed = (last: number, next: Next) =>
  last - RESET_LEAD_MS <= next.observedAt &&
  next.resetAt !== last &&
  (next.resetAt === null ||
    next.resetAt - next.periodMs >= last - RESET_LEAD_MS);
