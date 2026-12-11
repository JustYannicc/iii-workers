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
): number | string => {
  if (record.offset !== undefined) {
    return record.offset;
  }
  if (record.time_zone !== undefined) {
    return (
      offsetIn(record.time_zone, ms) ??
      `the time zone ${record.time_zone} is not known`
    );
  }
  return offsetIn(fallbackZone, ms) ?? 0;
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
  readonly deletions: Deletion[];
  readonly refused: { index: number; reason: string }[];
  readonly samples: SampleRow[];
  readonly sleeps: SleepRow[];
  readonly workouts: WorkoutRow[];
}

const span = (start: string, end: string | undefined) => {
  const startMs = Date.parse(start);
  const endMs = end === undefined ? startMs : Date.parse(end);
  return endMs < startMs
    ? `it ends (${end}) before it starts (${start})`
    : { endMs, startMs };
};

const sampleRow = (record: SampleRecord, zone: string): SampleRow | string => {
  const times = span(record.start, record.end);
  if (typeof times === "string") {
    return times;
  }
  const value = toCanonical(record.kind, record.value, record.unit);
  if (typeof value === "string") {
    return value;
  }
  const offset = place(record, times.startMs, zone);
  if (typeof offset === "string") {
    return offset;
  }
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
};

const dailyRow = (record: DailyRecord): DailyRow | string => {
  const value = toCanonical(record.kind, record.value, record.unit);
  if (typeof value === "string") {
    return value;
  }
  return {
    date: record.date,
    key: `${record.kind}/${record.date}`,
    kind: record.kind,
    origin: originOf(record.origin),
    value,
  };
};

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

const sleepRow = (record: SleepRecord, zone: string): SleepRow | string => {
  const times = span(record.start, record.end);
  if (typeof times === "string") {
    return times;
  }
  const offset = place(record, times.endMs, zone);
  if (typeof offset === "string") {
    return offset;
  }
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
};

const workoutRow = (
  record: WorkoutRecord,
  zone: string
): WorkoutRow | string => {
  const times = span(record.start, record.end);
  if (typeof times === "string") {
    return times;
  }
  const offset = place(record, times.startMs, zone);
  if (typeof offset === "string") {
    return offset;
  }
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
};

const lastByKey = <R extends { readonly key: string }>(list: R[]) => [
  ...new Map(list.map((row) => [row.key, row])).values(),
];

/**
 * Sorts a batch into rows per table. Within a batch the last record with a key wins, as it would
 * have if handed in one by one.
 */
export const toRows = (
  records: readonly HealthRecord[],
  zone: string
): Rows => {
  const rows: Rows = {
    dailies: [],
    deletions: [],
    refused: [],
    samples: [],
    sleeps: [],
    workouts: [],
  };
  const keep = <R>(index: number, row: R | string, into: R[]): void => {
    if (typeof row === "string") {
      rows.refused.push({ index, reason: row });
    } else {
      into.push(row);
    }
  };
  for (const [index, record] of records.entries()) {
    switch (record.type) {
      case "sample": {
        keep(index, sampleRow(record, zone), rows.samples);
        break;
      }
      case "daily": {
        keep(index, dailyRow(record), rows.dailies);
        break;
      }
      case "sleep": {
        keep(index, sleepRow(record, zone), rows.sleeps);
        break;
      }
      case "workout": {
        keep(index, workoutRow(record, zone), rows.workouts);
        break;
      }
      case "deleted": {
        rows.deletions.push(record);
        break;
      }
      default: {
        break;
      }
    }
  }
  return {
    ...rows,
    dailies: lastByKey(rows.dailies),
    samples: lastByKey(rows.samples),
    sleeps: lastByKey(rows.sleeps),
    workouts: lastByKey(rows.workouts),
  };
};
