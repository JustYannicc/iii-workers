import { Result } from "effect";

// From the records a source hands in to the rows the store keeps: instants as milliseconds, the
// offset the person lived in, the day that follows from both, values in the kind's own unit. A
// record that cannot be kept becomes a refusal with its reason, never a failed batch.
import type {
  DailyRecord,
  Deletion,
  HealthRecord,
  Origin,
  SampleRecord,
  SleepRecord,
  Stage,
  WorkoutRecord,
} from "./contracts.ts";
import { toCanonical } from "./kinds.ts";

const MINUTE = 60_000;

const offsetFormat = new Map<string, Intl.DateTimeFormat>();

/** Minutes east of UTC in an IANA zone at an instant, or undefined for a zone Intl does not know. */
export const offsetIn = (zone: string, ms: number): number | undefined => {
  let format = offsetFormat.get(zone);
  if (format === undefined) {
    try {
      format = new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        timeZoneName: "longOffset",
      });
    } catch {
      return undefined;
    }
    offsetFormat.set(zone, format);
  }
  const name =
    format.formatToParts(ms).find((part) => part.type === "timeZoneName")
      ?.value ?? "";
  const match = /GMT(?<sign>[+-])(?<hours>\d{2}):(?<minutes>\d{2})/u.exec(name);
  if (match?.groups === undefined) {
    return 0;
  }
  const { hours = "0", minutes = "0", sign } = match.groups;
  const total = Number(hours) * 60 + Number(minutes);
  return sign === "-" ? -total : total;
};

/** The day an instant falls on for someone living at an offset. */
export const localDate = (ms: number, offset: number): string =>
  new Date(ms + offset * MINUTE).toISOString().slice(0, 10);

export const toInstant = (ms: number): string => new Date(ms).toISOString();

export interface Placed {
  readonly offset: number;
}

const place = (
  record: { readonly offset?: number; readonly time_zone?: string },
  ms: number,
  fallbackZone: string
): Result.Result<number, string> => {
  if (record.offset !== undefined) {
    return Result.succeed(record.offset);
  }
  if (record.time_zone !== undefined) {
    const offset = offsetIn(record.time_zone, ms);
    return offset === undefined
      ? Result.fail(`the time zone ${record.time_zone} is not known`)
      : Result.succeed(offset);
  }
  return Result.succeed(offsetIn(fallbackZone, ms) ?? 0);
};

export interface OriginKey {
  readonly app: string;
  readonly device: string;
}

const originOf = (origin: Origin | undefined): OriginKey => ({
  app: origin?.app ?? "",
  device: origin?.device ?? "",
});

export interface SampleRow {
  readonly date: string;
  readonly details: string | null;
  readonly end_ms: number;
  readonly key: string;
  readonly kind: string;
  readonly offset_min: number;
  readonly origin: OriginKey;
  readonly start_ms: number;
  readonly value: number;
}

export interface DailyRow {
  readonly date: string;
  readonly key: string;
  readonly kind: string;
  readonly origin: OriginKey;
  readonly value: number;
}

export interface SleepRow {
  readonly date: string;
  readonly details: string;
  readonly end_ms: number;
  readonly key: string;
  readonly offset_min: number;
  readonly origin: OriginKey;
  readonly score: number | null;
  readonly stage_seconds: string;
  readonly stages: string;
  readonly start_ms: number;
}

export interface WorkoutRow {
  readonly activity: string;
  readonly date: string;
  readonly details: string;
  readonly distance: number | null;
  readonly end_ms: number;
  readonly energy: number | null;
  readonly hr_avg: number | null;
  readonly hr_max: number | null;
  readonly key: string;
  readonly offset_min: number;
  readonly origin: OriginKey;
  readonly start_ms: number;
  readonly steps: number | null;
}

export interface Rows {
  readonly dailies: DailyRow[];
  readonly refusedKeys: {
    of: "sample" | "daily" | "sleep" | "workout";
    key: string;
  }[];
  readonly deletions: Deletion[];
  readonly refused: { index: number; reason: string }[];
  readonly samples: SampleRow[];
  readonly sleeps: SleepRow[];
  readonly workouts: WorkoutRow[];
}

const span = (
  start: string,
  end: string | undefined
): Result.Result<{ endMs: number; startMs: number }, string> => {
  const startMs = Date.parse(start);
  const endMs = end === undefined ? startMs : Date.parse(end);
  return endMs < startMs
    ? Result.fail(`it ends (${end}) before it starts (${start})`)
    : Result.succeed({ endMs, startMs });
};

const sampleRow = (
  record: SampleRecord,
  zone: string
): Result.Result<SampleRow, string> =>
  Result.gen(function* sampleRowRun() {
    const times = yield* span(record.start, record.end);
    const value = yield* toCanonical(record.kind, record.value, record.unit);
    const offset = yield* place(record, times.startMs, zone);
    return {
      date: localDate(times.startMs, offset),
      details:
        record.details === undefined ? null : JSON.stringify(record.details),
      end_ms: times.endMs,
      key: record.key,
      kind: record.kind,
      offset_min: offset,
      origin: originOf(record.origin),
      start_ms: times.startMs,
      value,
    };
  });

/** A daily record's key: one per kind, day and device, so two devices' days stay apart. */
export const dailyKey = (record: DailyRecord) =>
  `${record.kind}/${record.date}/${record.origin?.device ?? ""}/${record.origin?.app ?? ""}`;

const dailyRow = (record: DailyRecord): Result.Result<DailyRow, string> =>
  Result.map(toCanonical(record.kind, record.value, record.unit), (value) => ({
    date: record.date,
    key: dailyKey(record),
    kind: record.kind,
    origin: originOf(record.origin),
    value,
  }));

const ASLEEP: readonly Stage[] = ["light", "deep", "rem", "asleep"];

/** Seconds per stage from the spans, where the source gave spans and not its own totals. */
const secondsOf = (record: SleepRecord) => {
  if (record.stage_seconds !== undefined) {
    return record.stage_seconds;
  }
  const seconds: Partial<Record<Stage, number>> = {};
  for (const stage of record.stages) {
    const length = (Date.parse(stage.end) - Date.parse(stage.start)) / 1000;
    if (length > 0) {
      seconds[stage.stage] = (seconds[stage.stage] ?? 0) + length;
    }
  }
  return seconds;
};

export const asleepSeconds = (seconds: Partial<Record<Stage, number>>) =>
  ASLEEP.reduce((total, stage) => total + (seconds[stage] ?? 0), 0);

const sleepRow = (
  record: SleepRecord,
  zone: string
): Result.Result<SleepRow, string> =>
  Result.gen(function* sleepRowRun() {
    const times = yield* span(record.start, record.end);
    const offset = yield* place(record, times.endMs, zone);
    return {
      date: localDate(times.endMs, offset),
      details: JSON.stringify(record.details ?? {}),
      end_ms: times.endMs,
      key: record.key,
      offset_min: offset,
      origin: originOf(record.origin),
      score: record.score ?? null,
      stage_seconds: JSON.stringify(secondsOf(record)),
      stages: JSON.stringify(record.stages),
      start_ms: times.startMs,
    };
  });

const workoutRow = (
  record: WorkoutRecord,
  zone: string
): Result.Result<WorkoutRow, string> =>
  Result.gen(function* workoutRowRun() {
    const times = yield* span(record.start, record.end);
    const offset = yield* place(record, times.startMs, zone);
    return {
      activity: record.activity.toLowerCase(),
      date: localDate(times.startMs, offset),
      details: JSON.stringify(record.details ?? {}),
      distance: record.distance ?? null,
      end_ms: times.endMs,
      energy: record.energy ?? null,
      hr_avg: record.heart_rate_average ?? null,
      hr_max: record.heart_rate_max ?? null,
      key: record.key,
      offset_min: offset,
      origin: originOf(record.origin),
      start_ms: times.startMs,
      steps: record.steps ?? null,
    };
  });

/** Where a record of a type lands, and the key it is matched by there. */
const slotOf = (record: HealthRecord): string =>
  record.type === "deleted"
    ? `${record.of}\u0000${record.key}`
    : `${record.type}\u0000${record.type === "daily" ? dailyKey(record) : record.key}`;

type Converted = (
  | { readonly kind: "sample"; readonly row: Result.Result<SampleRow, string> }
  | { readonly kind: "daily"; readonly row: Result.Result<DailyRow, string> }
  | { readonly kind: "sleep"; readonly row: Result.Result<SleepRow, string> }
  | {
      readonly kind: "workout";
      readonly row: Result.Result<WorkoutRow, string>;
    }
  | { readonly kind: "deleted"; readonly row: Result.Result<Deletion, string> }
) & { readonly failure: string | undefined };

/** Why a converted record is refused, or undefined when it is kept. */
const refusalOf = <A>(row: Result.Result<A, string>): string | undefined =>
  Result.isFailure(row) ? row.failure : undefined;

const convert = (record: HealthRecord, zone: string): Converted => {
  switch (record.type) {
    case "sample": {
      const row = sampleRow(record, zone);
      return { failure: refusalOf(row), kind: "sample", row };
    }
    case "daily": {
      const row = dailyRow(record);
      return { failure: refusalOf(row), kind: "daily", row };
    }
    case "sleep": {
      const row = sleepRow(record, zone);
      return { failure: refusalOf(row), kind: "sleep", row };
    }
    case "workout": {
      const row = workoutRow(record, zone);
      return { failure: refusalOf(row), kind: "workout", row };
    }
    case "deleted": {
      return {
        failure: undefined,
        kind: "deleted",
        row: Result.succeed(record),
      };
    }
    default: {
      return {
        failure: undefined,
        kind: "deleted",
        row: Result.succeed(record),
      };
    }
  }
};

const failureOf = (one: Converted): string | undefined => one.failure;

/** Puts a kept record's row in its table. */
const keepRow = (rows: Rows, one: Converted): void => {
  switch (one.kind) {
    case "sample": {
      if (Result.isSuccess(one.row)) {
        rows.samples.push(one.row.success);
      }
      break;
    }
    case "daily": {
      if (Result.isSuccess(one.row)) {
        rows.dailies.push(one.row.success);
      }
      break;
    }
    case "sleep": {
      if (Result.isSuccess(one.row)) {
        rows.sleeps.push(one.row.success);
      }
      break;
    }
    case "workout": {
      if (Result.isSuccess(one.row)) {
        rows.workouts.push(one.row.success);
      }
      break;
    }
    case "deleted": {
      if (Result.isSuccess(one.row)) {
        rows.deletions.push(one.row.success);
      }
      break;
    }
    default: {
      break;
    }
  }
};

/**
 * Sorts a batch into rows per table. Within a batch the last record kept for a key wins,
 * deletions included, as it would have if handed in one by one; a refused record changes
 * nothing. A key whose every record was refused keeps its stored copy, even inside a complete
 * window: the source still has it, in a form not taken.
 */
export const toRows = (
  records: readonly HealthRecord[],
  zone: string
): Rows => {
  const rows: Rows = {
    dailies: [],
    deletions: [],
    refused: [],
    refusedKeys: [],
    samples: [],
    sleeps: [],
    workouts: [],
  };
  const converted = records.map((record) => convert(record, zone));
  const last = new Map<string, number>();
  for (const [index, record] of records.entries()) {
    const one = converted[index];
    if (one !== undefined && failureOf(one) === undefined) {
      last.set(slotOf(record), index);
    }
  }
  for (const [index, record] of records.entries()) {
    const one = converted[index];
    if (one === undefined) {
      continue;
    }
    const failure = failureOf(one);
    if (failure !== undefined) {
      rows.refused.push({ index, reason: failure });
      if (record.type !== "deleted" && !last.has(slotOf(record))) {
        rows.refusedKeys.push({
          key: record.type === "daily" ? dailyKey(record) : record.key,
          of: record.type,
        });
      }
      continue;
    }
    if (last.get(slotOf(record)) !== index) {
      continue;
    }
    keepRow(rows, one);
  }
  return rows;
};
