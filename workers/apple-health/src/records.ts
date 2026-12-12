// One element of the export in, the health layer's records out. Samples, workouts and daily
// summaries leave as soon as their element closes; sleep spans wait, per source, until the end,
// because one night's spans may be anywhere in the file (sleep.ts), and leave night by night.
import { Result } from "effect";
import type { Types } from "effect";
import { toCanonical } from "health/contracts";
import type {
  HealthRecord,
  SampleRecord,
  WorkoutRecord,
} from "health/contracts";

import {
  activityOf,
  deviceKey,
  instant,
  kilocalories,
  kindOf,
  metres,
  originOf,
  parseDate,
  sampleValue,
  shortHash,
  SLEEP_TYPE,
  stageOf,
} from "./apple.ts";
import type { Moment } from "./apple.ts";
import type { Attributes } from "./document.ts";
import { SleepSpans } from "./sleep.ts";
import { Tally } from "./tally.ts";
import { knownZone, localDate, offsetIn } from "./zones.ts";

export interface TranslateOptions {
  /** The person's usual IANA zone, for records without their own; else the written offset. */
  readonly timeZone: string | undefined;
  readonly skipTypes: ReadonlySet<string>;
  readonly sleepGapMinutes: number;
}

const DAY = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u;

const finite = (raw: string | undefined) =>
  raw !== undefined && Number.isFinite(Number(raw)) ? Number(raw) : undefined;

export class Translator {
  readonly tally = new Tally();
  private readonly sleep = new SleepSpans();
  private readonly options: TranslateOptions;
  private readonly emit: (record: HealthRecord) => void;

  constructor(options: TranslateOptions, emit: (record: HealthRecord) => void) {
    this.options = options;
    this.emit = emit;
  }

  /** Where a record was made: its own zone, else the setting, else the offset Apple wrote. */
  private readonly place = (zone: string | undefined, at: Moment) => {
    const chosen =
      (zone === undefined ? undefined : knownZone(zone)) ??
      this.options.timeZone;
    if (chosen === undefined) {
      return { fields: { offset: at.written }, offset: at.written };
    }
    return {
      fields: { time_zone: chosen },
      offset: offsetIn(chosen, at.ms) ?? at.written,
    };
  };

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
      this.sleep.add(
        shortHash(`${attrs.sourceName ?? ""}|${origin.device ?? ""}`),
        origin,
        start,
        end.ms,
        stage,
        zone === undefined ? undefined : knownZone(zone)
      );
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
    const record: Types.Mutable<SampleRecord> = {
      // Two samples alike in all of these are one record: the layer keeps the last.
      key: shortHash(
        `${type}|${attrs.sourceName ?? ""}|${deviceKey(attrs.device)}|${start.ms}|${end.ms}|${attrs.value ?? ""}|${attrs.unit ?? ""}`
      ),
      kind,
      origin,
      start: instant(start.ms),
      type: "sample",
      unit: sample.unit,
      value: sample.value,
      ...placed.fields,
    };
    if (end.ms !== start.ms) {
      record.end = instant(end.ms);
    }
    this.tally.count(kind, localDate(start.ms, placed.offset));
    this.emit(record);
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
        Result.isFailure(toCanonical(kind, value, unit))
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

  /**
   * The held sleep, one night of one source each step: spans closer than the gap are one night,
   * counted on the day it ends. A night of more than MAX_NIGHT_SPANS spans is skipped: its spans
   * are counted under the sleep type in `skippedByType`, and the night in `sleepNightsSkipped`.
   *
   * @yields {void} After each night is handed to `emit`.
   */
  *finish(): Generator<void, void, undefined> {
    for (const night of this.sleep.nights(
      this.options.sleepGapMinutes * 60_000,
      this.place
    )) {
      this.tally.sleepSessions += 1;
      this.tally.count("sleep", localDate(night.end, night.offset));
      this.emit(night.record);
      yield;
    }
    const { nights, spans } = this.sleep.skipped;
    this.tally.sleepNightsSkipped += nights;
    if (spans > 0) {
      this.tally.skip(SLEEP_TYPE, spans);
    }
  }
}
