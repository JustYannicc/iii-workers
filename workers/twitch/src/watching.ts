// Twitch behind the watching layer: the ten operations watching:: calls by id. Followed channels
// and what came out are real; Twitch keeps no lists, so there are none; where the position in a
// VOD and the VODs watched need the web session, NotOffered names it; what Twitch itself does not
// have is NotPossible. Connect's failures become ServiceFailed through the layer's own mapping.
import { Effect, Schema } from "effect";
import type { Types } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { providerFailures, ServiceFailed, versionLive } from "watching/backend";
import type { Item, Subscription } from "watching/backend";

import { watching } from "./contracts.ts";
import { cameOut, cameOutSince, walk } from "./releases.ts";
import { notOffered, notPossible, WEB_SESSION } from "./routes.ts";
import { settings } from "./settings.ts";
import { channelUrl, streamItem, videoItem } from "./shapes.ts";
import {
  followedChannels,
  FOLLOWS_SCOPE,
  liveStreams,
  MOST_LIVE_LISTED,
  paidFor,
  requireScope,
  SUBSCRIPTIONS_SCOPE,
  whoIs,
} from "./twitch.ts";

const asLayer = providerFailures("twitch");

const NO_LISTS = {
  capability: "lists of the person's own",
  reason:
    "Twitch keeps no watch-later list, watchlist or playlist for a viewer; a collection belongs to the channel that made it, and followed channels are subscriptions::list.",
};

const PROGRESS = {
  capability: "where the person stopped in a VOD",
  reason:
    "Twitch's site resumes a VOD where a signed-in person stopped, but its API cannot read or set that position.",
  route: WEB_SESSION,
};

const HISTORY = {
  capability: "the VODs the person watched",
  reason:
    "Twitch's site keeps the VODs a signed-in person watched, to resume them, but its API does not give them out; live streams watched are kept nowhere a person can see.",
  route: WEB_SESSION,
};

const WATCHED = {
  capability: "marking a video watched",
  reason:
    "Twitch's own app has no watched mark: a VOD has only the position it resumes from, which progress::set reaches through the web session.",
};

// Twitch keeps no list of a viewer's own: none to show, and none to read or change. The account is
// still the one connect would read through, so the answer says whose it is.
export const listsLive = implement(watching.lists, ({ account }) =>
  asLayer(
    Effect.map(whoIs(account), (who) => ({
      account: who.account,
      lists: [],
      next_cursor: null,
    }))
  )
);
export const listItemsLive = implement(watching.listItems, () =>
  notPossible(NO_LISTS)
);
export const addToListLive = implement(watching.addToList, () =>
  notPossible(NO_LISTS)
);
export const removeFromListLive = implement(watching.removeFromList, () =>
  notPossible(NO_LISTS)
);
export const progressLive = implement(watching.progress, () =>
  notOffered(PROGRESS)
);
export const setProgressLive = implement(watching.setProgress, () =>
  notOffered(PROGRESS)
);
export const setWatchedLive = implement(watching.setWatched, () =>
  notPossible(WATCHED)
);
export const historyLive = implement(watching.history, () =>
  notOffered(HISTORY)
);

/** Followed channels, which of them are live, and, when allowed, which the person pays for. */
export const subscriptionsLive = implement(
  watching.subscriptions,
  ({ account, cursor, limit }) =>
    asLayer(
      Effect.gen(function* subscriptions() {
        const log = yield* EvlogLogger;
        const { check_paid_subscriptions, concurrent_requests } =
          yield* settings.get;
        const who = yield* whoIs(account);
        yield* requireScope(who, FOLLOWS_SCOPE);
        const [{ channels, next, total }, streams] = yield* Effect.all(
          [
            followedChannels(who.account, who.userId, limit ?? 50, cursor),
            liveStreams(who.account, who.userId),
          ],
          { concurrency: Math.min(2, concurrent_requests) }
        );
        const live = new Set(streams.map(({ channel }) => channel.id));
        // Past 2,000 followed, Twitch says who is live only among the first 2,000, and a page
        // does not say where in the list it is: not live is unknown for every channel.
        const notLiveKnown = (total ?? 0) <= MOST_LIVE_LISTED;
        const checkPaid =
          check_paid_subscriptions && who.scopes.includes(SUBSCRIPTIONS_SCOPE);
        const paid = checkPaid
          ? yield* Effect.forEach(
              channels,
              (channel) =>
                paidFor(who.account, who.userId, channel.broadcaster_id).pipe(
                  // One channel Twitch will not answer for leaves its paid out, not the list.
                  Effect.catchTags({
                    AnswerTooLarge: () => Effect.succeed(undefined),
                    ServiceRefused: () => Effect.succeed(undefined),
                    ServiceUnavailable: () => Effect.succeed(undefined),
                    UnexpectedAnswer: () => Effect.succeed(undefined),
                  })
                ),
              {
                concurrency: concurrent_requests,
              }
            )
          : [];
        const result = channels.map((channel, index): Subscription => {
          const sub = paid[index];
          const subscription: Types.Mutable<Subscription> = {
            id: channel.broadcaster_id,
            kind: "channel",
            name: channel.broadcaster_name,
            service: "twitch",
            since: channel.followed_at,
            url: channelUrl(channel.broadcaster_login),
          };
          if (live.has(channel.broadcaster_id) || notLiveKnown) {
            subscription.live = live.has(channel.broadcaster_id);
          }
          if (sub !== undefined && sub.subscribed !== "unknown") {
            subscription.paid = sub.subscribed;
          }
          if (sub?.subscribed === true) {
            subscription.tier = sub.tier;
          }
          return subscription;
        });
        log.set({
          twitch: {
            followed: result.length,
            live: result.filter((each) => each.live === true).length,
            paid: result.filter((each) => each.paid === true).length,
            paid_checked: checkPaid,
            paid_skipped: paid.filter((each) => each === undefined).length,
          },
        });
        return {
          account: who.account,
          next_cursor: next,
          subscriptions: result.map((each) => ({
            ...each,
            account: who.account,
          })),
        };
      })
    )
);

/** Where in the newest-first order an item stands: when it came out, then its id. */
const Key = Schema.Struct({ at: Schema.Finite, id: Schema.String });

/**
 * Where a releases call goes on: whose it is, the channels its walk starts at, and the last item
 * given, so a page goes on after that item even when the walk is read again in between.
 */
const Resume = Schema.Struct({
  /** The connected account it was given for: a cursor goes on only for the same one. */
  account: Schema.String,
  /** Twitch's cursor where the walk's channels start; null for the first. */
  page: Schema.NullOr(Schema.String),
  /** The last item given; null when none of these channels' items were. */
  after: Schema.NullOr(Key),
  /** The moment asked for: a cursor goes on only for the same one. */
  since: Schema.String,
});
const ResumeJson = Schema.fromJsonString(Resume);

const cursorOf = (resume: typeof Resume.Type) =>
  Buffer.from(Schema.encodeSync(ResumeJson)(resume), "utf-8").toString(
    "base64url"
  );

const badCursor = (reason: string) =>
  new ServiceFailed({ code: "bad_cursor", reason, service: "twitch" });

/** A cursor this worker gave, or a refusal: an unreadable one never starts over in silence. */
const resumeOf = (cursor: string | undefined, since: string, account: string) =>
  Effect.gen(function* reading() {
    if (cursor === undefined) {
      return { account, after: null, page: null, since };
    }
    const resume = Schema.decodeUnknownOption(ResumeJson)(
      Buffer.from(cursor, "base64url").toString("utf-8")
    );
    if (resume._tag === "None") {
      return yield* badCursor(
        "this is not a cursor twitch::watching::releases::list gave; start again without one."
      );
    }
    if (resume.value.since !== since) {
      return yield* badCursor(
        `this cursor goes on from what came out since ${resume.value.since}; ask with that since, or start again without a cursor.`
      );
    }
    if (resume.value.account !== account) {
      return yield* badCursor(
        `this cursor goes on for the account ${resume.value.account}; ask for it, or start again without a cursor.`
      );
    }
    return resume.value;
  });

/** When an item came out, in milliseconds; 0 when it does not say. */
const timeOf = (item: Item) => Date.parse(item.published_at ?? "") || 0;

/** The newest-first order: when it came out, newest first, then by id. */
const order = (a: Item, b: Item) =>
  timeOf(b) - timeOf(a) || a.id.localeCompare(b.id);

/** Whether an item comes after `key` in that order. */
const comesAfter = (item: Item, key: typeof Key.Type) =>
  timeOf(item) < key.at ||
  (timeOf(item) === key.at && item.id.localeCompare(key.id) > 0);

/**
 * Where the page after this one starts: after its last item while the walk has more, else with
 * the channels after the walk's, else nowhere.
 */
const goOn = (
  resume: typeof Resume.Type,
  last: Item | undefined,
  more: boolean,
  next: string | null
) => {
  if (more && last !== undefined) {
    return cursorOf({ ...resume, after: { at: timeOf(last), id: last.id } });
  }
  return next === null
    ? null
    : cursorOf({ ...resume, after: null, page: next });
};

/**
 * What came out since a moment, newest first within each release_most_channels followed channels,
 * `limit` at a time: followed channels live now, and the videos of those channels that came out
 * since then (see src/releases.ts for which). A page is a stretch of one walk, kept for the
 * account, so the pages of one call do not ask Twitch again; past the walk's channels the cursor
 * goes on with the next of them, so a caller learns that more remain (the layer's cut_short).
 */
export const releasesLive = implement(
  watching.releases,
  ({ account, cursor, limit, since }) =>
    asLayer(
      Effect.gen(function* releases() {
        const log = yield* EvlogLogger;
        const most = limit ?? 50;
        const { release_cache_seconds, release_video_types } =
          yield* settings.get;
        const who = yield* whoIs(account);
        const resume = yield* resumeOf(cursor, since, who.account);
        yield* requireScope(who, FOLLOWS_SCOPE);
        const from = Date.parse(since);
        const { fresh, walk: read } = yield* walk(who, resume.page, from);
        const capped =
          read.cutoffs?.filter((until) => until >= from).length ?? 0;
        const videos = cameOutSince(
          read,
          from,
          new Set<string>(release_video_types),
          release_cache_seconds * 1000
        );
        const all: Item[] = [
          ...read.streams.map(streamItem),
          // Dated by when it came out, which for a past broadcast is when it ended.
          ...videos.map((video) =>
            videoItem({
              ...video,
              published_at: new Date(cameOut(video)).toISOString(),
            })
          ),
        ]
          .map((item) => ({ ...item, account: who.account }))
          .toSorted(order);
        const { after } = resume;
        const rest =
          after === null ? all : all.filter((item) => comesAfter(item, after));
        const items = rest.slice(0, most);
        log.set({
          twitch: {
            capped,
            channels: read.channels,
            live: read.streams.length,
            more_channels: read.next !== null,
            requests: fresh ? read.requests : 0,
            skipped: read.skipped,
            videos: videos.length,
            walk: fresh ? "read" : "kept",
          },
        });
        return {
          account: who.account,
          ...(capped > 0 && {
            incomplete: {
              code: "too_many",
              reason: `Older videos may be missing from ${capped} ${capped === 1 ? "channel" : "channels"} where Twitch offered another page of videos that may still count as releases.`,
            },
          }),
          items,
          next_cursor: goOn(
            resume,
            items.at(-1),
            rest.length > items.length,
            read.next
          ),
          // Channels Twitch refused, left out: the layer tells the caller how many, once, on the
          // page that starts these channels.
          skipped: resume.after === null ? read.skipped : 0,
        };
      })
    )
);

export const watchingLive = [
  // Which version of the layer's contract this worker speaks; the layer asks before each call.
  versionLive("twitch"),
  listsLive,
  listItemsLive,
  addToListLive,
  removeFromListLive,
  subscriptionsLive,
  releasesLive,
  progressLive,
  setProgressLive,
  setWatchedLive,
  historyLive,
] as const;
