// One element of the export in, the health layer's records out. Samples, workouts and daily
// summaries leave as soon as their element closes; sleep spans wait, per source, until the end,
// because one night's spans may be anywhere in the file.
import { toCanonical } from "health/contracts";
import type {
  HealthRecord,
  Origin,
  SampleRecord,
  Stage,
  WorkoutRecord,
} from "health/contracts";

import {
  activityOf,
  instant,
  isZone,
  kilocalories,
  kindOf,
  localDate,
  metres,
  offsetIn,
  originOf,
  parseDate,
  sampleValue,
  shortHash,
  SLEEP_TYPE,
  stageOf,
} from "./apple.ts";
import type { Moment } from "./apple.ts";
import { Tally } from "./tally.ts";

export interface TranslateOptions {
  /** The person's usual IANA zone, for records without their own; else the written offset. */
  readonly timeZone: string | undefined;
  readonly skipTypes: ReadonlySet<string>;
  readonly sleepGapMinutes: number;
}

export type Attributes = Readonly<Record<string, string>>;

interface SleepSpan {
  readonly end: number;
  readonly stage: Stage;
  readonly start: Moment;
  readonly zone: string | undefined;
}

interface SleepSource {
  readonly origin: Origin;
  readonly spans: SleepSpan[];
}

const DAY = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u;

const finite = (raw: string | undefined) =>
  raw !== undefined && Number.isFinite(Number(raw)) ? Number(raw) : undefined;

export class Translator {
  readonly tally = new Tally();
  private readonly sleep = new Map<string, SleepSource>();
  private readonly options: TranslateOptions;
  private readonly emit: (record: HealthRecord) => void;

  constructor(options: TranslateOptions, emit: (record: HealthRecord) => void) {
    this.options = options;
    this.emit = emit;
  }

  /** Where a record was made: its own zone, else the setting, else the offset Apple wrote. */
  private place(zone: string | undefined, at: Moment) {
    const chosen =
      zone !== undefined && isZone(zone) ? zone : this.options.timeZone;
    if (chosen === undefined) {
      return { fields: { offset: at.written }, offset: at.written };
    }
    return {
      fields: { time_zone: chosen },
      offset: offsetIn(chosen, at.ms) ?? at.written,
    };
  }

  /** A top-level `Record`, with its `HKTimeZone` metadata when it had one. */
  record(attrs: Attributes, zone: string | undefined): void {
    const type = attrs.type ?? "(no type)";
    const start = parseDate(attrs.startDate);
    const end = parseDate(attrs.endDate) ?? start;
    if (
      this.options.skipTypes.has(type) ||
      start === undefined ||
      end === undefined
    ) {
      this.tally.skip(type);
      return;
    }
    const origin = originOf(attrs.sourceName, attrs.device);
    if (type === SLEEP_TYPE) {
      const stage = stageOf(attrs.value);
      if (stage === undefined) {
        this.tally.skip(type);
        return;
      }
      this.sleepOf(attrs, origin).spans.push({
        end: end.ms,
        stage,
        start,
        zone,
      });
      return;
    }
    const kind = kindOf(type);
    const sample =
      kind === undefined
        ? undefined
        : sampleValue(type, kind, attrs.value, attrs.unit, start.ms, end.ms);
    if (kind === undefined || sample === undefined) {
      this.tally.skip(type);
      return;
    }
    const placed = this.place(zone, start);
    const record: SampleRecord = {
      key: shortHash(
        `${type}|${attrs.sourceName ?? ""}|${start.ms}|${end.ms}|${attrs.value ?? ""}`
      ),
      kind,
      origin,
      start: instant(start.ms),
      type: "sample",
      unit: sample.unit,
      value: sample.value,
      ...(end.ms === start.ms ? {} : { end: instant(end.ms) }),
      ...placed.fields,
    };
    this.tally.count(kind, localDate(start.ms, placed.offset));
    this.emit(record);
  }

  private sleepOf(attrs: Attributes, origin: Origin): SleepSource {
    const id = `${attrs.sourceName ?? ""}|${origin.device ?? ""}`;
    let source = this.sleep.get(id);
    if (source === undefined) {
      source = { origin, spans: [] };
      this.sleep.set(id, source);
    }
    return source;
  }

  /** A `Workout`, with its statistics by type (the shallowest of each) and its zone. */
  workout(
    attrs: Attributes,
    zone: string | undefined,
    stats: ReadonlyMap<string, Attributes>
  ): void {
    const type = attrs.workoutActivityType ?? "HKWorkoutActivityTypeOther";
    const start = parseDate(attrs.startDate);
    const end = parseDate(attrs.endDate);
    if (
      this.options.skipTypes.has(type) ||
      start === undefined ||
      end === undefined
    ) {
      this.tally.skip(type);
      return;
    }
    const stat = (name: string) => stats.get(`HKQuantityTypeIdentifier${name}`);
    const distanceStat = [...stats.entries()].find(([name]) =>
      name.startsWith("HKQuantityTypeIdentifierDistance")
    )?.[1];
    const energyStat = stat("ActiveEnergyBurned");
    const heart = stat("HeartRate");
    const bpm = (raw: string | undefined) =>
      heart?.unit === "count/min" ? finite(raw) : undefined;
    const numbers = {
      distance:
        metres(attrs.totalDistance, attrs.totalDistanceUnit) ??
        metres(distanceStat?.sum, distanceStat?.unit),
      energy:
        kilocalories(attrs.totalEnergyBurned, attrs.totalEnergyBurnedUnit) ??
        kilocalories(energyStat?.sum, energyStat?.unit),
      heart_rate_average: bpm(heart?.average),
      heart_rate_max: bpm(heart?.maximum),
      steps: finite(stat("StepCount")?.sum),
    };
    const placed = this.place(zone, start);
    const record: WorkoutRecord = {
      activity: activityOf(type),
      end: instant(end.ms),
      key: shortHash(`${type}|${attrs.sourceName ?? ""}|${start.ms}|${end.ms}`),
      origin: originOf(attrs.sourceName, attrs.device),
      start: instant(start.ms),
      type: "workout",
      ...Object.fromEntries(
        Object.entries(numbers).filter(([, value]) => value !== undefined)
      ),
      ...placed.fields,
    };
    this.tally.workouts += 1;
    this.tally.count("workout", localDate(start.ms, placed.offset));
    this.emit(record);
  }

  /** An `ActivitySummary`: the day's move energy and exercise minutes as Apple counted them. */
  activity(attrs: Attributes): void {
    const date = attrs.dateComponents ?? "";
    const origin = { app: "Activity" };
    let sent = 0;
    const daily = (
      kind: "active_energy" | "active_minutes",
      raw: string | undefined,
      unit: string
    ) => {
      const value = Number(raw);
      if (
        raw === undefined ||
        !Number.isFinite(value) ||
        typeof toCanonical(kind, value, unit) !== "number"
      ) {
        return;
      }
      sent += 1;
      this.tally.count(kind, date);
      this.emit({ date, kind, origin, type: "daily", unit, value });
    };
    if (DAY.test(date)) {
      daily(
        "active_energy",
        attrs.activeEnergyBurned,
        attrs.activeEnergyBurnedUnit ?? "kcal"
      );
      daily("active_minutes", attrs.appleExerciseTime, "min");
    }
    if (sent === 0) {
      this.tally.skip("ActivitySummary");
    }
  }

  /** The buffered sleep, as one record per session: spans closer than the gap are one night. */
  finish(): void {
    const gap = this.options.sleepGapMinutes * 60_000;
    for (const [id, source] of this.sleep) {
      const spans = source.spans.toSorted((a, b) => a.start.ms - b.start.ms);
      let session: SleepSpan[] = [];
      let until = Number.NEGATIVE_INFINITY;
      for (const span of spans) {
        if (session.length > 0 && span.start.ms - until > gap) {
          this.night(id, source.origin, session, until);
          session = [];
        }
        session.push(span);
        until = session.length === 1 ? span.end : Math.max(until, span.end);
      }
      if (session.length > 0) {
        this.night(id, source.origin, session, until);
      }
    }
    this.sleep.clear();
  }

  private night(
    id: string,
    origin: Origin,
    spans: readonly SleepSpan[],
    end: number
  ): void {
    const [first] = spans;
    if (first === undefined) {
      return;
    }
    const placed = this.place(first.zone, first.start);
    this.tally.sleepSessions += 1;
    this.tally.count("sleep", localDate(end, placed.offset));
    this.emit({
      end: instant(end),
      key: `sleep/${shortHash(id)}/${instant(first.start.ms)}`,
      origin,
      stages: spans.map((span) => ({
        end: instant(span.end),
        stage: span.stage,
        start: instant(span.start.ms),
      })),
      start: instant(first.start.ms),
      type: "sleep",
      ...placed.fields,
    });
  }
}
