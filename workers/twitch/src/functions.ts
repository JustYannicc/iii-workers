// The handlers of what only Twitch has: who is live, videos, search, a paid sub, a schedule and the
// top categories. Each puts what it learned on its wide event.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  checkSubscription,
  followedStreams,
  getSchedule,
  listVideos,
  searchChannels,
  topCategories,
} from "./contracts.ts";
import { send } from "./helix.ts";
import { resumeLive } from "./live-cursor.ts";
import { service } from "./service.ts";
import { ChannelAnswer, Page, toSearched } from "./shapes.ts";
import {
  channelVideos,
  FOLLOWS_SCOPE,
  livePage,
  nextOf,
  paidFor,
  requireScope,
  SUBSCRIPTIONS_SCOPE,
  whoIs,
} from "./twitch.ts";

export const followedStreamsLive = implement(
  followedStreams,
  ({ account, cursor, limit }) =>
    Effect.gen(function* followed() {
      const log = yield* EvlogLogger;
      const who = yield* whoIs(account);
      yield* requireScope(who, FOLLOWS_SCOPE);
      const resume =
        cursor === undefined
          ? undefined
          : yield* resumeLive(who.account, cursor);
      const page = yield* livePage(
        who.account,
        who.userId,
        limit ?? 100,
        resume
      );
      log.set({ twitch: { live: page.streams.length } });
      return page;
    })
);

export const listVideosLive = implement(
  listVideos,
  ({ account, channel_id, cursor, limit, type }) =>
    Effect.gen(function* videos() {
      const log = yield* EvlogLogger;
      const page = yield* channelVideos(account, channel_id, {
        after: cursor,
        first: limit ?? 20,
        type,
      });
      log.set({ twitch: { videos: page.videos.length } });
      return { next_cursor: page.next, videos: page.videos };
    })
);

export const searchChannelsLive = implement(
  searchChannels,
  ({ account, cursor, limit, live_only, query }) =>
    Effect.gen(function* search() {
      const log = yield* EvlogLogger;
      const page = yield* send({
        account,
        method: "GET",
        path: "/helix/search/channels",
        query: { after: cursor, first: limit ?? 20, live_only, query },
      }).pipe(service.as(Page(ChannelAnswer)));
      log.set({ twitch: { found: page.data.length } });
      return {
        channels: page.data.map(toSearched),
        next_cursor: nextOf(page.pagination),
      };
    })
);

export const checkSubscriptionLive = implement(
  checkSubscription,
  ({ account, channel_id }) =>
    Effect.gen(function* check() {
      const log = yield* EvlogLogger;
      const who = yield* whoIs(account);
      const { userId } = who;
      yield* requireScope(who, SUBSCRIPTIONS_SCOPE);
      const paid = yield* paidFor(who.account, userId, channel_id);
      // Which channel the person pays for stays off the wide event.
      log.set({ twitch: { subscribed: paid.subscribed } });
      return paid;
    })
);

const SegmentAnswer = Schema.Struct({
  canceled_until: Schema.NullOr(Schema.String),
  category: Schema.NullOr(Schema.Struct({ name: Schema.String })),
  end_time: Schema.NullOr(Schema.String),
  id: Schema.String,
  is_recurring: Schema.Boolean,
  start_time: Schema.String,
  title: Schema.String,
});

const ScheduleAnswer = Schema.Struct({
  data: Schema.Struct({
    segments: Schema.NullOr(Schema.Array(SegmentAnswer)),
    vacation: Schema.NullOr(
      Schema.Struct({ end_time: Schema.String, start_time: Schema.String })
    ),
  }),
  pagination: Schema.optionalKey(
    Schema.Struct({ cursor: Schema.optionalKey(Schema.String) })
  ),
});

/** Twitch answers 404 for a channel that never made a schedule: that is an empty one. */
const NO_SCHEDULE = {
  data: { segments: null, vacation: null },
  pagination: {},
} satisfies typeof ScheduleAnswer.Type;

export const getScheduleLive = implement(
  getSchedule,
  ({ account, channel_id, cursor, limit }) =>
    Effect.gen(function* schedule() {
      const log = yield* EvlogLogger;
      const answer = yield* send({
        account,
        method: "GET",
        path: "/helix/schedule",
        query: {
          after: cursor,
          broadcaster_id: channel_id,
          first: limit ?? 20,
        },
      }).pipe(
        service.as(ScheduleAnswer),
        Effect.catchIf(
          (failure) =>
            failure._tag === "ServiceRefused" && failure.status === 404,
          () => Effect.succeed(NO_SCHEDULE)
        )
      );
      const segments = answer.data.segments ?? [];
      log.set({ twitch: { scheduled: segments.length } });
      return {
        next_cursor: segments.length === 0 ? null : nextOf(answer.pagination),
        streams: segments.map((segment) => ({
          canceled: segment.canceled_until !== null,
          category: segment.category?.name ?? null,
          ends_at: segment.end_time,
          id: segment.id,
          recurring: segment.is_recurring,
          starts_at: segment.start_time,
          title: segment.title,
        })),
        vacation:
          answer.data.vacation === null
            ? null
            : {
                ends_at: answer.data.vacation.end_time,
                starts_at: answer.data.vacation.start_time,
              },
      };
    })
);

const GameAnswer = Schema.Struct({
  box_art_url: Schema.String,
  id: Schema.String,
  name: Schema.String,
});

export const topCategoriesLive = implement(
  topCategories,
  ({ account, cursor, limit }) =>
    Effect.gen(function* top() {
      const log = yield* EvlogLogger;
      const page = yield* send({
        account,
        method: "GET",
        path: "/helix/games/top",
        query: { after: cursor, first: limit ?? 20 },
      }).pipe(service.as(Page(GameAnswer)));
      log.set({ twitch: { categories: page.data.length } });
      return {
        // Twitch's box art at the size its own directory shows.
        categories: page.data.map((game) => ({
          box_art: game.box_art_url.replace("{width}x{height}", "285x380"),
          id: game.id,
          name: game.name,
        })),
        next_cursor: nextOf(page.pagination),
      };
    })
);

export const functionsLive = [
  followedStreamsLive,
  listVideosLive,
  searchChannelsLive,
  checkSubscriptionLive,
  getScheduleLive,
  topCategoriesLive,
] as const;
