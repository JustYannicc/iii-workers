import { Schema } from "effect";

import { Level, Report } from "./contracts.ts";
import { comparisonWindow, day, estimateDays } from "./forecast.ts";

export const GiB = 1024 ** 3;
export { day } from "./forecast.ts";
const Sample = Schema.Struct({ at: Schema.Int, free: Schema.Int });
export const Group = Schema.Literals([
  "Backups",
  "Builds",
  "Caches",
  "Test VMs",
  "Engine data",
  "Database",
]);
export const FolderSize = Schema.Struct({
  group: Group,
  bytes: Schema.Int,
  measuredAt: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({ minimum: 0, maximum: 8_640_000_000_000_000 })
    )
  ),
});
export type Total = typeof FolderSize.Type;
export const RecordSchema = Schema.Struct({
  samples: Schema.Array(Sample),
  notice: Schema.optionalKey(
    Schema.Struct({ level: Schema.String, id: Schema.String })
  ),
  scannedAt: Schema.optionalKey(Schema.Int),
  pendingSizes: Schema.optionalKey(Schema.NullOr(Schema.Array(FolderSize))),
  baseline: Schema.Array(FolderSize),
  sent: Level,
  forecastActive: Schema.optionalKey(Schema.Boolean),
  unreadable: Schema.Boolean,
  report: Schema.NullOr(Report),
});
export type History = typeof RecordSchema.Type;
export const empty: History = {
  samples: [],
  baseline: [],
  sent: "clear",
  unreadable: false,
  report: null,
};
interface Limits {
  readonly warnGiB: number;
  readonly urgentGiB: number;
  readonly days: number;
}

export const measure = (
  previous: History,
  at: number,
  free: number | null,
  limits: Limits
) => {
  const recent = previous.samples.filter(
    (s) => s.at >= at - 3 * day - comparisonWindow - 60_000 && s.at < at
  );
  if (free === null) {
    return {
      samples: recent,
      daysLeft: null,
      level: previous.sent,
      alert: !previous.unreadable,
      armed: previous.sent,
      forecastActive: previous.forecastActive ?? false,
    };
  }
  const retained = recent.filter((s) => at - s.at >= 15 * 60_000);
  const samples = [...retained, { at, free }];
  const { daysLeft, dayLoss } = estimateDays(samples);
  const forecastDue = daysLeft !== null && daysLeft <= limits.days;
  // A missing comparison is not evidence that a forecast has cleared.
  const forecastRecovered =
    dayLoss !== null && (dayLoss <= 0 || free > limits.days * 1.1 * dayLoss);
  const forecastActive =
    forecastDue || (previous.forecastActive === true && !forecastRecovered);
  const warning = free < limits.warnGiB * GiB || forecastDue;
  let level: typeof Level.Type = warning ? "warning" : "clear";
  if (free < limits.urgentGiB * GiB) {
    level = "urgent";
  }
  // A little headroom before rearming prevents chatter near a threshold.
  // Recovery from urgent can happen while the calm warning still applies.
  let armed = previous.sent;
  if (armed === "urgent" && free * 10 >= limits.urgentGiB * GiB * 11) {
    armed = "warning";
  }
  if (
    armed === "warning" &&
    !forecastActive &&
    free * 10 >= limits.warnGiB * GiB * 11 &&
    (daysLeft === null || daysLeft > limits.days * 1.1)
  ) {
    armed = "clear";
  }
  const alert = level !== "clear" && armed !== "urgent" && armed !== level;
  return { samples, daysLeft, level, alert, armed, forecastActive };
};

const size = (bytes: number) =>
  bytes < GiB
    ? `${Math.ceil(bytes / 1024 ** 2)} MiB`
    : `${(bytes / GiB).toFixed(1)} GiB`;

const growth = (before: readonly Total[], now: readonly Total[]) => {
  const deltas = now.flatMap(({ group, bytes }) => {
    const old = before.find((row) => row.group === group);
    return old
      ? [{ group, bytes: bytes - old.bytes, since: old.measuredAt }]
      : [];
  });
  const [largest] = deltas.toSorted((a, b) => b.bytes - a.bytes);
  if (!largest) {
    return "No comparable folder sizes yet.";
  }
  const period =
    largest.since === undefined
      ? "since the previous measurement"
      : `since ${new Date(largest.since).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const partial =
    deltas.length < Math.max(before.length, now.length)
      ? " Some sizes are missing."
      : "";
  return (
    (largest.bytes > 0
      ? `Most growth measured in ${largest.group} (+${size(largest.bytes)}) ${period}.`
      : "No measured folder grew.") + partial
  );
};

export const message = (
  free: number | null,
  urgent: boolean,
  daysLeft: number | null,
  before: readonly Total[],
  now: readonly Total[],
  configured: readonly Total["group"][] | null = [],
  cached = false
) => {
  const missing = configured?.filter(
    (group) => !now.some((row) => row.group === group)
  );
  const coverage =
    missing === undefined ? ["Folder settings are invalid."] : [];
  if (missing && missing.length > 0) {
    coverage.push(`Could not measure ${missing.join(", ")}.`);
  }
  const [candidate] = now
    .filter(
      (row) =>
        row.bytes > 0 &&
        ["Backups", "Builds", "Caches", "Test VMs"].includes(row.group)
    )
    .toSorted((a, b) => b.bytes - a.bytes);
  const hint = candidate
    ? `Check for old copies in ${candidate.group} (${size(candidate.bytes)} total).`
    : "Check for old backups and unused builds.";
  const forecast =
    daysLeft === null || daysLeft > 365
      ? ""
      : ` At this rate it fills in about ${Math.max(1, Math.ceil(daysLeft))} ${daysLeft <= 1 ? "day" : "days"}.`;
  const pressureTitle = urgent
    ? "Disk space critical"
    : "Disk space running low";
  return {
    title: free === null ? "Disk check failed" : pressureTitle,
    body: [
      free === null
        ? "I couldn't read free space on the root disk."
        : `${size(free)} free.${forecast}`,
      growth(before, now),
      ...coverage,
      ...(cached
        ? ["Folder sizes are from the earlier delivery attempt."]
        : []),
      hint,
    ].join(" "),
    urgency: urgent ? ("urgent" as const) : ("normal" as const),
  };
};
