import * as Schema from "effect/Schema";

const minute = 60_000;
const quarter = 15 * minute;
const time = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 8_640_000_000_000_000 })
);
const count = Schema.Int.check(Schema.isGreaterThan(0));

// One pooled balance per limit. A common reset restores the entire
// missing share. A partial refill would disclose a member's balance.
const row = Schema.Struct({
  provider: Schema.Literals(["claude", "codex"]),
  name: Schema.Literals(["Session", "Weekly", "Opus", "Sonnet"]),
  total: count,
  measured: count,
  percent: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
  nextReset: time,
  resetTogether: Schema.Boolean,
});

export const LiveLimitsView = Schema.Struct({
  cadence: Schema.Literals(["live", "quarter"]),
  asOf: time,
  expiresAt: time,
  reservePercent: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: 99 })
  ),
  rows: Schema.Array(row).check(Schema.isMaxLength(6)),
}).check(
  Schema.makeFilter(({ cadence, asOf, expiresAt, rows }) => {
    const coarse = cadence === "quarter";
    if (
      coarse
        ? asOf % quarter !== 0 || expiresAt !== asOf + quarter
        : expiresAt <= asOf || expiresAt > asOf + 2 * minute
    ) {
      return false;
    }
    const keys = new Set(rows.map((r) => `${r.provider}/${r.name}`));
    return (
      keys.size === rows.length &&
      rows.every(
        (r) =>
          r.measured <= r.total &&
          (r.provider === "claude" ||
            r.name === "Weekly" ||
            r.name === "Session") &&
          (!coarse || r.percent % 10 === 0) &&
          (r.measured > 1 || r.resetTogether) &&
          r.nextReset % minute === 0 &&
          r.nextReset > asOf &&
          r.nextReset - asOf <= (r.name === "Session" ? 300 : 10_080) * minute
      )
    );
  })
);

export type LiveReport = typeof LiveLimitsView.Type;
export type LimitRow = LiveReport["rows"][number];

// Never recompute the mean from the remaining subscriptions at a reset.
// That would expose the balance of whoever just reset by subtraction.
export const currentLimits = (report: LiveReport, now: number) =>
  report.asOf <= now && now < report.expiresAt
    ? { ...report, rows: report.rows.filter((r) => now < r.nextReset) }
    : undefined;
