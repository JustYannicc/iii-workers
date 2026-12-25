import { cycleStart } from "./calendar.ts";
import type { RouteReading, WindowReading } from "./readings.ts";

type Plan = Pick<RouteReading, "provider" | "billing">;

/** Claude gives no reset time while a limit is unused. The whole allowance
 * is left then and no clock runs. */
const untouched = ({ provider }: Plan, w: WindowReading) =>
  provider === "claude" &&
  w.cadence === "fixed" &&
  w.resetAt === null &&
  w.limit !== null &&
  w.remaining === w.limit;

/** Whether the reading tells where this limit stands. */
export const knownCycle = (plan: Plan, w: WindowReading) =>
  untouched(plan, w) || cycleStart(w) !== undefined;

interface Next {
  readonly observedAt: number;
  readonly periodMs: number;
  readonly resetAt: number | null;
}

/** Whether a later reading shows that the cycle dated `last` is over. */
export const renewed = (last: number, next: Next) =>
  last <= next.observedAt &&
  next.resetAt !== last &&
  (next.resetAt === null || next.resetAt - next.periodMs >= last);
