/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a look found and what it records as the poll's cursor, decided without reading or raising
// anything, so the look in watch.ts only reads, raises and records. Only what was raised is
// recorded as seen; what does not yet qualify (a video waiting to go live) or failed to raise is
// kept on a list the next look asks about again; and each channel's first read is its starting
// point, however late it comes (a first look that could not read it, a channel that only now
// ranks among those walked, or one followed since): what it put out before the last look raises
// nothing, while what came after it is new as on any channel. A channel read before keeps its
// own recent videos with it, so one that comes back after its videos left the account's seen list
// raises none of them again; for it, what is new is what it did not show, whatever its date (a
// video YouTube lists late, or one made public long after it was uploaded).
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

const Kind = Schema.Literals(["upload", "live"]);
const Retry = Schema.Struct({
  id: Schema.String,
  kind: Kind,
  // Raises of it that may have landed, kept here so every copy and restart goes on from them.
  // An entry without them has had none: 0.
  tries: Schema.optionalKey(Schema.Int),
});
export type Retry = typeof Retry.Type;

/**
 * The due list: what failed to raise, or was claimed to be raised, with its tries. A record of its
 * own (`due/<account>`) beside the cursor, so a look's claims each rewrite only this small list.
 */
export const Due = Schema.Struct({
  retry: Schema.Array(Retry),
  // Raised by one at every write, the one that empties the list included, so the list never holds
  // the same value twice: a copy that read it, stalled, and claims after another copy gave an event
  // up and emptied it again loses its compare-and-set. A list written before has none: 0.
  seq: Schema.optionalKey(Schema.Int),
  // The version of the cursor the list was last written beside.
  cursor: Schema.optionalKey(Schema.Int),
});
export type Due = typeof Due.Type;

export const Seen = Schema.Struct({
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
  // Raised at every write, past the one the due list names: a due list names the cursor it was
  // written beside, and a look whose cursor is older claims nothing (cursor.ts). A cursor that has
  // one always has a due list beside it. One written before the due list had its own record has
  // none.
  version: Schema.optionalKey(Schema.Int),
});
export type Seen = typeof Seen.Type;

export const NOTHING_DUE: Due = { retry: [], seq: 0 };

export const NOTHING_SEEN: Seen = {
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
  /** Whose details the look reads: the fresh, the starting, the waiting, those to try again. */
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
  /** The due list. */
  due: readonly Retry[],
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
  const retried = due.map(({ id }) => id);
  return {
    asked: [
      ...new Set([...fresh, ...start.keys(), ...was.upcoming, ...retried]),
    ],
    beyond,
    entries,
    fresh,
    ids,
    starting: start,
  };
};

/**
 * What a look found, by what YouTube says of each video: newly live (on-live once), waiting to go
 * live (looked at again next time), or a new upload (on-upload) that was never seen live. A video
 * that was waiting and is now neither live nor waiting (a premiere that ended, a stream that
 * started and ended between two looks) is an upload too. One that was waiting and has no details
 * this time keeps waiting while its channel still shows it, or may (a channel was skipped, for a
 * few looks at most). What failed to raise before is due: raised again, first, as what it was.
 */
export const sortOut = (
  look: Look,
  was: Seen,
  /** The due list. */
  retry: readonly Retry[],
  details: ReadonlyMap<string, VideoAnswer>,
  /** Whether a waiting video may wait another look for a channel that could not be read. */
  mayWait: (id: string) => boolean
) => {
  const wasLive = new Set(was.live);
  const waiting = new Set(was.upcoming);
  const current = new Set(look.ids);
  const retrying = new Set(retry.map(({ id }) => id));
  const uploads: string[] = [];
  const lives: string[] = [];
  const upcoming: string[] = [];
  for (const id of new Set([...look.fresh, ...was.upcoming])) {
    const state = details.get(id)?.snippet?.liveBroadcastContent;
    if (retrying.has(id)) {
      // Raised again below, as what it was.
    } else if (state === "live" && !wasLive.has(id)) {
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
    // What failed to raise before: raised again first, as what it was.
    due: retry,
    lives: [...lives, ...start.lives],
    upcoming: [...upcoming, ...start.upcoming],
    unknown: start.unknown,
    uploads: [...uploads, ...start.uploads],
  };
};

/** The cursor a look records: what it saw, raised or keeps for the next look. */
export const nextSeen = (input: {
  readonly checkedAt: string;
  readonly look: Look;
  readonly was: Seen;
  readonly details: ReadonlyMap<string, VideoAnswer>;
  readonly upcoming: readonly string[];
  readonly read: ReadonlyMap<string, readonly PlaylistItemAnswer[]>;
  readonly channelOf: ReadonlyMap<string, string>;
  /** The ids of the channels the look could not read. */
  readonly skipped: readonly string[];
  /** What failed to raise, or had nothing to raise it with while a channel was skipped. */
  readonly again: readonly Retry[];
  /** What the look did not raise because the due list was full: recorded nowhere as seen. */
  readonly withheld: ReadonlySet<string>;
  /** What left the due list (landed, given up, nothing to raise it with): recorded as seen. */
  readonly left: readonly string[];
}): Seen => {
  const { details, look, was } = input;
  const current = new Set(look.ids);
  const known = new Set(was.seen);
  // Held back and new: not seen, so the next look finds it again. So is whatever its channel lists
  // above it (a video waiting to go live, one with nothing to raise it with): if the channel pushes
  // what was held back out of the read, the whole read is new, which the look says as
  // beyond_newest. Seen before: it stays seen.
  const above = new Set<string>();
  for (const items of input.read.values()) {
    const ids = items.flatMap((entry) => videoIdOf(entry) ?? []);
    const lowest = ids.findLastIndex(
      (id) => input.withheld.has(id) && !known.has(id)
    );
    for (const id of ids.slice(0, Math.max(lowest, 0))) {
      above.add(id);
    }
  }
  const recordable = (id: string) =>
    known.has(id) || !(input.withheld.has(id) || above.has(id));
  // Held back while it waited to go live: it waits on.
  const waitingBefore = new Set(was.upcoming);
  const lookAgain = [...input.withheld].filter((id) => waitingBefore.has(id));
  const wasLive = new Set(was.live);
  const againLive = new Set(
    input.again.filter(({ kind }) => kind === "live").map(({ id }) => id)
  );
  const channels = new Map(Object.entries(was.channels ?? {}));
  for (const [playlist, items] of input.read) {
    // "No uploads" on a channel never read is no starting point: it stays unknown.
    if (items.length === 0 && !channels.has(playlist)) {
      continue;
    }
    const shows = items
      .flatMap((entry) => videoIdOf(entry) ?? [])
      .filter(recordable);
    const shown = new Set(shows);
    const before = (channels.get(playlist)?.seen ?? []).filter(
      (id) => !shown.has(id)
    );
    channels.set(playlist, {
      at: input.checkedAt,
      seen: [...shows, ...before].slice(0, CHANNEL_SEEN),
    });
  }
  return {
    // The most recently read first, so trimming drops those read longest ago.
    channels: Object.fromEntries(
      [...channels]
        .toSorted(([, a], [, b]) => b.at.localeCompare(a.at))
        .slice(0, MOST_CHANNELS)
    ),
    checked_at: input.checkedAt,
    // Still live: so a stream raises on-live once, and no on-upload when it ends. One whose
    // on-live is still to raise is not, so the next look raises it.
    live: look.ids.filter(
      (id) =>
        !againLive.has(id) &&
        !input.withheld.has(id) &&
        (details.get(id)?.snippet?.liveBroadcastContent === "live" ||
          (wasLive.has(id) && !details.has(id)))
    ),
    pending: pendingAfter(input),
    // What the channels show now comes first, so trimming drops only what left their newest.
    seen: [
      ...new Set([
        ...look.ids.filter(recordable),
        ...input.left,
        ...was.seen.filter((id) => !current.has(id)),
      ]),
    ].slice(0, MOST_SEEN),
    upcoming: [...new Set([...input.upcoming, ...lookAgain])],
  };
};

/**
 * The cursor a held look records: as it was, with what left the due list (landed, given up,
 * nothing to raise it with) recorded as seen, so no later look finds it new.
 */
export const heldCursor = (was: Seen, left: readonly string[]): Seen => ({
  ...was,
  seen: [...new Set([...left, ...was.seen])].slice(0, MOST_SEEN),
});

/** A due list with one more try claimed for `entry`: its own entry raised by one, or added. */
export const claimedOn = (
  retry: readonly Retry[],
  entry: Retry
): readonly Retry[] => {
  const tries = (entry.tries ?? 0) + 1;
  const there = retry.some(
    ({ id, kind }) => id === entry.id && kind === entry.kind
  );
  return there
    ? retry.map((due) =>
        due.id === entry.id && due.kind === entry.kind ? { ...due, tries } : due
      )
    : [...retry, { id: entry.id, kind: entry.kind, tries }];
};
