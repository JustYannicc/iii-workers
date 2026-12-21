import { Option, Schema } from "effect";

import { nextBoundary } from "./calendar.ts";
import {
  DEFAULT_MAX_SAMPLE_GAP_MS,
  consistentScopes,
  observedInTime,
} from "./readings.ts";
import type { Reading, WindowReading } from "./readings.ts";

const label = Schema.NonEmptyString.check(
  Schema.isTrimmed(),
  Schema.isMaxLength(128)
);
const positive = Schema.Int.check(Schema.isGreaterThan(0));
const schedule = Schema.Union([
  Schema.Struct({
    cadence: Schema.Literal("fixed"),
    periodMs: positive,
    anchor: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({
    cadence: Schema.Literals(["calendar_day", "calendar_month"]),
    timeZone: label,
  }),
]);
const expected = Schema.Struct({
  bucket: label,
  kind: Schema.Literals(["spend", "rate"]),
  unit: Schema.Literals(["micros", "requests", "tokens"]),
  shared: Schema.Literal(true),
  limit: positive,
  schedule,
});
export const inventory = Schema.Struct({
  complete: Schema.Literal(true),
  provider: label,
  model: label,
  aliases: Schema.Array(label).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(64),
    Schema.isUnique()
  ),
  windows: Schema.Array(expected).check(
    Schema.isMinLength(2),
    Schema.isMaxLength(12)
  ),
});
export type MeteredInventory = typeof inventory.Type;
const decode = Schema.decodeUnknownOption(inventory, {
  onExcessProperty: "error",
});

const inCycle = (w: WindowReading, timing: typeof schedule.Type) => {
  const { periodMs, resetAt, observedAt } = w;
  if (
    w.cadence !== timing.cadence ||
    !Number.isSafeInteger(observedAt) ||
    observedAt < 0 ||
    resetAt === null ||
    !Number.isSafeInteger(resetAt) ||
    resetAt <= observedAt ||
    periodMs === null ||
    !Number.isSafeInteger(periodMs) ||
    periodMs <= 0 ||
    resetAt - periodMs > observedAt
  ) {
    return false;
  }
  if (timing.cadence === "fixed") {
    return (
      w.timeZone === undefined &&
      periodMs === timing.periodMs &&
      (resetAt - timing.anchor) % periodMs === 0
    );
  }
  // A calendar period must span exactly one civil day or month in the declared zone.
  const start = resetAt - periodMs;
  return (
    w.timeZone === timing.timeZone &&
    start >= 0 &&
    resetAt < Date.UTC(9999, 0, 1) &&
    nextBoundary(start, timing.cadence, timing.timeZone) === resetAt
  );
};

const matches = (
  w: WindowReading,
  spec: typeof expected.Type,
  observed: number | undefined
) =>
  w.shared === spec.shared &&
  w.kind === spec.kind &&
  w.unit === spec.unit &&
  w.limit === spec.limit &&
  Number.isSafeInteger(w.remaining) &&
  w.remaining >= 0 &&
  w.remaining <= w.limit &&
  Number.isSafeInteger(w.reserved) &&
  w.reserved >= 0 &&
  (observed === undefined || observed === w.observedAt) &&
  inCycle(w, spec.schedule);

const completeRow = (
  row: Reading,
  scope: MeteredInventory,
  specs: ReadonlyMap<string, typeof expected.Type>
) => {
  const routes = row.routes.filter((r) => r.provider === scope.provider);
  const accounts = new Set(scope.aliases);
  if (
    row.unavailable === true ||
    !Number.isSafeInteger(row.at) ||
    row.at < 0 ||
    routes.length !== accounts.size ||
    !consistentScopes(routes)
  ) {
    return false;
  }
  const observations = new Map<string, number>();
  for (const route of routes) {
    if (
      !accounts.delete(route.account) ||
      route.billing !== "metered" ||
      route.model !== scope.model ||
      route.unavailable === true ||
      !Number.isSafeInteger(route.observedAt) ||
      route.observedAt < 0 ||
      !observedInTime(route, row.at, row.at, DEFAULT_MAX_SAMPLE_GAP_MS) ||
      route.windows.length !== specs.size
    ) {
      return false;
    }
    const remaining = new Map(specs);
    for (const w of route.windows) {
      const spec = remaining.get(w.bucket);
      if (!spec || !matches(w, spec, observations.get(w.bucket))) {
        return false;
      }
      observations.set(w.bucket, w.observedAt);
      remaining.delete(w.bucket);
    }
  }
  return true;
};

// One independently mapped project and model. Every alias repeats all shared limits.
export const coversMetered = (
  provider: string,
  history: readonly Reading[],
  input: MeteredInventory | null | undefined
) => {
  const parsed = decode(input);
  if (Option.isNone(parsed)) {
    return false;
  }
  const { windows } = parsed.value;
  const specs = new Map(windows.map((w) => [w.bucket, w]));
  if (
    parsed.value.provider !== provider ||
    !history.length ||
    new Set(history.map((row) => row.at)).size !== history.length ||
    specs.size !== windows.length ||
    !windows.some((w) => w.kind === "rate") ||
    !windows.some((w) => w.kind === "spend") ||
    windows.some((w) => (w.kind === "spend") !== (w.unit === "micros"))
  ) {
    return false;
  }
  return history.every((row) => completeRow(row, parsed.value, specs));
};
