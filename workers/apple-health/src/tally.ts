// What an import has seen so far, as counts: per kind with its first and last day, per skipped
// type, per element left in the export. Nothing in it is a value or a source's name. Names come
// from the file, so they are keys of a Map: a type called "constructor" or "__proto__" is a name
// like any other, never a property an object already has, and each is detached from the XML.
import { detached } from "./detached.ts";

/** Apple has about two hundred types; a file naming more is counted, not listed. */
const MAX_TYPES = 500;
const OTHER_TYPES = "(other types)";
/** Apple writes about a dozen kinds of element; a file naming more is counted, not listed. */
const MAX_ELEMENTS = 100;
const OTHER_ELEMENTS = "(other elements)";

export interface Span {
  count: number;
  /** The first day, in the person's own time zone. */
  first: string;
  last: string;
}

/** `by` more under `name` in `counts`, or under `other` once `max` names are counted. */
const countIn = (
  counts: Map<string, number>,
  name: string,
  max: number,
  other: string,
  by = 1
) => {
  const known = counts.get(name);
  if (known !== undefined) {
    counts.set(name, known + by);
    return;
  }
  const counted = counts.size < max ? detached(name) : other;
  counts.set(counted, (counts.get(counted) ?? 0) + by);
};

export class Tally {
  recordsSeen = 0;
  sleepSessions = 0;
  workouts = 0;
  /** Nights skipped for holding more spans than a night can (limits.ts, MAX_NIGHT_SPANS). */
  sleepNightsSkipped = 0;
  xmlErrors = 0;
  /** XML read: inflated from the zip, or the file itself. */
  xmlBytes = 0;
  /** The export's own date, as Apple wrote it. */
  exported: string | undefined;
  readonly byKind = new Map<string, Span>();
  readonly skippedByType = new Map<string, number>();
  /** Elements read and left in the export: top-level by name, inside a Record or Workout as `Workout/WorkoutEvent`. */
  readonly ignoredByElement = new Map<string, number>();

  /** One record of a kind (or sleep, or workout) on a day. */
  count(of: string, date: string): void {
    const span = this.byKind.get(of);
    if (span === undefined) {
      this.byKind.set(of, { count: 1, first: date, last: date });
      return;
    }
    span.count += 1;
    if (date < span.first) {
      span.first = date;
    }
    if (date > span.last) {
      span.last = date;
    }
  }

  /** Records not imported, by their type; past MAX_TYPES distinct ones, under OTHER_TYPES. */
  skip(type: string, count = 1): void {
    countIn(
      this.skippedByType,
      type.slice(0, 200),
      MAX_TYPES,
      OTHER_TYPES,
      count
    );
  }

  /** An element left in the export; past MAX_ELEMENTS distinct ones, under OTHER_ELEMENTS. */
  ignore(element: string): void {
    countIn(
      this.ignoredByElement,
      element.slice(0, 120),
      MAX_ELEMENTS,
      OTHER_ELEMENTS
    );
  }
}

/** Counts by name as a plain object, every name its own property. */
export const byName = <A>(counts: ReadonlyMap<string, A>): Record<string, A> =>
  Object.fromEntries(counts);
