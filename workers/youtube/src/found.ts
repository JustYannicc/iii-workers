/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a look found and the cursor its poll answers, decided without reading anything, so the
// poll in watch.ts only reads. The cursor is what the look will have seen once everything it found
// was raised: changes() holds it until then, and asks again from the held cursor, so the same
// cursor and the same answers from YouTube find the same changes. What does not yet qualify (a
// video waiting to go live) is kept on a list the next look asks about again; and each channel's
// first read is its starting point, however late it comes (a first look that could not read it, a
// channel that only now ranks among those walked, or one followed since): what it put out before
// the last look raises nothing, while what came after it is new as on any channel. A channel read
// before keeps its own recent videos with it, so one that comes back after its videos left the
// account's seen list raises none of them again; for it, what is new is what it did not show,
// whatever its date (a video YouTube lists late, or one made public long after it was uploaded).
import { Schema } from "effect";

import { videoIdOf } from "./shapes.ts";
import type { PlaylistItemAnswer, VideoAnswer } from "./shapes.ts";
import { fromStart, pendingAfter, putOutBy } from "./start.ts";

// The videos remembered per account, so one seen stays seen while it is among a channel's newest.
const MOST_SEEN = 5000;
// The channels remembered per account, the most recently read kept: more than are walked at once.
const MOST_CHANNELS = 1000;
// The videos remembered per channel: twice what a look reads of it.
const CHANNEL_SEEN = 20;

export const Seen = Schema.Struct({
  // The account's label in connect: a cursor of another account is no starting point here.
  account: Schema.String,
  checked_at: Schema.String,
  live: Schema.Array(Schema.String),
  seen: Schema.Array(Schema.String),
  upcoming: Schema.Array(Schema.String),
  // A cursor written before these had neither: every channel read then counts as having a
  // starting point, and nothing waits for another try. Each channel's uploads list, with when
  // it was last read and the videos it showed.
  channels: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({ at: Schema.String, seen: Schema.Array(Schema.String) })
    )
  ),
  // Channels a look tried and could not read, by id, with the time their starting point is
  // taken from: the look before the first that tried them.
  pending: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  // How many looks each video waiting to go live has waited, with neither details nor its entry,
  // for a channel that could not be read.
  waits: Schema.optionalKey(Schema.Record(Schema.String, Schema.Int)),
});
export type Seen = typeof Seen.Type;

/** The cursor as changes() keeps it: JSON. */
export const SeenJson = Schema.fromJsonString(Seen);

export const NOTHING_SEEN: Seen = {
  account: "",
  checked_at: "",
  live: [],
  seen: [],
  upcoming: [],
};

/** What the channels read show, and which of their videos the look asks YouTube about. */
export interface Look {
  readonly entries: ReadonlyMap<string, PlaylistItemAnswer>;
  /** Every video the channels read show. */
  readonly ids: readonly string[];
  /** Those not seen before and not part of a starting point. */
  readonly fresh: readonly string[];
  /** A channel's starting point, raising nothing, each with the time it starts from (ms). */
  readonly starting: ReadonlyMap<string, number>;
  /** Whose details the look reads: the fresh, the starting and the waiting. */
  readonly asked: readonly string[];
  /**
   * Channels whose whole read is new (or, read for the first time, after their cutoff): they put
   * out at least as many as a look reads since, so older ones may have gone past it, unraised.
   */
  readonly beyond: number;
}

/** What to ask about, from the last cursor and the uploads lists the walk read. */
export const whatToAsk = (
  was: Seen,
  read: ReadonlyMap<string, readonly PlaylistItemAnswer[]>,
  channelOf: ReadonlyMap<string, string>,
  /** How many of each channel's newest uploads a look reads. */
  perChannel: number
): Look => {
  // A channel never read starts at the last look, or, if looks tried it and could not read it,
  // at the look before the first of them, so a channel skipped meanwhile loses nothing: what it
  // put out before then, by the video's own time or else the entry's (with neither, before), is
  // its starting point. A cursor without channels has no starting points.
  const sinceFor = (playlist: string) =>
    Date.parse(
      was.pending?.[channelOf.get(playlist) ?? playlist] ?? was.checked_at
    );
  const seen = new Set(was.seen);
  const entries = new Map<string, PlaylistItemAnswer>();
  const fresh: string[] = [];
  const start = new Map<string, number>();
  let beyond = 0;
  for (const [playlist, items] of read) {
    // A channel is known by its record, or by a video of it the cursor has seen: a cursor written
    // before records were kept, or a channel whose record was trimmed, has only those.
    const known =
      was.channels?.[playlist] !== undefined ||
      items.some((entry) => seen.has(videoIdOf(entry) ?? ""));
    const shown = new Set(was.channels?.[playlist]?.seen);
    const since = sinceFor(playlist);
    const isNew = (entry: PlaylistItemAnswer) => {
      const id = videoIdOf(entry) ?? "";
      return !seen.has(id) && !shown.has(id);
    };
    // Known, its whole read new; or read for the first time, its whole read after its cutoff.
    const allNew = known
      ? items.every(isNew)
      : !items.some((entry) => putOutBy(entry, since));
    if (items.length >= perChannel && allNew) {
      beyond += 1;
    }
    for (const entry of items) {
      const id = videoIdOf(entry);
      if (id !== undefined && !entries.has(id)) {
        entries.set(id, entry);
        if (seen.has(id) || shown.has(id)) {
          // Seen before.
        } else if (!known && putOutBy(entry, since)) {
          start.set(id, since);
        } else {
          fresh.push(id);
        }
      }
    }
  }
  const ids = [...entries.keys()];
  return {
    asked: [...new Set([...fresh, ...start.keys(), ...was.upcoming])],
    beyond,
    entries,
    fresh,
    ids,
    starting: start,
  };
};

// How many looks a video waiting to go live may wait for a channel that could not be read, when
// it has neither details nor its playlist entry; then it is counted as not_raised and seen.
const MOST_WAITS = 3;

/**
 * What a look found, by what YouTube says of each video: newly live (on-live once), waiting to go
 * live (looked at again next time), or a new upload (on-upload) that was never seen live. A video
 * that was waiting and is now neither live nor waiting (a premiere that ended, a stream that
 * started and ended between two looks) is an upload too. One that was waiting and has no details
 * this time keeps waiting while its channel still shows it, or, while a channel could not be read,
 * for MOST_WAITS looks at most, counted in the cursor.
 */
export const sortOut = (
  look: Look,
  was: Seen,
  details: ReadonlyMap<string, VideoAnswer>,
  /** Whether a channel could not be read this look. */
  skipped: boolean
) => {
  const wasLive = new Set(was.live);
  const waiting = new Set(was.upcoming);
  const current = new Set(look.ids);
  const uploads: string[] = [];
  const lives: string[] = [];
  const upcoming: string[] = [];
  // Kept waiting for a skipped channel, with neither details nor an entry: how long each has.
  const waits: Record<string, number> = {};
  const mayWait = (id: string) => {
    const looks = (was.waits?.[id] ?? 0) + 1;
    if (!skipped || looks > MOST_WAITS) {
      return false;
    }
    waits[id] = looks;
    return true;
  };
  for (const id of new Set([...look.fresh, ...was.upcoming])) {
    const state = details.get(id)?.snippet?.liveBroadcastContent;
    if (state === "live" && !wasLive.has(id)) {
      lives.push(id);
    } else if (
      state === "upcoming" ||
      (!details.has(id) && waiting.has(id) && (current.has(id) || mayWait(id)))
    ) {
      upcoming.push(id);
    } else if (state !== "live" && !wasLive.has(id)) {
      uploads.push(id);
    }
  }
  const start = fromStart(look.starting, details);
  return {
    lives: [...lives, ...start.lives],
    upcoming: [...upcoming, ...start.upcoming],
    unknown: start.unknown,
    uploads: [...uploads, ...start.uploads],
    waits,
  };
};

/**
 * The cursor a look answers: what it will have seen once everything it found was raised, which
 * changes() records only then. What the channels show now comes first, so trimming drops only
 * what left their newest.
 */
export const nextSeen = (input: {
  readonly account: string;
  readonly checkedAt: string;
  readonly look: Look;
  readonly was: Seen;
  readonly details: ReadonlyMap<string, VideoAnswer>;
  readonly upcoming: readonly string[];
  readonly waits: Readonly<Record<string, number>>;
  readonly read: ReadonlyMap<string, readonly PlaylistItemAnswer[]>;
  readonly channelOf: ReadonlyMap<string, string>;
  /** The ids of the channels the look could not read. */
  readonly skipped: readonly string[];
}): Seen => {
  const { details, look, was } = input;
  const current = new Set(look.ids);
  const wasLive = new Set(was.live);
  const channels = new Map(Object.entries(was.channels ?? {}));
  for (const [playlist, items] of input.read) {
    // "No uploads" on a channel never read is no starting point: it stays unknown.
    if (items.length === 0 && !channels.has(playlist)) {
      continue;
    }
    const shows = items.flatMap((entry) => videoIdOf(entry) ?? []);
    const shown = new Set(shows);
    const before = (channels.get(playlist)?.seen ?? []).filter(
      (id) => !shown.has(id)
    );
    channels.set(playlist, {
      at: input.checkedAt,
      seen: [...shows, ...before].slice(0, CHANNEL_SEEN),
    });
  }
  const seen: Seen = {
    account: input.account,
    // The most recently read first, so trimming drops those read longest ago.
    channels: Object.fromEntries(
      [...channels]
        .toSorted(([, a], [, b]) => b.at.localeCompare(a.at))
        .slice(0, MOST_CHANNELS)
    ),
    checked_at: input.checkedAt,
    // Still live: so a stream raises on-live once, and no on-upload when it ends.
    live: look.ids.filter(
      (id) =>
        details.get(id)?.snippet?.liveBroadcastContent === "live" ||
        (wasLive.has(id) && !details.has(id))
    ),
    pending: pendingAfter(input),
    seen: [
      ...new Set([...look.ids, ...was.seen.filter((id) => !current.has(id))]),
    ].slice(0, MOST_SEEN),
    upcoming: [...new Set(input.upcoming)],
  };
  return Object.keys(input.waits).length === 0
    ? seen
    : { ...seen, waits: input.waits };
};
