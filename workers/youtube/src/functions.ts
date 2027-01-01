// The handlers of the functions in contracts.ts, and every function the worker serves.
import { given, ServiceRefused } from "connect/service";
import { Effect, Option, Schema } from "effect";
import { EvlogLogger, implement, serve } from "iii-effect";
import { implementDescription, refusing } from "person-approval";

import { read, requireChannel, videosById, write } from "./api.ts";
import { approved } from "./approved.ts";
import {
  createPlaylist,
  describeRemoveFromHistory,
  getPlaylist,
  getVideos,
  Privacy,
  removeFromHistory,
  search,
  unsubscribe,
  updatePlaylist,
} from "./contracts.ts";
import { accountWords, elsewhere, held } from "./elsewhere.ts";
import { notOffered, ON_ANOTHER_ROUTE } from "./failures.ts";
import { describeReportLive, moves, reportVideoLive } from "./moves.ts";
import { manage, service } from "./service.ts";
import { settings } from "./settings.ts";
import {
  itemOfVideo,
  listOfPlaylist,
  pageOf,
  PlaylistAnswer,
  Playlists,
  RatingAnswer,
  SearchAnswer,
  SubscriptionAnswer,
} from "./shapes.ts";
import { providers } from "./watching.ts";

const note = (fields: Record<string, unknown>) =>
  Effect.gen(function* noting() {
    const log = yield* EvlogLogger;
    log.set({ youtube: fields });
  });

export const searchLive = implement(search, (input) =>
  Effect.gen(function* searching() {
    const { concurrency, search_results } = yield* settings.get;
    const found = yield* read(
      input.account,
      "search",
      {
        channelId: input.channel_id,
        maxResults: input.limit ?? search_results,
        order: input.order,
        pageToken: input.cursor,
        part: "snippet",
        publishedAfter:
          input.published_after === undefined
            ? undefined
            : new Date(input.published_after).toISOString(),
        q: input.query,
        type: "video",
      },
      pageOf(SearchAnswer),
      // One of the day's searches, from their own bucket, not 100 of the units.
      "searches"
    );
    const ids = found.items.flatMap(({ id }) => {
      const videoId = id?.videoId;
      return videoId === undefined || videoId === "" ? [] : [videoId];
    });
    // Search answers carry no length: one more unit for the details of all of them.
    const details = yield* videosById(input.account, ids, concurrency);
    const items = ids.flatMap((id) => {
      const video = details.get(id);
      return video === undefined ? [] : [itemOfVideo(video)];
    });
    const left_out = found.items.length - items.length;
    yield* note({
      found: ids.length,
      left_out,
      searches: 1,
      units: Math.ceil(ids.length / 50),
    });
    return {
      items,
      left_out,
      next_cursor: found.nextPageToken ?? null,
    };
  })
);

export const getVideosLive = implement(getVideos, ({ account, ids }) =>
  Effect.gen(function* gettingVideos() {
    const { concurrency } = yield* settings.get;
    const [details, ratings] = yield* Effect.all(
      [
        videosById(account, ids, concurrency),
        read(account, "videos/getRating", { id: ids.join(",") }, RatingAnswer),
      ],
      { concurrency: 2 }
    );
    const ratingOf = new Map(
      ratings.items.map(({ rating, videoId }) => [videoId, rating])
    );
    const missing_ids = ids.filter((id) => !details.has(id));
    yield* note({
      missing: missing_ids.length,
      units: 2,
      videos: details.size,
    });
    return {
      missing_ids,
      videos: ids.flatMap((id) => {
        const video = details.get(id);
        const rating = ratingOf.get(id);
        return video === undefined
          ? []
          : [
              {
                item: itemOfVideo(video),
                ...(rating !== undefined && {
                  rating: rating === "unspecified" ? "none" : rating,
                }),
              },
            ];
      }),
    };
  })
);

export const createPlaylistLive = implement(
  createPlaylist,
  ({ account, description, privacy, title }) =>
    requireChannel(account).pipe(
      Effect.andThen(
        write(
          account,
          "POST",
          "playlists",
          { part: "snippet,status" },
          {
            snippet: {
              title,
              ...(description === undefined ? {} : { description }),
            },
            status: { privacyStatus: privacy ?? "private" },
          }
        )
      ),
      manage.as(PlaylistAnswer),
      Effect.map(listOfPlaylist),
      Effect.tap(note({ units: 51 }))
    )
);

export const updatePlaylistLive = implement(updatePlaylist, (input) =>
  Effect.gen(function* updating() {
    // YouTube replaces the whole snippet and status, and clears the translations unless they
    // are sent again, so read them first and change only what was given.
    yield* requireChannel(input.account);
    const current = yield* read(
      input.account,
      "playlists",
      { id: input.id, part: "snippet,status,localizations" },
      Playlists
    );
    const [playlist] = current.items;
    if (playlist === undefined) {
      return yield* Effect.fail(
        new ServiceRefused({
          reason: `YouTube finds no playlist ${input.id}.`,
          service: service.service.name,
          status: 404,
        })
      );
    }
    const description = input.description ?? playlist.snippet.description;
    const { localizations } = playlist;
    const updated = yield* write(
      input.account,
      "PUT",
      "playlists",
      {
        part:
          localizations === undefined
            ? "snippet,status"
            : "snippet,status,localizations",
      },
      {
        ...(localizations === undefined ? {} : { localizations }),
        id: input.id,
        // Tags and language are kept: the PUT replaces the whole snippet.
        snippet: given({
          defaultLanguage: playlist.snippet.defaultLanguage,
          description,
          tags: playlist.snippet.tags,
          title: input.title ?? playlist.snippet.title,
        }),
        status: {
          privacyStatus:
            input.privacy ?? playlist.status?.privacyStatus ?? "private",
        },
      }
    ).pipe(manage.as(PlaylistAnswer));
    yield* note({ units: 52 });
    return listOfPlaylist(updated);
  })
);

export const getPlaylistLive = implement(getPlaylist, ({ account, id }) =>
  Effect.gen(function* gettingPlaylist() {
    const found = yield* read(
      account,
      "playlists",
      { id, part: "snippet,status,contentDetails" },
      Playlists
    );
    yield* note({ units: 1 });
    const playlist = found.items.find((one) => one.id === id);
    const privacy = Option.getOrUndefined(
      Schema.decodeUnknownOption(Privacy)(playlist?.status?.privacyStatus)
    );
    if (playlist === undefined || privacy === undefined) {
      return yield* new ServiceRefused({
        reason: `YouTube finds no playlist ${id}, or does not say who can see it.`,
        service: service.service.name,
        status: 404,
      });
    }
    return { ...listOfPlaylist(playlist), privacy };
  })
);

export const unsubscribeLive = implement(
  unsubscribe,
  ({ account, channel_id }) =>
    Effect.gen(function* unsubscribing() {
      yield* requireChannel(account);
      // YouTube removes a subscription by its own id, not the channel's.
      const found = yield* read(
        account,
        "subscriptions",
        { forChannelId: channel_id, mine: true, part: "id" },
        pageOf(SubscriptionAnswer.mapFields(({ id }) => ({ id })))
      );
      const [subscription] = found.items;
      if (subscription === undefined) {
        return yield* Effect.fail(
          new ServiceRefused({
            reason: `The person is not subscribed to ${channel_id}.`,
            service: service.service.name,
            status: 404,
          })
        );
      }
      yield* write(account, "DELETE", "subscriptions", { id: subscription.id });
      yield* note({ units: 52 });
      return {};
    })
);

export const removeFromHistoryLive = implement(
  removeFromHistory,
  refusing(removeFromHistory, () =>
    notOffered(ON_ANOTHER_ROUTE.removeFromHistory)
  )
);

export const describeRemoveFromHistoryLive = implementDescription(
  describeRemoveFromHistory,
  ({ account, id }: typeof removeFromHistory.input.Type) =>
    `Remove YouTube video ${id} from the watch history of ${accountWords(account)}; when it was watched is lost`
);

/** Every function the worker serves: its own, and the providers the watching layer finds. */
export const functions = serve(
  searchLive,
  getVideosLive,
  createPlaylistLive,
  updatePlaylistLive,
  getPlaylistLive,
  unsubscribeLive,
  removeFromHistoryLive,
  describeRemoveFromHistoryLive,
  ...moves,
  ...elsewhere,
  ...providers
);

/**
 * The calls that send in the person's name or spend their money, marked for the person's approval
 * of exactly that call (person-approval), with what the person reads deciding: those that refuse
 * first, and rating and subscribing, which run once it holds.
 */
export const heldLive = [
  ...held,
  ...approved,
  reportVideoLive,
  describeReportLive,
] as const;
export const heldFunctions = serve(...heldLive);
