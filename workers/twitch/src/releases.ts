/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The walk behind what came out: followed channels live now, and the newest videos of
// release_most_channels followed channels at a time, most recently followed first, one request per
// channel (per kind when only some are wanted); the cursor goes on with the next of them. It is the
// costly read here, so a walk is kept in state per account for release_cache_seconds: the pages of
// one releases call and the next call soon after it read the same walk instead of asking Twitch
// again. A walk in which Twitch neither gives a channel's videos nor says that the channel is gone or
// hidden fails and is not kept.
import { Clock, Effect, Option, Schema } from "effect";
import { call, sayingChanges } from "iii-effect";
import { Owner } from "iii-effect-adapters/owner";
import { stateGet, stateSet, stateTake } from "iii-effect/state";

import { settings } from "./settings.ts";
import { Stream, Video } from "./shapes.ts";
import type { VideoType } from "./shapes.ts";
import { channelVideos, followedChannels, liveStreams } from "./twitch.ts";

/** Every kind of video Twitch lists by channel. */
const ALL_TYPES = 3;

/** A past broadcast whose end is closer to the walk's reading than this may still be recording. */
export const RECORDING_MS = 10 * 60 * 1000;

/**
 * How late Twitch may list a video after it came out: one listed late is still counted from when
 * it came out, so a walk looks this far back before `from`.
 */
const LISTED_LATE_MS = 10 * 60 * 1000;

/** When a video came out: a past broadcast when it ended, the rest when published. */
export const cameOut = (video: Video) =>
  Date.parse(video.published_at) +
  (video.type === "archive" ? video.duration_seconds * 1000 : 0);

/** How long after it came out a video of a kind may still count. */
const slackOf = (type: string | undefined, keptMs: number) =>
  type === "archive" ? RECORDING_MS + keptMs : LISTED_LATE_MS;

/**
 * Whether a video may count from `from` on: what came out since then, with its slack. A past
 * broadcast that may still have been recording when a kept walk was read is held back for a
 * newer walk to show it ended, up to release_cache_seconds (`keptMs`) on, so its slack covers
 * that too: a caller asking since its last call does not lose it.
 */
export const countsFrom = (video: Video, from: number, keptMs: number) =>
  cameOut(video) + slackOf(video.type, keptMs) >= from;

/**
 * Until when a video older than all on a page may count. It was published before the oldest one
 * there, and a past broadcast had ended by then too. On a page of every kind only the others
 * matter, since past broadcasts are asked for on their own.
 */
const olderCountUntil = (
  videos: readonly Video[],
  type: VideoType | undefined,
  keptMs: number
) =>
  Math.min(...videos.map((video) => Date.parse(video.published_at))) +
  slackOf(type, keptMs);

/** Whether Twitch says that a channel is not there (404), or not to be shown (403). */
const isGoneOrHidden = (failure: {
  readonly _tag: string;
  readonly status?: number;
}) =>
  failure._tag === "ServiceRefused" &&
  (failure.status === 403 || failure.status === 404);

/** What one walk read, kept in state for release_cache_seconds. */
export const Walk = Schema.Struct({
  /** The connected account it was read for: it goes when the person removes that one. */
  owner: Schema.optionalKey(Owner),
  /** When it started reading, in milliseconds. */
  at: Schema.Finite,
  /** The settings it was read under; a walk read under others is read again. */
  under: Schema.String,
  /** The Twitch user it was read for: an account signed in again as someone else reads anew. */
  user: Schema.String,
  /** The videos kept are those that may count from this moment on (milliseconds). */
  from: Schema.Finite,
  /** Where its channels start in the followed list, as Twitch's cursor; null for the first. */
  page: Schema.NullOr(Schema.String),
  /** Where the channels after them start; null when none follow. */
  next: Schema.NullOr(Schema.String),
  /** Followed channels live now, given with the first channels only. */
  streams: Schema.Array(Stream),
  /** The ids of the broadcasts live when it was read, whichever channels it holds. */
  live: Schema.Array(Schema.String),
  /** Every video read that may count from `from` on, once each, whatever its kind. */
  videos: Schema.Array(Video),
  channels: Schema.Int,
  /** One cutoff per channel with another video page, for calls reusing the walk with a later since. */
  cutoffs: Schema.optionalKey(Schema.Array(Schema.Finite)),
  /** How many channels the person follows, when Twitch said; absent from walks kept before. */
  followed: Schema.optionalKey(Schema.Int),
  requests: Schema.Int,
  /** Channels Twitch refused (4xx other than its limit), left out: none of their videos show. */
  skipped: Schema.Int,
});
export type Walk = typeof Walk.Type;

export const RELEASES_SCOPE = "twitch.releases";

// State not answering only costs the cache: the walk is read again. Each failure is said once
// per account when it starts or changes, and once when state answers again.

const keptFor = (account: string) =>
  call(stateGet, { key: account, scope: RELEASES_SCOPE }).pipe(
    sayingChanges(`reading the kept releases walk of ${account} from state`),
    Effect.map((stored) =>
      Option.getOrUndefined(Schema.decodeUnknownOption(Walk)(stored))
    ),
    Effect.orElseSucceed((): Walk | undefined => undefined)
  );
const keep = (account: string, kept: Walk) =>
  call(stateSet, { key: account, scope: RELEASES_SCOPE, value: kept }).pipe(
    sayingChanges(`keeping the releases walk of ${account} in state`),
    Effect.ignore
  );
// A walk no longer kept (release_cache_seconds set to 0) is deleted rather than left in state.
const forget = (account: string) =>
  call(stateTake, { key: account, scope: RELEASES_SCOPE }).pipe(
    sayingChanges(`deleting the kept releases walk of ${account} from state`),
    Effect.ignore
  );

interface Who {
  readonly account: string;
  readonly owner?: Owner | undefined;
  readonly userId: string;
}

const read = (who: Who, page: string | null, from: number, under: string) =>
  Effect.gen(function* reading() {
    const {
      concurrent_requests,
      release_cache_seconds,
      release_most_channels,
      release_video_types,
      release_videos_per_channel,
    } = yield* settings.get;
    // Dated by when it starts reading: a video put out while it reads is new to the next walk.
    const at = yield* Clock.currentTimeMillis;
    // Every walk reads who is live, so a broadcast still recording is never taken for a release;
    // only the first channels' walk gives the streams themselves.
    const [streams, followed] = yield* Effect.all(
      [
        liveStreams(who.account, who.userId),
        followedChannels(
          who.account,
          who.userId,
          release_most_channels,
          page ?? undefined
        ),
      ],
      { concurrency: Math.min(2, concurrent_requests) }
    );
    const { channels, total } = followed;
    const types = new Set<string>(release_video_types);
    // Asking per kind keeps one kind's many videos from pushing another's out of the page. Past
    // broadcasts are always asked on their own: Twitch lists one from when it started, so the
    // uploads of a long broadcast would push it off a shared page before it ever came out. Alone,
    // one is pushed off only by later broadcasts, which start after it ended.
    const asks: readonly (VideoType | undefined)[] =
      types.size >= ALL_TYPES
        ? [undefined, "archive"]
        : [...new Set(release_video_types)];
    const requests = channels.flatMap((channel) =>
      asks.map((type) => ({ channel, type }))
    );
    const perChannel = yield* Effect.forEach(
      requests,
      ({ channel, type }) =>
        channelVideos(who.account, channel.broadcaster_id, {
          first: release_videos_per_channel,
          type,
        }).pipe(
          Effect.map(({ next, videos }) => ({
            channel: channel.broadcaster_id,
            next,
            type,
            videos,
          })),
          // A channel that is gone or hidden shows nobody its videos: it is left out and counted.
          // Any other failure (a limit, an outage, another refusal, an answer this worker cannot
          // read) fails the whole walk instead, which the caller sees: asking since its last call,
          // it would otherwise lose that channel's videos for good, where failing lets it ask again.
          Effect.catchIf(isGoneOrHidden, () => Effect.succeed(undefined))
        ),
      { concurrency: concurrent_requests }
    );
    const skipped = new Set(
      requests
        .filter((_, index) => perChannel[index] === undefined)
        .map(({ channel }) => channel.broadcaster_id)
    ).size;
    const keptMs = release_cache_seconds * 1000;
    // Twitch can give a cursor even on a short page. A channel counts once, for as long as
    // what follows any of its pages may still be a release.
    const cutoffs = new Map<string, number>();
    for (const result of perChannel) {
      // An empty page gives no cutoff, even if Twitch sent a cursor.
      if (
        result === undefined ||
        result.next === null ||
        result.videos.length === 0
      ) {
        continue;
      }
      const until = olderCountUntil(result.videos, result.type, keptMs);
      if (until >= from) {
        cutoffs.set(
          result.channel,
          Math.max(until, cutoffs.get(result.channel) ?? until)
        );
      }
    }
    const videos = [
      ...new Map(
        perChannel
          .flatMap((each) => each?.videos ?? [])
          .filter((video) => countsFrom(video, from, keptMs))
          .map((video) => [video.id, video])
      ).values(),
    ];
    const walked = {
      at,
      channels: channels.length,
      cutoffs: [...cutoffs.values()],
      from,
      live: streams.map(({ id }) => id),
      next: followed.next,
      page,
      requests: requests.length + 2,
      skipped,
      streams: page === null ? streams : [],
      under,
      user: who.userId,
      videos,
    } satisfies Walk;
    const owned =
      who.owner === undefined ? walked : { ...walked, owner: who.owner };
    return total === undefined ? owned : { ...owned, followed: total };
  });

/**
 * The account's walk of the channels from `page` on: the one kept, when it is younger than
 * release_cache_seconds, was read for the same Twitch user under the same settings, and holds
 * what came out from `from` on; else a new one, kept. `fresh` says whether this call read it.
 * `beforeReading` runs only when it is about to ask Twitch, and its failure stops the walk.
 */
export const walk = <E = never, R = never>(
  who: Who,
  page: string | null,
  from: number,
  beforeReading?: Effect.Effect<void, E, R>
) =>
  Effect.gen(function* walking() {
    const current = yield* settings.get;
    const under = JSON.stringify([
      current.release_cache_seconds,
      current.release_most_channels,
      [...current.release_video_types].toSorted(),
      current.release_videos_per_channel,
    ]);
    const now = yield* Clock.currentTimeMillis;
    const last = yield* keptFor(who.account);
    if (
      last !== undefined &&
      last.under === under &&
      last.user === who.userId &&
      last.page === page &&
      from >= last.from &&
      now - last.at < current.release_cache_seconds * 1000
    ) {
      return { fresh: false, walk: last };
    }
    if (beforeReading !== undefined) {
      yield* beforeReading;
    }
    const read_ = yield* read(who, page, from, under);
    if (current.release_cache_seconds > 0) {
      yield* keep(who.account, read_);
    } else if (last !== undefined) {
      yield* forget(who.account);
    }
    return { fresh: true, walk: read_ };
  });

/**
 * The videos of a walk that came out at or after `from` and are wanted: a past broadcast once it
 * had ended ten minutes before the walk was read (in case it still recorded, and so counted from
 * when it shows), never one live then, whose stream stands for it. A walk knows only what it read,
 * however long it is kept: a broadcast that may still have been recording waits for a newer walk. Any video that came out up to ten minutes before `from` still counts, in case Twitch
 * listed it late, and a past broadcast up to release_cache_seconds (`keptMs`) more.
 */
export const cameOutSince = (
  read_: Walk,
  from: number,
  types: ReadonlySet<string>,
  keptMs: number
) => {
  const live = new Set(read_.live);
  return read_.videos.filter(
    (video) =>
      types.has(video.type) &&
      countsFrom(video, from, keptMs) &&
      // One Twitch did not list as live (past the first 2,000 followed, or missed while paging)
      // still grew when the walk was read: its end was about then.
      (video.type !== "archive" ||
        (!live.has(video.stream_id ?? "") &&
          read_.at - cameOut(video) >= RECORDING_MS))
  );
};
