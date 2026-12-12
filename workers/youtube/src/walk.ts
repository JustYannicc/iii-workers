// A walk over the subscribed channels' uploads, for what is new (releases.ts) and for the look
// behind youtube::on-upload and youtube::on-live (watch.ts): a page of subscriptions, most active
// first; their channels' uploads playlists; the newest entries of each. About one unit a channel:
// one per 50 subscriptions, one per 50 channels, one per channel.
import { Effect } from "effect";

import { MOST_PAGE, partial, read, upTo, whole } from "./api.ts";
import type { KitFailure } from "./failures.ts";
import {
  ChannelsRead,
  fifties,
  PlaylistItemsRead,
  SubscriptionsRead,
} from "./shapes.ts";
import type { PlaylistItemAnswer } from "./shapes.ts";

/** A failure of one channel's uploads that the others do not share. */
const onlyThisChannel = (failure: {
  readonly _tag: string;
}): failure is KitFailure =>
  failure._tag === "ServiceRefused" ||
  failure._tag === "UnexpectedAnswer" ||
  failure._tag === "AnswerTooLarge";

export interface Walked {
  /** The newest entries of every channel read, in no order. */
  readonly entries: readonly PlaylistItemAnswer[];
  /** The uploads list of each channel read (one with no uploads too), with its newest entries. */
  readonly read: ReadonlyMap<string, readonly PlaylistItemAnswer[]>;
  /** The page of subscriptions after these channels; undefined after the last. */
  readonly next: string | undefined;
  readonly channels: number;
  /**
   * Channels whose uploads could not be read and were left out: a failed read, an empty answer
   * that says it holds something, or a channel the answer left out or gave no uploads list.
   */
  readonly skipped: number;
  /** The ids of the channels skipped. */
  readonly skippedChannels: readonly string[];
  /** The channel of each uploads list read. */
  readonly channelOf: ReadonlyMap<string, string>;
  /** Quota units the walk spent. */
  readonly units: number;
}

/**
 * Read up to `channels` subscribed channels from `page`, and the newest `perChannel` uploads of
 * each. A channel without uploads answers 404, YouTube's own "none": it has nothing new. One that
 * cannot be read (a passing 5xx, an entry this worker cannot read, an answer missing its part) is
 * left out and counted; the rest still answer. What stops every channel (the sign-in, YouTube's
 * quota, the day's budget) fails the walk, and so does every channel failing, which is YouTube
 * failing, not nothing new.
 */
export const walkUploads = (input: {
  readonly account: string | undefined;
  readonly page: string | undefined;
  readonly channels: number;
  readonly perChannel: number;
  readonly concurrency: number;
}) =>
  Effect.gen(function* walking() {
    const { account, concurrency } = input;
    const subscribed = yield* upTo(
      input.channels,
      input.page,
      (pageToken, maxResults) =>
        read(
          account,
          "subscriptions",
          {
            maxResults,
            mine: true,
            order: "unread",
            pageToken,
            part: "snippet",
          },
          SubscriptionsRead
        ).pipe(Effect.flatMap(whole("the subscriptions")))
    );
    const groups = fifties(
      subscribed.items.map(
        (subscription) => subscription.snippet.resourceId.channelId
      )
    );
    const channels = yield* Effect.forEach(
      groups,
      (group) =>
        read(
          account,
          "channels",
          {
            id: group.join(","),
            maxResults: MOST_PAGE,
            part: "contentDetails",
          },
          ChannelsRead
        ).pipe(Effect.flatMap(whole("the subscribed channels"))),
      { concurrency }
    );
    // A channel the answer leaves out, or that names no uploads list, could not be read.
    const byId = new Map(
      channels
        .flatMap((page) => page.items)
        .map((channel) => [channel.id, channel])
    );
    const channelOf = new Map<string, string>();
    const unanswered: string[] = [];
    for (const id of groups.flat()) {
      const playlist = byId.get(id)?.contentDetails?.relatedPlaylists?.uploads;
      if (playlist === undefined) {
        unanswered.push(id);
      } else {
        channelOf.set(playlist, id);
      }
    }
    const uploads = [...channelOf.keys()];
    const failed: KitFailure[] = [];
    const failedChannels: string[] = [];
    let empty = 0;
    const answered = new Map<string, readonly PlaylistItemAnswer[]>();
    const pages = yield* Effect.forEach(
      uploads,
      (playlist) =>
        read(
          account,
          "playlistItems",
          {
            maxResults: input.perChannel,
            part: "snippet,contentDetails",
            playlistId: playlist,
          },
          PlaylistItemsRead
        ).pipe(
          Effect.flatMap(whole("a channel's uploads")),
          Effect.tap((page) =>
            Effect.sync(() => answered.set(playlist, page.items))
          ),
          Effect.catchIf(onlyThisChannel, (failure) =>
            Effect.sync(() => {
              if (failure._tag === "ServiceRefused" && failure.status === 404) {
                empty += 1;
                answered.set(playlist, []);
              } else {
                failed.push(failure);
                failedChannels.push(channelOf.get(playlist) ?? playlist);
              }
              return { items: [] as readonly PlaylistItemAnswer[] };
            })
          )
        ),
      { concurrency }
    );
    const [first] = failed;
    if (first !== undefined && failed.length + empty === uploads.length) {
      return yield* Effect.fail(first);
    }
    if (uploads.length === 0 && unanswered.length > 0) {
      return yield* Effect.fail(partial("the subscribed channels"));
    }
    const walked: Walked = {
      channels: subscribed.items.length,
      entries: pages.flatMap((page) => page.items),
      next: subscribed.next,
      channelOf,
      read: answered,
      skipped: failed.length + unanswered.length,
      skippedChannels: [...failedChannels, ...unanswered],
      units: subscribed.pages + groups.length + uploads.length,
    };
    return walked;
  });
