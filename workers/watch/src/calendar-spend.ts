import { BigDecimal, DateTime, Option, Rational, Schema } from "effect";

import { dateStart, nextBoundary } from "./calendar.ts";

// One pool, one cutoff. All coverage is [from, to) in UTC milliseconds.
// Complete includes zero-use days, every shared project once and all fees.
const coverage = {
  from: Schema.Int,
  to: Schema.Int,
  complete: Schema.Boolean,
};
const usd = Schema.Finite.check(
  Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
);
const micros = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Accrued = Schema.Struct({
  ...coverage,
  fixedUsd: usd,
  meteredMicros: micros,
});
const Remaining = Schema.Struct({
  ...coverage,
  // One aggregate per local due date, including non-provider commitments.
  commitments: Schema.Array(Schema.Struct({ at: Schema.Int, usd })),
  meteredMicrosPerWeek: micros,
});

export interface CalendarSpendInput {
  readonly scope: "pool";
  readonly asOf: number;
  readonly zone: string;
  readonly monthToDate: typeof Accrued.Type | null;
  readonly monthRemaining: typeof Remaining.Type | null;
  readonly beforeMonth?: typeof Accrued.Type | null;
  readonly afterMonth?: typeof Remaining.Type | null;
}

export interface CalendarSpend {
  readonly calendarMonthUsd: Rational.Rational | null;
  readonly calendarYearUsd: Rational.Rational | null;
}

const strict = { onExcessProperty: "error" } as const;
const accrued = Schema.decodeUnknownOption(Accrued, strict);
const remaining = Schema.decodeUnknownOption(Remaining, strict);
// Decode year-only evidence separately so a gap cannot erase a known month.
const envelope = Schema.decodeUnknownOption(
  Schema.Struct({
    scope: Schema.Literal("pool"),
    asOf: Schema.Int,
    zone: Schema.NonEmptyString,
    monthToDate: Schema.Unknown,
    monthRemaining: Schema.Unknown,
    beforeMonth: Schema.optionalKey(Schema.Unknown),
    afterMonth: Schema.optionalKey(Schema.Unknown),
  }),
  strict
);

const dollars = (value: number) =>
  Rational.fromBigDecimal(BigDecimal.fromNumberUnsafe(value));

const incurred = (
  parsed: Option.Option<typeof Accrued.Type>,
  from: number,
  to: number
) => {
  if (Option.isNone(parsed)) {
    return null;
  }
  const row = parsed.value;
  if (
    !row.complete ||
    row.from !== from ||
    row.to !== to ||
    (from === to && (row.fixedUsd !== 0 || row.meteredMicros !== 0))
  ) {
    return null;
  }
  return Rational.sum(
    dollars(row.fixedUsd),
    Rational.makeUnsafe(BigInt(row.meteredMicros), 1_000_000n)
  );
};

const expected = (
  parsed: Option.Option<typeof Remaining.Type>,
  from: number,
  to: number,
  zone: string
) => {
  if (Option.isNone(parsed)) {
    return null;
  }
  const row = parsed.value;
  if (
    !row.complete ||
    row.from !== from ||
    row.to !== to ||
    (from === to && row.meteredMicrosPerWeek !== 0)
  ) {
    return null;
  }
  // A short or long local day still consumes one seventh of the assumption.
  // Stop on a skipped date instead of silently rolling its charges forward.
  const dates = new Set<number>();
  let at = from;
  while (at < to) {
    dates.add(at);
    const next = nextBoundary(at, "calendar_day", zone);
    if (next === null || next <= at || next > to) {
      return null;
    }
    at = next;
  }
  let total = Rational.makeUnsafe(
    BigInt(row.meteredMicrosPerWeek) * BigInt(dates.size),
    7_000_000n
  );
  for (const charge of row.commitments) {
    if (!dates.delete(charge.at)) {
      return null;
    }
    total = Rational.sum(total, dollars(charge.usd));
  }
  return total;
};

/** Exact calendar USD at the start of a local date. No implicit plan costs. */
export const projectCalendarSpend = (
  input: CalendarSpendInput
): CalendarSpend => {
  const missing = { calendarMonthUsd: null, calendarYearUsd: null };
  const parsed = envelope(input);
  if (Option.isNone(parsed)) {
    return missing;
  }
  const data = parsed.value;
  const zone = DateTime.zoneMakeNamed(data.zone);
  if (Option.isNone(zone)) {
    return missing;
  }
  const cutoff = DateTime.makeZoned(data.asOf, { timeZone: zone.value });
  if (Option.isNone(cutoff)) {
    return missing;
  }
  const { year, month, day } = DateTime.toParts(cutoff.value);
  if (
    year < 100 ||
    year > 9998 ||
    dateStart(year, month, day, zone.value) !== data.asOf
  ) {
    return missing;
  }
  // Planning accepts Intl zone names, including short offsets such as +05.
  // Renewals require their normalized form.
  const resolvedId = new Intl.DateTimeFormat("en", {
    timeZone: data.zone,
  }).resolvedOptions().timeZone;
  const start = dateStart(year, month, 1, zone.value);
  const end =
    start === null ? null : nextBoundary(start, "calendar_month", resolvedId);
  if (start === null || end === null || start > data.asOf || end <= data.asOf) {
    return missing;
  }
  const past = incurred(accrued(data.monthToDate), start, data.asOf);
  const future = expected(
    remaining(data.monthRemaining),
    data.asOf,
    end,
    resolvedId
  );
  if (past === null || future === null) {
    return missing;
  }
  const calendarMonthUsd = Rational.sum(past, future);
  const january = dateStart(year, 1, 1, zone.value);
  const nextJanuary = dateStart(year + 1, 1, 1, zone.value);
  const before =
    january === null
      ? null
      : incurred(accrued(data.beforeMonth), january, start);
  const after =
    nextJanuary === null
      ? null
      : expected(remaining(data.afterMonth), end, nextJanuary, resolvedId);
  return {
    calendarMonthUsd,
    calendarYearUsd:
      before === null || after === null
        ? null
        : Rational.sumAll([before, calendarMonthUsd, after]),
  };
};
