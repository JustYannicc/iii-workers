/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a look found, from the walk it read and the cursor it was asked from, with no request of
// its own: the broadcasts live now that were not live at the last look, the past broadcasts that
// ended since, and the cursor the look will have seen once they all went out. Every event_id is
// built from the account and Twitch's own id of the broadcast, so the same walk and the same
// cursor find the same changes under the same ids.
import { Schema } from "effect";

import type { Happened } from "./contracts-events.ts";
import { cameOut, cameOutSince, countsFrom, RECORDING_MS } from "./releases.ts";
import type { Walk } from "./releases.ts";
import { streamItem, videoItem } from "./shapes.ts";
import type { Stream, Video } from "./shapes.ts";
import { MOST_LIVE_LISTED } from "./twitch.ts";

const ARCHIVE = new Set(["archive"]);

/**
 * The cursor: what the last look saw. Whose it is (the label in connect, and the Twitch user it
 * signed in as), the broadcasts live then, by stream id, and the past broadcasts seen ended, by
 * video id with when each ended. `from` is where the next look's window starts: a past broadcast
 * that ended before it (with the walk's slack) is behind the cursor, which drops it.
 */
export const Seen = Schema.Struct({
  account: Schema.String,
  user: Schema.String,
  from: Schema.Finite,
  live: Schema.Array(Schema.String),
  past_broadcasts: Schema.Record(Schema.String, Schema.Finite),
});
export type Seen = typeof Seen.Type;
export const SeenJson = Schema.fromJsonString(Seen);

/** The id an event keeps however often it is raised: one per account, kind and broadcast. */
export const eventId = (
  account: string,
  kind: "live" | "past-broadcast",
  id: string
) => `twitch:${account}:${kind}:${id}`;

/** A change found, with when it happened, to put the look's changes in order. */
interface Found {
  readonly at: number;
  readonly happened: Happened;
}

const wentLive =
  (account: string) =>
  (stream: Stream): Found => ({
    at: Date.parse(stream.started_at) || 0,
    happened: {
      account,
      event_id: eventId(account, "live", stream.id),
      item: streamItem(stream),
    },
  });

// Dated by when it ended, as releases date a past broadcast.
const ended =
  (account: string) =>
  (video: Video): Found => ({
    at: cameOut(video),
    happened: {
      account,
      event_id: eventId(account, "past-broadcast", video.id),
      item: videoItem({
        ...video,
        published_at: new Date(cameOut(video)).toISOString(),
      }),
    },
  });

/** The codes of this worker's own a look says, as `<code>:<count>`, only those that happened. */
const counted = (counts: Readonly<Record<string, number>>) =>
  Object.entries(counts).flatMap(([code, count]) =>
    count > 0 ? [`${code}:${count}`] : []
  );

/** What a walk tells a look beyond its changes, as codes. */
const saidOf = (read: Walk, waiting: number, pastRead: boolean) => {
  const followed = read.followed ?? 0;
  return counted({
    channels_not_read:
      read.next === null ? 0 : Math.max(1, followed - read.channels),
    channels_skipped: read.skipped,
    live_not_listed: Math.max(0, followed - MOST_LIVE_LISTED),
    past_broadcasts_not_read: pastRead ? 0 : read.channels,
    still_recording: waiting,
  });
};

/**
 * What changed between `was` (undefined for a starting point) and the walk `read`, read for
 * `from` on, oldest first; the cursor after it; and the codes the look says. A past broadcast
 * counts once it had ended ten minutes before the walk was read and its stream was no longer live
 * (releases.ts), so one still recording waits for a later look.
 */
export const sortOut = (options: {
  readonly read: Walk;
  readonly was: Seen | undefined;
  readonly from: number;
  readonly keptMs: number;
  readonly who: { readonly account: string; readonly userId: string };
  /** Whether the walk reads past broadcasts (release_video_types has archive). */
  readonly pastRead: boolean;
}) => {
  const { from, keptMs, read, was, who } = options;
  const finished = cameOutSince(read, from, ARCHIVE, keptMs);
  const finishedIds = new Set(finished.map(({ id }) => id));
  const liveIds = new Set(read.live);
  const waiting = read.videos.filter(
    (video) =>
      video.type === "archive" &&
      !finishedIds.has(video.id) &&
      (liveIds.has(video.stream_id ?? "") ||
        read.at - cameOut(video) < RECORDING_MS)
  ).length;
  const wasLive = new Set(was?.live);
  const seenEnded = was?.past_broadcasts ?? {};
  const found = [
    ...read.streams.flatMap((stream) =>
      wasLive.has(stream.id) ? [] : [wentLive(who.account)(stream)]
    ),
    ...finished.flatMap((video) =>
      Object.hasOwn(seenEnded, video.id) ? [] : [ended(who.account)(video)]
    ),
  ].toSorted(
    (a, b) =>
      a.at - b.at || a.happened.event_id.localeCompare(b.happened.event_id)
  );
  // The next window starts where this one read; what ended before it is dropped from the cursor.
  // What was seen and this walk does not show (a channel Twitch refused this time) is kept while
  // it is in the window, so it is not raised again when it shows.
  const nextFrom = Math.max(from, read.at);
  const pastBroadcasts = Object.fromEntries([
    ...Object.entries(seenEnded).filter(
      ([, endedAt]) => endedAt + RECORDING_MS + keptMs >= nextFrom
    ),
    ...finished.flatMap((video) =>
      countsFrom(video, nextFrom, keptMs)
        ? [[video.id, cameOut(video)] as const]
        : []
    ),
  ]);
  const next: Seen = {
    account: who.account,
    from: nextFrom,
    live: read.live,
    past_broadcasts: pastBroadcasts,
    user: who.userId,
  };
  return {
    changes: was === undefined ? [] : found.map(({ happened }) => happened),
    next,
    said: saidOf(read, waiting, options.pastRead),
  };
};
