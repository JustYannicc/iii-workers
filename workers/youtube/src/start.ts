// Each channel's starting point: its first read, however late it comes, raises nothing of what
// it put out before the time it starts from, but does raise what came after, as on a channel read
// all along. A channel a look tried and could not read keeps the time it starts from until it is
// read, so a channel that never reads holds back no other.
import type { Seen } from "./found.ts";
import type { PlaylistItemAnswer, VideoAnswer } from "./shapes.ts";

// The channels remembered as waiting for their first read: more than are walked at once.
const MOST_PENDING = 1000;

/** Whether a video was put out at or before `since`, by its own time or else its entry's. */
export const putOutBy = (entry: PlaylistItemAnswer, since: number) => {
  const at = Date.parse(
    entry.contentDetails?.videoPublishedAt ?? entry.snippet.publishedAt ?? ""
  );
  return Number.isNaN(at) || Number.isNaN(since) || at <= since;
};

/**
 * A starting point raises nothing of what it put out before, but what in it waits to go live is
 * looked at again, a stream in it that started since goes live, and one that started and ended
 * since is an upload, as on a channel read all along. One it cannot tell (no details, or live
 * with no start time) is counted in `unknown`, said on the wide event as not_raised.
 */
export const fromStart = (
  starting: ReadonlyMap<string, number>,
  details: ReadonlyMap<string, VideoAnswer>
) => {
  const lives: string[] = [];
  const upcoming: string[] = [];
  const uploads: string[] = [];
  const found = { lives, upcoming, unknown: 0, uploads };
  for (const [id, since] of starting) {
    const video = details.get(id);
    const state = video?.snippet?.liveBroadcastContent;
    const started = Date.parse(
      video?.liveStreamingDetails?.actualStartTime ?? ""
    );
    const ended = Date.parse(video?.liveStreamingDetails?.actualEndTime ?? "");
    if (video === undefined || (state === "live" && Number.isNaN(started))) {
      found.unknown += 1;
    } else if (state === "upcoming") {
      found.upcoming.push(id);
    } else if (state === "live" && started > since) {
      found.lives.push(id);
    } else if (state !== "live" && ended > since && started > since) {
      found.uploads.push(id);
    }
  }
  return found;
};

/**
 * The channels still waiting for their first read, with the time each starts from: one skipped
 * for the first time starts from the last look (or this one, on a first look); one read is no
 * longer waiting, unless it answered "no uploads", which is no starting point. The most recent
 * are kept.
 */
export const pendingAfter = (input: {
  readonly checkedAt: string;
  readonly was: Seen;
  readonly read: ReadonlyMap<string, readonly unknown[]>;
  readonly channelOf: ReadonlyMap<string, string>;
  readonly skipped: readonly string[];
}) => {
  const { was } = input;
  const pending = new Map(Object.entries(was.pending ?? {}));
  for (const [playlist, items] of input.read) {
    if (items.length > 0 || was.channels?.[playlist] !== undefined) {
      pending.delete(input.channelOf.get(playlist) ?? playlist);
    }
  }
  for (const channel of input.skipped) {
    if (!pending.has(channel)) {
      pending.set(
        channel,
        was.checked_at === "" ? input.checkedAt : was.checked_at
      );
    }
  }
  return Object.fromEntries(
    [...pending]
      .toSorted(([, a], [, b]) => b.localeCompare(a))
      .slice(0, MOST_PENDING)
  );
};
