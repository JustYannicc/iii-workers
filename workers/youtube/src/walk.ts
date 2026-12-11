// A walk over the subscribed channels' uploads, for what is new (releases.ts) and for the look
// behind youtube::on-upload and youtube::on-live (watch.ts): a page of subscriptions, most active
// first; their channels' uploads playlists; the newest entries of each. About one unit a channel:
// one per 50 subscriptions, one per 50 channels, one per channel.
import { Effect } from "effect";

import { MOST_PAGE, playlistItems, read, upTo } from "./api.ts";
import type { KitFailure } from "./failures.ts";
import { Channels, fifties, Subscriptions } from "./shapes.ts";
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
  /** The page of subscriptions after these channels; undefined after the last. */
  readonly next: string | undefined;
  readonly channels: number;
  /** Channels whose uploads could not be read and were left out. */
  readonly skipped: number;
  /** Quota units the walk spent. */
  readonly units: number;
}

/**
 * Read up to `channels` subscribed channels from `page`, and the newest `perChannel` uploads of
 * each. A channel without uploads may answer 404: it has nothing new. One that cannot be read (a
 * passing 5xx, an entry this worker cannot read) is left out and counted; the rest still answer.
 * What stops every channel (the sign-in, YouTube's quota, the day's budget) fails the walk, and
 * so does no channel answering at all, which is YouTube failing, not nothing new.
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
          Subscriptions
        )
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
          Channels
        ),
      { concurrency }
    );
    const uploads = channels.flatMap((page) =>
      page.items.flatMap(
        (channel) => channel.contentDetails?.relatedPlaylists?.uploads ?? []
      )
    );
    const failed: KitFailure[] = [];
    let empty = 0;
    const pages = yield* Effect.forEach(
      uploads,
      (playlist) =>
        playlistItems(account, playlist, { maxResults: input.perChannel }).pipe(
          Effect.catchIf(onlyThisChannel, (failure) =>
            Effect.sync(() => {
              if (failure._tag === "ServiceRefused" && failure.status === 404) {
                empty += 1;
              } else {
                failed.push(failure);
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
    const walked: Walked = {
      channels: subscribed.items.length,
      entries: pages.flatMap((page) => page.items),
      next: subscribed.next,
      skipped: failed.length,
      units: subscribed.pages + groups.length + uploads.length,
    };
    return walked;
  });
