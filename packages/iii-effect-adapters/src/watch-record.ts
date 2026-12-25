// What a watch keeps in `state`, and what one look makes of it. Pure: watch.ts reads the service,
// writes the record and raises the event.
import { Schema } from "effect";
import type { WireSchema } from "iii-effect/contract";

import { Owner } from "./owner.ts";
import { StoppedBecause, WatchItem, WatchStatus } from "./watch-contract.ts";

/** The thing at one moment: its state, and the service's own change time or version of it. */
export interface Seen<Snapshot> {
  readonly snapshot: Snapshot;
  /** Part of the ids of what this look finds, beside a count of their own: it may stand still. */
  readonly version: string;
}

/** The record of one watch, by its worker's thing, snapshot and event. */
export const recordOf = <Thing, Snapshot, Event>(
  thing: WireSchema<Thing>,
  snapshot: WireSchema<Snapshot>,
  event: WireSchema<Event>
) => {
  const Moment = Schema.Struct({ snapshot, version: Schema.String });
  return Schema.Struct({
    ended_at: Schema.optionalKey(Schema.Finite),
    expires_at: Schema.String,
    failures: Schema.Int,
    // The last number given to an event or an item. It starts from the clock, so that a watch_id used
    // again after its record is gone does not repeat one.
    ids: Schema.Int,
    last_error: Schema.optionalKey(Schema.String),
    // When the thing was last read, in milliseconds: of two watches of it, the newer look counts.
    looked_at: Schema.Finite,
    // An event decided on and not known to have gone out: sent again as it is, before any other.
    owed: Schema.optionalKey(event),
    // The account it reads: its record goes when the person removes that one.
    owner: Schema.optionalKey(Owner),
    // Events in a row that led nowhere.
    quiet: Schema.Int,
    // Grows by one at every write, so a stale copy never compares equal.
    revision: Schema.Int,
    seen: Moment,
    status: WatchStatus,
    stopped_because: Schema.optionalKey(StoppedBecause),
    thing,
    // What the chat was last told: news is what differs from it, however long nobody listened.
    told: Moment,
    // What was found since, oldest first; once the watch has ended, what was never told.
    untold: Schema.Array(WatchItem),
    watch_id: Schema.String,
  });
};

export interface WatchRecord<Thing, Snapshot, Event = unknown> {
  readonly ended_at?: number;
  readonly expires_at: string;
  readonly failures: number;
  readonly ids: number;
  readonly last_error?: string;
  readonly looked_at: number;
  readonly owed?: Event;
  readonly owner?: Owner;
  readonly quiet: number;
  readonly revision: number;
  readonly seen: Seen<Snapshot>;
  readonly status: WatchStatus;
  readonly stopped_because?: StoppedBecause;
  readonly thing: Thing;
  readonly told: Seen<Snapshot>;
  readonly untold: readonly WatchItem[];
  readonly watch_id: string;
}

/** What a worker says about its thing. */
export interface Judge<Snapshot> {
  /**
   * What changed between two states that a person would act on, by kind (`rescheduled`,
   * `reopened`), in the order to tell it. Empty for anything else: a label, a new position.
   */
  readonly news: (told: Snapshot, now: Snapshot) => readonly string[];
  /** The kind of its end (`completed`, `gone`) once the thing is done. */
  readonly done: (now: Snapshot) => string | undefined;
  /**
   * Whether news moves the thing forward; true unless given. Give it where news can go back and
   * forth without end, such as comments two agents answer each other with.
   */
  readonly progress?: (kinds: readonly string[]) => boolean;
}

export interface Limits {
  /** Failed looks in a row before the watch gives up. */
  readonly failures: number;
  /** Events in a row that led nowhere before it gives up. */
  readonly quiet: number;
  /** How long it waits, in milliseconds, for somebody to observe it again. */
  readonly unobservedMs: number;
}

export const LIMITS: Limits = {
  failures: 8,
  quiet: 10,
  unobservedMs: 60 * 60 * 1000,
};

export interface Step<R> {
  readonly next: R;
  /** The items of an event to raise; none of them when only the watch ends. */
  readonly tell?: readonly WatchItem[];
}

const ENDED: Record<StoppedBecause, WatchStatus> = {
  done: "completed",
  expired: "expired",
  no_observer: "stopped",
  no_progress: "stopped",
  unreadable: "stopped",
  unwatched: "stopped",
};

/** `record` ended for `because`. */
export const ended = <Thing, Snapshot, Event>(
  record: WatchRecord<Thing, Snapshot, Event>,
  because: StoppedBecause,
  now: number
): WatchRecord<Thing, Snapshot, Event> => ({
  ...record,
  ended_at: now,
  status: ENDED[because],
  stopped_because: because,
});

/** What was found and not told: by an event still on its way, and what came after it. */
export const untoldOf = ({
  owed,
  untold,
}: {
  readonly owed?: { readonly items: readonly WatchItem[] };
  readonly untold: readonly WatchItem[];
}): readonly WatchItem[] => [...(owed?.items ?? []), ...untold];

/** The id of the watch's `n`th event or item, found with the thing at `version`. */
export const idOf = (watchId: string, n: number, version: string) =>
  `${watchId}/${n}/${version}`;

/** What is news between two states, by kind; that the thing is done comes last. */
export const newsSince = <Snapshot>(
  judge: Judge<Snapshot>,
  told: Snapshot,
  now: Snapshot
): readonly string[] => {
  const done = judge.done(now);
  const kinds = judge.news(told, now);
  return done === undefined || done === judge.done(told)
    ? [...new Set(kinds)]
    : [...new Set([...kinds.filter((kind) => kind !== done), done])];
};

/**
 * What a chat that calls `watch` again was not told up to `seen`, besides an event still on its
 * way. What an ended watch had found stays as it is, and what changed since its last look comes
 * after it; of one it stopped itself, a chat has missed nothing.
 */
export const caughtUp = <Thing, Snapshot, Event>(
  judge: Judge<Snapshot>,
  record: WatchRecord<Thing, Snapshot, Event>,
  seen: Seen<Snapshot>,
  now: number
): Pick<WatchRecord<Thing, Snapshot, Event>, "ids" | "untold"> => {
  if (record.status === "active") {
    return foundLook(judge, record, seen, now);
  }
  if (record.stopped_because === "unwatched") {
    return { ids: record.ids, untold: [] };
  }
  const since = { ...record, told: record.seen, untold: [] };
  const { ids, untold } = foundLook(judge, since, seen, now);
  return { ids, untold: [...record.untold, ...untold] };
};

/**
 * `record` after a look that failed for `reason`. Only what was answered and cannot be read
 * `counts` towards giving up: a service that is down, or asks for time, is waited for.
 */
export const failedLook = <Thing, Snapshot, Event>(
  record: WatchRecord<Thing, Snapshot, Event>,
  { counts, reason }: { readonly counts: boolean; readonly reason: string }
): WatchRecord<Thing, Snapshot, Event> => ({
  ...record,
  failures: record.failures + (counts ? 1 : 0),
  last_error: reason,
});

/**
 * `record` after a look that found `seen` at `now`. An item keeps its id until it is told, however
 * many looks that takes, unless the same happened again: that is another change. One that was taken
 * back is dropped, but none once the thing is done: `news` may then name nothing but the end.
 */
export const foundLook = <Thing, Snapshot, Event>(
  judge: Judge<Snapshot>,
  { last_error: _last, ...record }: WatchRecord<Thing, Snapshot, Event>,
  seen: Seen<Snapshot>,
  now: number
): WatchRecord<Thing, Snapshot, Event> => {
  const news = newsSince(judge, record.told.snapshot, seen.snapshot);
  const again = newsSince(judge, record.seen.snapshot, seen.snapshot);
  const done = judge.done(seen.snapshot) !== undefined;
  const kept = record.untold.filter(
    ({ kind }) => (done || news.includes(kind)) && !again.includes(kind)
  );
  const found = news
    .filter((kind) => kept.every((item) => item.kind !== kind))
    .map((kind, at) => ({
      event_id: idOf(record.watch_id, record.ids + at + 1, seen.version),
      kind,
    }));
  return {
    ...record,
    failures: 0,
    ids: record.ids + found.length,
    looked_at: now,
    seen,
    untold: [...kept, ...found],
  };
};

/** The latest look of the watches of one thing; none when there is no watch. */
export const newestOf = <Thing, Snapshot, Event>(
  records: readonly WatchRecord<Thing, Snapshot, Event>[]
): Seen<Snapshot> | undefined => {
  let [newest] = records;
  for (const record of records) {
    if (newest === undefined || record.looked_at > newest.looked_at) {
      newest = record;
    }
  }
  return newest?.seen;
};

/** What a pass knows beside the record. */
export interface At {
  /** How long nobody has observed the watch, in milliseconds the worker was there to notice. */
  readonly awayMs: number;
  readonly limits: Limits;
  readonly now: number;
  readonly observed: boolean;
}

const endingOf = (done: boolean, expired: boolean) => {
  if (done) {
    return "done";
  }
  return expired ? "expired" : undefined;
};

/**
 * What to do with a watch after a look: tell the chat, end it, or nothing. Nothing is told and no
 * end but `no_observer` comes while nobody observes: what was found stays untold, and goes out as
 * one event once somebody observes again.
 */
export const stepOf = <Thing, Snapshot, Event>(
  judge: Judge<Snapshot>,
  record: WatchRecord<Thing, Snapshot, Event>,
  { awayMs, limits, now, observed }: At
): Step<WatchRecord<Thing, Snapshot, Event>> => {
  const done = judge.done(record.seen.snapshot) !== undefined;
  const expired = Date.parse(record.expires_at) <= now;
  const ending = endingOf(done, expired);
  if (!observed) {
    return awayMs >= limits.unobservedMs
      ? { next: ended(record, ending ?? "no_observer", now) }
      : { next: record };
  }
  const { untold } = record;
  if (untold.length > 0) {
    const kinds = untold.map(({ kind }) => kind);
    const forward = done || (judge.progress?.(kinds) ?? true);
    const quiet = forward ? 0 : record.quiet + 1;
    const next = { ...record, quiet, told: record.seen, untold: [] };
    const because =
      ending ?? (quiet >= limits.quiet ? "no_progress" : undefined);
    return {
      next: because === undefined ? next : ended(next, because, now),
      tell: untold,
    };
  }
  const because =
    ending ?? (record.failures >= limits.failures ? "unreadable" : undefined);
  return because === undefined
    ? { next: record }
    : { next: ended(record, because, now), tell: [] };
};
