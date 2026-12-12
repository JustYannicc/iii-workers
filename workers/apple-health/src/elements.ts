// What an import does with each element of the export: a top-level Record, Workout or
// ActivitySummary goes to the translator when it closes (an ActivitySummary as it opens), with the
// `HKTimeZone` and the workout statistics found inside it; every other element is counted by name
// and left where it is, for the functions that read it from the export. A workout keeps the
// statistics of at most MAX_WORKOUT_STATISTICS types, each only the attributes a workout record
// takes, detached; a statistic of a type past them is counted as left.
import { detached } from "./detached.ts";
import type { Attributes, Visitor } from "./document.ts";
import { MAX_WORKOUT_STATISTICS, tooManyRecords } from "./limits.ts";
import type { Translator } from "./records.ts";

/** The attributes of a WorkoutStatistics a workout record takes. */
const STATISTIC_FIELDS = ["average", "maximum", "sum", "unit"] as const;

const statistic = (attrs: Attributes): Attributes => {
  const kept: Record<string, string> = {};
  for (const field of STATISTIC_FIELDS) {
    const value = attrs[field];
    if (value !== undefined) {
      kept[field] = detached(value);
    }
  }
  return kept;
};

interface Open {
  readonly name: "Record" | "Workout";
  readonly attrs: Attributes;
  zone: string | undefined;
  /** WorkoutStatistics by type, with the depth each was found at. */
  readonly stats: Map<string, { depth: number; attrs: Attributes }>;
}

/** The most records any one element hands the translator: an ActivitySummary's two. */
export const MAX_RECORDS_PER_ELEMENT = 2;

export class ImportElements implements Visitor {
  private current: Open | undefined;
  private readonly translator: Translator;
  private readonly maxRecords: number;

  constructor(translator: Translator, maxRecords: number) {
    this.translator = translator;
    this.maxRecords = maxRecords;
  }

  private seen(): void {
    const { tally } = this.translator;
    tally.recordsSeen += 1;
    if (tally.recordsSeen > this.maxRecords) {
      throw tooManyRecords(this.maxRecords);
    }
  }

  readonly open = (name: string, attrs: Attributes, depth: number): void => {
    const { tally } = this.translator;
    if (depth === 1) {
      this.current = undefined;
      if (name === "Record" || name === "Workout") {
        this.seen();
        this.current = { attrs, name, stats: new Map(), zone: undefined };
      } else if (name === "ActivitySummary") {
        this.seen();
        this.translator.activity(attrs);
      } else if (name === "ExportDate") {
        tally.exported =
          attrs.value === undefined ? undefined : detached(attrs.value);
      } else {
        tally.ignore(name);
      }
      return;
    }
    const { current } = this;
    if (current === undefined) {
      return;
    }
    if (current.name === "Workout" && name === "WorkoutStatistics") {
      // The shallowest of each type: those inside a WorkoutActivity repeat the workout's.
      const type = attrs.type ?? "";
      const known = current.stats.get(type);
      if (known === undefined && current.stats.size >= MAX_WORKOUT_STATISTICS) {
        tally.ignore("Workout/WorkoutStatistics");
      } else if (known === undefined || known.depth > depth) {
        current.stats.set(detached(type), { attrs: statistic(attrs), depth });
      }
      return;
    }
    if (depth !== 2) {
      return;
    }
    if (name === "MetadataEntry" && attrs.key === "HKTimeZone") {
      current.zone = attrs.value;
      return;
    }
    // Metadata, beat-to-beat lists, workout events and activities, routes, nested records.
    tally.ignore(`${current.name}/${name}`);
  };

  readonly close = (_name: string, depth: number): void => {
    const { current } = this;
    if (depth !== 1 || current === undefined) {
      return;
    }
    this.current = undefined;
    if (current.name === "Record") {
      this.translator.record(current.attrs, current.zone);
    } else {
      const stats = new Map(
        [...current.stats].map(([type, found]) => [type, found.attrs])
      );
      this.translator.workout(current.attrs, current.zone, stats);
    }
  };
}
