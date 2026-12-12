// Sleep spans held until the end of the export, then grouped into nights. One night's spans may
// be anywhere in the file, so they wait; they wait in typed arrays per source (about 25 bytes a
// span rather than an object each), are sorted in place by an index, and leave one night at a
// time, so whoever reads the nights can hand them on between two. Spans and sources are capped
// (MAX_SLEEP_SPANS, MAX_SLEEP_SOURCES); a night past MAX_NIGHT_SPANS is skipped and counted.
import type { Origin, SleepRecord, Stage } from "health/contracts";

import { instant } from "./apple.ts";
import type { Moment } from "./apple.ts";
import {
  MAX_NIGHT_SPANS,
  MAX_SLEEP_SOURCES,
  MAX_SLEEP_SPANS,
  sleepTooLarge,
  tooManySleepSources,
} from "./limits.ts";

const STAGES: readonly Stage[] = [
  "asleep",
  "awake",
  "deep",
  "in_bed",
  "light",
  "out_of_bed",
  "rem",
];
const STAGE_INDEX = new Map(STAGES.map((stage, index) => [stage, index]));

/** One source's spans, column by column; `zone` 0 is none, else an index into the zones + 1. */
interface Spans {
  readonly origin: Origin;
  length: number;
  start: Float64Array;
  end: Float64Array;
  written: Int16Array;
  stage: Uint8Array;
  zone: Uint16Array;
}

const FIRST = 16;

const newSpans = (origin: Origin): Spans => ({
  end: new Float64Array(FIRST),
  length: 0,
  origin,
  stage: new Uint8Array(FIRST),
  start: new Float64Array(FIRST),
  written: new Int16Array(FIRST),
  zone: new Uint16Array(FIRST),
});

/** `to`, holding `from` at its start. */
const grown = <T extends Float64Array | Int16Array | Uint8Array | Uint16Array>(
  from: T,
  to: T
): T => {
  to.set(from);
  return to;
};

const pushSpan = (
  spans: Spans,
  start: Moment,
  end: number,
  stage: number,
  zone: number
): void => {
  if (spans.length === spans.start.length) {
    const size = spans.length * 2;
    spans.start = grown(spans.start, new Float64Array(size));
    spans.end = grown(spans.end, new Float64Array(size));
    spans.written = grown(spans.written, new Int16Array(size));
    spans.stage = grown(spans.stage, new Uint8Array(size));
    spans.zone = grown(spans.zone, new Uint16Array(size));
  }
  const at = spans.length;
  spans.start[at] = start.ms;
  spans.end[at] = end;
  spans.written[at] = start.written;
  spans.stage[at] = stage;
  spans.zone[at] = zone;
  spans.length += 1;
};

/** Where a night was made, as the translator places a record. */
export type Place = (
  zone: string | undefined,
  at: Moment
) => {
  readonly fields: { offset: number } | { time_zone: string };
  readonly offset: number;
};

/** A night ready to hand in, with the day it is counted on (the day it ends). */
export interface Night {
  readonly record: SleepRecord;
  readonly end: number;
  readonly offset: number;
}

export class SleepSpans {
  /** Spans by source, keyed by a hash of its app and device. */
  private readonly sources = new Map<string, Spans>();
  /** Zones as Intl names them, each kept once; there are a few hundred. */
  private readonly zones: string[] = [];
  private readonly zoneIndex = new Map<string, number>();
  private total = 0;
  /** Nights skipped for holding more than MAX_NIGHT_SPANS spans, and their spans. */
  readonly skipped = { nights: 0, spans: 0 };

  /**
   * One span of a source (`id`, a hash of its app and device). Throws past MAX_SLEEP_SPANS spans
   * or MAX_SLEEP_SOURCES sources.
   */
  add(
    id: string,
    origin: Origin,
    start: Moment,
    end: number,
    stage: Stage,
    zone: string | undefined
  ): void {
    this.total += 1;
    if (this.total > MAX_SLEEP_SPANS) {
      throw sleepTooLarge();
    }
    let spans = this.sources.get(id);
    if (spans === undefined) {
      if (this.sources.size >= MAX_SLEEP_SOURCES) {
        throw tooManySleepSources();
      }
      spans = newSpans(origin);
      this.sources.set(id, spans);
    }
    pushSpan(spans, start, end, STAGE_INDEX.get(stage) ?? 0, this.zoneOf(zone));
  }

  /** A zone's index + 1, each zone kept once; 0 for none. */
  private zoneOf(zone: string | undefined): number {
    if (zone === undefined) {
      return 0;
    }
    const known = this.zoneIndex.get(zone);
    if (known !== undefined) {
      return known;
    }
    this.zones.push(zone);
    this.zoneIndex.set(zone, this.zones.length);
    return this.zones.length;
  }

  /**
   * The nights, one at a time: per source, spans in order of their start, those closer than
   * `gapMs` one night. A night of more than MAX_NIGHT_SPANS is skipped and counted in `skipped`.
   * A source's spans are let go once its last night has left.
   *
   * @yields {Night} Each night, with the day it is counted on.
   */
  *nights(gapMs: number, place: Place): Generator<Night, void, undefined> {
    for (const [id, spans] of this.sources) {
      const { length, start, end } = spans;
      const order = new Uint32Array(length);
      for (let index = 0; index < length; index += 1) {
        order[index] = index;
      }
      order.sort((a, b) => (start[a] ?? 0) - (start[b] ?? 0));
      let from = 0;
      let until = Number.NEGATIVE_INFINITY;
      for (let at = 0; at <= length; at += 1) {
        const index = order[at];
        const begins = index === undefined ? undefined : (start[index] ?? 0);
        if (at > from && (begins === undefined || begins - until > gapMs)) {
          if (at - from > MAX_NIGHT_SPANS) {
            this.skipped.nights += 1;
            this.skipped.spans += at - from;
          } else {
            yield this.night(id, spans, order.subarray(from, at), until, place);
          }
          from = at;
        }
        if (index !== undefined) {
          const ends = end[index] ?? 0;
          until = at === from ? ends : Math.max(until, ends);
        }
      }
      this.sources.delete(id);
    }
  }

  private night(
    id: string,
    spans: Spans,
    order: Uint32Array,
    until: number,
    place: Place
  ): Night {
    const first = order[0] ?? 0;
    const firstStart: Moment = {
      ms: spans.start[first] ?? 0,
      written: spans.written[first] ?? 0,
    };
    const zone = spans.zone[first] ?? 0;
    const placed = place(
      zone === 0 ? undefined : this.zones[zone - 1],
      firstStart
    );
    const stages = Array.from(order, (index) => ({
      end: instant(spans.end[index] ?? 0),
      stage: STAGES[spans.stage[index] ?? 0] ?? "asleep",
      start: instant(spans.start[index] ?? 0),
    }));
    return {
      end: until,
      offset: placed.offset,
      record: {
        end: instant(until),
        key: `sleep/${id}/${instant(firstStart.ms)}`,
        origin: spans.origin,
        stages,
        start: instant(firstStart.ms),
        type: "sleep",
        ...placed.fields,
      },
    };
  }
}
