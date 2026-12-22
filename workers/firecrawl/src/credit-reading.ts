import { Clock, Effect } from "effect";
import { callerIs, EvlogLogger, implement } from "iii-effect";
import type { LimitReading } from "iii-effect/contract";

import type { CreditsAnswer } from "./answers.ts";
import { limits } from "./contracts.ts";

type Reading = typeof LimitReading.Type;
type MutableReading = { -readonly [K in keyof Reading]: Reading[K] };
type Credits = (typeof CreditsAnswer.Type)["data"];
const CAPACITY = 256;
const readings = new Map<string, Reading>();

// Credits bought separately or granted by a coupon can raise the balance above
// the plan allowance. Neither a hard cap nor usage follows from these fields.
export const creditReading = (
  data: Credits,
  observed: number
): Reading | undefined => {
  if (data.remainingCredits < 0) {
    return undefined;
  }
  const end = data.billingPeriodEnd ?? "";
  const period = /(?:Z|[+-]\d{2}:\d{2})$/u.test(end)
    ? Date.parse(end)
    : Number.NaN;
  if (Number.isFinite(period) && period <= observed) {
    return undefined;
  }
  const plan = data.planCredits ?? 0;
  const reading: MutableReading = {
    observed_at: observed,
    remaining: data.remainingCredits,
    unit: "credits",
  };
  if (plan > 0) {
    reading.included = plan;
  }
  if (Number.isFinite(period)) {
    reading.period_end = period;
  }
  return reading;
};

export const rememberCredits = (scope: string | undefined, data: Credits) =>
  Effect.gen(function* keepCredits() {
    if (scope === undefined) {
      return;
    }
    const reading = creditReading(data, yield* Clock.currentTimeMillis);
    readings.delete(scope);
    if (reading !== undefined) {
      readings.set(scope, reading);
    }
    if (readings.size > CAPACITY) {
      const first = readings.keys().next();
      if (first.done !== true) {
        readings.delete(first.value);
      }
    }
  });

export const limitsLive = implement(limits, ({ scope }) =>
  Effect.gen(function* cachedCredits() {
    const reading = (yield* callerIs((worker) => worker === "connect"))
      ? readings.get(scope)
      : undefined;
    const now = yield* Clock.currentTimeMillis;
    const current =
      reading !== undefined &&
      reading.observed_at <= now &&
      (reading.period_end === undefined || now < reading.period_end);
    (yield* EvlogLogger).set({ firecrawl: { cached: current } });
    return { readings: current ? [reading] : [] };
  })
);
