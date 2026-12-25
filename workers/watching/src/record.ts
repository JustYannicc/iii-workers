// Recording what a service reports about a play. One play can be reported by several routes
// (Plex's live session and later its history entry), so a report joins a play already kept:
//  1. the last one that already holds the report's key for the same item, unless it had finished and
//     the service now says it is not: that is a new play under the same key (isAgain);
//  2. else the nearest play of the same item and viewer that is either
//     - not forgotten, within the merge window, holding no other key of the same kind (two history
//       entries are two plays, even an hour apart) unless the report continues it (a play resumed
//       in a new session), and not finished before the report's play began (that is
//       a rewatch; a play began no later than its time less its position); or
//     - forgotten, and the report could still belong to it: from five minutes before it began to
//       as long after it was last seen as it had left to run, and five minutes more. It absorbs
//       the report and stays forgotten.
// The account a service names is kept but not matched on: one person's plays reported through two
// names of the same sign-in (a live follower and an import) are still one play.
// Otherwise it is a new play, and an archive's play of the same film or episode at that time is
// hidden behind it (archive-plays.ts). The look and the write are one transaction, so two reports of a new
// play arriving together make one row.
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { hideArchived } from "./archive-plays.ts";
import { HistoryUnavailable } from "./contracts.ts";
import type { Change, Source } from "./contracts.ts";
import type { Play } from "./shapes.ts";
import { bit, rows, unavailable, written } from "./store.ts";
import type { Row } from "./store.ts";

export interface Recording {
  readonly play: Play;
  readonly account: string | undefined;
  readonly source: typeof Source.Type;
  readonly finishedFraction: number;
  readonly mergeMinutes: number;
}

/** What recording did: the change to raise, and whether the play was new or forgotten. */
export interface Recorded {
  readonly change: Change;
  readonly created: boolean;
  readonly forgotten: boolean;
  readonly row: Row;
}

/** A forgotten play absorbs reports this much beyond its own start and possible end. */
const FORGOTTEN_MARGIN_MS = 5 * 60 * 1000;

const reached = (
  position: number | undefined,
  duration: number | undefined,
  fraction: number
) =>
  position !== undefined &&
  duration !== undefined &&
  duration > 0 &&
  position / duration >= fraction;

/** history:/x → history: the part of a key before its first colon. */
const kindOf = (key: string) => key.slice(0, key.indexOf(":") + 1);

/**
 * A service with one key for a thing, such as a book's last position, says of a play it had called
 * finished that it is not: the person began again, and the play that ended stays as it was. Not
 * so when it was the person who called it finished.
 */
const isAgain = (last: Row, { finished }: Play, atMs: number) =>
  finished === false &&
  last.finished === 1 &&
  atMs > last.at_ms &&
  !last.locked.split(",").includes("finished");

const findSame = (
  { finishedFraction, mergeMinutes, play }: Recording,
  atMs: number
) =>
  Effect.gen(function* findSamePlay() {
    const sql = yield* SqlClient.SqlClient;
    const { item } = play;
    // A play a person moved to another item still answers to the item its service named.
    // An archive's play is never moved on: a service's play of the same thing hides it instead.
    const same = sql`service = ${item.service} AND (item_id = ${item.id} OR reported_item_id = ${item.id})
      AND COALESCE(viewer, '') = ${play.viewer ?? ""}
      AND id NOT IN (SELECT play_id FROM watching_archive_plays)`;
    if (play.key !== undefined) {
      const keyed = yield* rows(
        sql`SELECT * FROM watching_plays WHERE ${same} AND instr(play_keys, ${`|${play.key}|`}) > 0 ORDER BY at_ms DESC LIMIT 1`
      );
      const [last] = keyed;
      if (last !== undefined && !isAgain(last, play, atMs)) {
        return last;
      }
    }
    const kind = play.key === undefined ? "" : kindOf(play.key);
    // A report continues a play when it began no later than that play was last seen and stands no
    // earlier in it: a film stopped and resumed in a new session is one play. It continues a
    // finished play only from past the finish line, as a film resumed in its credits does.
    const pastFinish = reached(
      play.position_seconds,
      item.duration_seconds,
      finishedFraction
    )
      ? 1
      : 0;
    const position = play.position_seconds;
    const continues =
      position === undefined
        ? sql`0 = 1`
        : sql`((finished = 0 OR ${pastFinish} = 1) AND ${atMs - position * 1000} <= at_ms + ${FORGOTTEN_MARGIN_MS}
              AND ${position} >= COALESCE(position_seconds, 0) - 60)`;
    const otherKind = sql`(${kind} = '' OR instr(play_keys, ${`|${kind}`}) = 0 OR ${continues})`;
    const windowMs = ((item.duration_seconds ?? 0) + mergeMinutes * 60) * 1000;
    // A report that says when it began never joins a play finished before then: that is a
    // rewatch. A play began no later than its time less its position, whatever a follower that
    // first saw it late says.
    const began =
      play.started_at === undefined
        ? -1
        : Math.min(Date.parse(play.started_at), atMs - (position ?? 0) * 1000);
    const near = yield* rows(
      sql`SELECT * FROM watching_plays
          WHERE ${same} AND forgotten = 0 AND ${otherKind}
            AND at_ms >= ${atMs - windowMs} AND started_ms <= ${atMs + windowMs}
            AND NOT (finished = 1 AND at_ms < ${began})
          ORDER BY ABS(at_ms - ${atMs}) LIMIT 1`
    );
    const forgotten = yield* rows(
      sql`SELECT * FROM watching_plays
          WHERE ${same} AND forgotten = 1 AND ${otherKind}
            AND started_ms - ${FORGOTTEN_MARGIN_MS} <= ${atMs}
            AND at_ms + ${FORGOTTEN_MARGIN_MS}
                + MAX(0, COALESCE(json_extract(item, '$.duration_seconds'), 0) - COALESCE(position_seconds, 0)) * 1000
                >= ${atMs}
          ORDER BY ABS(at_ms - ${atMs}) LIMIT 1`
    );
    // The nearer of the two wins: a forgotten play's own end is not credited to an older play.
    const [kept] = near;
    const [hidden] = forgotten;
    if (kept === undefined || hidden === undefined) {
      return kept ?? hidden;
    }
    return Math.abs(hidden.at_ms - atMs) < Math.abs(kept.at_ms - atMs)
      ? hidden
      : kept;
  });

/** The play's keys with the report's added, as |key|key|. */
const withKey = (keys: string, key: string | undefined) =>
  key === undefined || keys.includes(`|${key}|`) ? keys : `${keys}${key}|`;

/** When the play began and was last seen, moved only where a person did not correct them. */
const times = (
  same: Row,
  play: Play,
  atMs: number,
  free: (field: string) => boolean
) => {
  const later = atMs >= same.at_ms && free("at");
  const startedMs = Date.parse(play.started_at ?? "");
  const earlier = free("started_at") && startedMs < same.started_ms;
  return {
    at: later ? play.at : same.at,
    at_ms: later ? atMs : same.at_ms,
    earlier,
    started_at: earlier
      ? (play.started_at ?? same.started_at)
      : same.started_at,
    started_ms: earlier ? startedMs : same.started_ms,
  };
};

const changeOf = (newlyFinished: boolean, moved: boolean): Change => {
  if (newlyFinished) {
    return "finished";
  }
  return moved ? "progress" : "unchanged";
};

/** How it began and whether it was meant, moved only where a person did not say. */
const meaningOf = (
  same: Row,
  play: Play,
  newer: boolean,
  free: (field: string) => boolean
) => {
  const [last, before] = newer
    ? [play.intent, same.intent]
    : [same.intent, play.intent];
  return {
    // How it began does not change: the first to know it is right.
    began: free("began") ? (same.began ?? play.began ?? null) : same.began,
    intent: free("intent") ? (last ?? before ?? null) : same.intent,
  };
};

/** What a report changes in a play already kept; fields a person corrected stay as they are. */
const merged = (same: Row, play: Play, atMs: number, finishedNow: boolean) => {
  const locked = new Set(same.locked.split(","));
  const free = (field: string) => !locked.has(field);
  const newer = atMs >= same.at_ms;
  const moves = newer && free("position_seconds");
  const position = moves
    ? (play.position_seconds ?? same.position_seconds)
    : same.position_seconds;
  const finished = same.finished === 1 || (free("finished") && finishedNow);
  const { earlier, ...when } = times(same, play, atMs, free);
  // The newest description of the item a service gave, for a title that changed, keeping what an
  // earlier report knew and this one leaves out (a history entry carries no length).
  const item = JSON.stringify(
    newer && free("item") ? { ...same.item, ...play.item } : same.item
  );
  const meaning = meaningOf(same, play, newer, free);
  const fields = {
    ...when,
    ...meaning,
    device: play.device ?? same.device,
    finished: bit(finished),
    item,
    play_keys: withKey(same.play_keys, play.key),
    position_seconds: position,
  };
  const moved = position !== same.position_seconds || fields.at !== same.at;
  const change = changeOf(finished && same.finished !== 1, moved);
  const described =
    fields.device !== same.device || item !== JSON.stringify(same.item);
  const touched =
    change !== "unchanged" ||
    earlier ||
    described ||
    meaning.began !== same.began ||
    meaning.intent !== same.intent ||
    fields.play_keys !== same.play_keys;
  return { change, fields, touched };
};

const insertPlay = (
  { account, play, source }: Recording,
  atMs: number,
  finished: boolean
) =>
  Effect.gen(function* inserting() {
    const sql = yield* SqlClient.SqlClient;
    const id = randomUUID();
    const startedAt = play.started_at ?? play.at;
    yield* sql`INSERT INTO watching_plays ${sql.insert({
      account: account ?? null,
      at: play.at,
      at_ms: atMs,
      began: play.began ?? null,
      device: play.device ?? null,
      finished: bit(finished),
      forgotten: 0,
      id,
      intent: play.intent ?? null,
      item: JSON.stringify(play.item),
      item_id: play.item.id,
      locked: "",
      note: null,
      play_keys: play.key === undefined ? "|" : `|${play.key}|`,
      position_seconds: play.position_seconds ?? null,
      reported_item_id: play.item.id,
      service: play.item.service,
      source,
      started_at: startedAt,
      started_ms: Date.parse(startedAt),
      viewer: play.viewer ?? null,
    })}`.pipe(Effect.mapError(unavailable));
    return yield* written(id);
  });

const recordInside = (recording: Recording) =>
  Effect.gen(function* recordOne() {
    const sql = yield* SqlClient.SqlClient;
    const { finishedFraction, play } = recording;
    const atMs = Date.parse(play.at);
    const finishedNow =
      play.finished ??
      reached(
        play.position_seconds,
        play.item.duration_seconds,
        finishedFraction
      );
    const same = yield* findSame(recording, atMs);
    if (same === undefined) {
      const inserted = yield* insertPlay(recording, atMs, finishedNow);
      const carried = yield* hideArchived(inserted, recording, true);
      const row = carried ? yield* written(inserted.id) : inserted;
      if (row.forgotten === 1) {
        return {
          change: "unchanged",
          created: false,
          forgotten: true,
          row,
        } satisfies Recorded;
      }
      const change: Change = row.finished === 1 ? "finished" : "started";
      return {
        change,
        created: true,
        forgotten: false,
        row,
      } satisfies Recorded;
    }
    if (same.forgotten === 1) {
      // It stays forgotten, and takes the report's key and time, so the same play reported later
      // by another route (its history entry, after it ended) still finds it.
      yield* sql`UPDATE watching_plays SET ${sql.update({
        at: atMs > same.at_ms ? play.at : same.at,
        at_ms: Math.max(atMs, same.at_ms),
        // Known of it too, so that one begun again later is told from it. Only a report that says so
        // counts: past the finish line alone, the same viewing may still go on a little earlier.
        finished: bit(same.finished === 1 || play.finished === true),
        play_keys: withKey(same.play_keys, play.key),
      })} WHERE id = ${same.id}`.pipe(Effect.mapError(unavailable));
      return {
        change: "unchanged",
        created: false,
        forgotten: true,
        row: same,
      } satisfies Recorded;
    }
    const { change, fields, touched } = merged(same, play, atMs, finishedNow);
    if (touched) {
      yield* sql`UPDATE watching_plays SET ${sql.update(fields)} WHERE id = ${same.id}`.pipe(
        Effect.mapError(unavailable)
      );
    }
    const moved = yield* written(same.id);
    // A play that went on may only now be the archive's: its end is known.
    const carried =
      change === "unchanged"
        ? false
        : yield* hideArchived(moved, recording, false);
    const row = carried ? yield* written(same.id) : moved;
    return { change, created: false, forgotten: false, row } satisfies Recorded;
  });

/** One look-and-write at a time, so two reports of one new play make one row. */
export const recordPlay = (recording: Recording) =>
  Effect.gen(function* recordInTransaction() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql
      .withTransaction(recordInside(recording))
      .pipe(
        Effect.mapError((error) =>
          error instanceof HistoryUnavailable ? error : unavailable(error)
        )
      );
  });
