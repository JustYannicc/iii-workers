import * as Schema from "effect/Schema";

const minute = 60_000;
const quarter = 15 * minute;
const time = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 8_640_000_000_000_000 })
);
const count = Schema.Int.check(Schema.isGreaterThan(0));
const fields = {
  provider: Schema.Literals(["claude", "codex"]),
  name: Schema.Literals(["Session", "Weekly", "Opus", "Sonnet", "Fable"]),
  // Subscriptions that have this limit, or could not be read.
  total: count,
  measured: count,
  // Subscriptions that were read and have no such limit.
  without: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
};

// Keep reset times, exact expiry and the position within a band off
// the wire for a quarter-hour snapshot, including a single subscription.
const row = Schema.Union([
  Schema.Struct({
    ...fields,
    cadence: Schema.Literal("quarter"),
    upper: Schema.Literals([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]),
  }),
  Schema.Struct({
    ...fields,
    cadence: Schema.Literal("live"),
    percent: Schema.Finite.check(
      Schema.isBetween({ minimum: 0, maximum: 100 })
    ),
    observedAt: time,
    validUntil: time,
    // Claude gives no reset time until a limit is first used.
    nextReset: Schema.NullOr(time),
    resetTogether: Schema.Boolean,
  }),
]);

export type LimitRow = typeof row.Type;

const validRow = (r: LimitRow, asOf: number) => {
  if (
    r.measured > r.total ||
    (r.provider === "codex" && r.name !== "Weekly" && r.name !== "Session")
  ) {
    return false;
  }
  if (r.cadence === "quarter") {
    return true;
  }
  const dated =
    r.nextReset === null
      ? r.provider === "claude" && !r.resetTogether
      : (r.measured > 1 || r.resetTogether) &&
        r.nextReset % minute === 0 &&
        r.nextReset > Math.max(asOf, r.observedAt) &&
        r.nextReset - r.observedAt <=
          (r.name === "Session" ? 300 : 10_080) * minute;
  return (
    dated &&
    r.observedAt < asOf + quarter &&
    r.validUntil > Math.max(asOf, r.observedAt) &&
    r.validUntil <= r.observedAt + 2 * minute
  );
};

export const LiveLimitsView = Schema.Struct({
  asOf: time,
  expiresAt: time,
  reservePercent: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: 99 })
  ),
  rows: Schema.Array(row).check(Schema.isMaxLength(7)),
}).check(
  Schema.makeFilter(({ asOf, expiresAt, rows }) => {
    const keys = new Set(rows.map((r) => `${r.provider}/${r.name}`));
    return (
      asOf % quarter === 0 &&
      expiresAt === asOf + quarter &&
      keys.size === rows.length &&
      rows.every((r) => validRow(r, asOf))
    );
  })
);

export type LiveReport = typeof LiveLimitsView.Type;

// Retire a whole live row at its first reset. A snapshot always lasts
// until the fixed boundary, so its disappearance cannot signal first use.
export const currentLimits = (report: LiveReport, now: number) => {
  if (now < report.asOf || now >= report.expiresAt) {
    return;
  }
  const rows = report.rows.filter(
    (r) =>
      r.cadence === "quarter" ||
      (r.observedAt <= now &&
        now < Math.min(r.validUntil, r.nextReset ?? r.validUntil))
  );
  return rows.length === 0 && report.rows.length > 0
    ? undefined
    : { ...report, rows };
};
