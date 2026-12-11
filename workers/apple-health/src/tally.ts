// What an import has seen so far, as counts: per kind with its first and last day, per skipped
// type. Nothing in it is a value or a source's name.

export interface Span {
  count: number;
  /** The first day, in the person's own time zone. */
  first: string;
  last: string;
}

export class Tally {
  recordsSeen = 0;
  sleepSessions = 0;
  workouts = 0;
  xmlErrors = 0;
  /** The export's own date, as Apple wrote it. */
  exported: string | undefined;
  readonly byKind: Record<string, Span> = {};
  readonly skippedByType: Record<string, number> = {};

  /** One record of a kind (or sleep, or workout) on a day. */
  count(of: string, date: string): void {
    const span = this.byKind[of];
    if (span === undefined) {
      this.byKind[of] = { count: 1, first: date, last: date };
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

  skip(type: string): void {
    this.skippedByType[type] = (this.skippedByType[type] ?? 0) + 1;
  }
}
