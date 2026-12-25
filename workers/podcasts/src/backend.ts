// The followed feeds behind the `watching` layer, so what a person watches and listens to is asked
// for in one place. There is one listener and no account to sign in to: the account it answers is
// this worker's own name, and any other is not there.
import { Clock, Effect } from "effect";
import type { Types } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { refusing } from "person-approval";
import { NotPossible, ServiceFailed, versionLive } from "watching/backend";
import type { Item, Subscription } from "watching/backend";

import { episodeOf, feedOf, iso } from "./answers.ts";
import {
  addToList,
  episodeItem,
  listItems,
  lists,
  plays,
  progress,
  releases,
  removeFromList,
  setProgress,
  setWatched,
  subscriptions,
} from "./contracts.ts";
import type { EpisodeFilter, EpisodeRow } from "./episode-store.ts";
import * as store from "./episode-store.ts";
import { pageOf } from "./episodes.ts";
import { listFeeds } from "./feed-store.ts";

const service = "podcasts";
const CONTINUE = "continue";
const PAGE = 50;
/** An episode stopped this close to its end was heard: what is left is credits. */
const HEARD = 0.95;

const failed = (code: string, reason: string) =>
  new ServiceFailed({ code, reason, service });

const itemOf = (row: EpisodeRow): Item => {
  const episode = episodeOf(row);
  const item: Types.Mutable<Item> = {
    account: service,
    channel: { id: row.feed_id, name: row.show },
    id: row.id,
    kind: "episode",
    plays_in: "A podcast player",
    service,
    title: row.title,
    // A private feed's links stay here: the site it is on is all that can be shown.
    url: episode.website ?? episode.media[0]?.url ?? `https://${row.host}/`,
  };
  const show: Types.Mutable<NonNullable<Item["show"]>> = { title: row.show };
  if (row.number !== null) {
    show.episode = row.number;
  }
  if (row.season !== null) {
    show.season = row.season;
  }
  item.show = show;
  if (row.duration_seconds !== null) {
    item.duration_seconds = row.duration_seconds;
  }
  if (row.published_ms !== null) {
    item.published_at = iso(row.published_ms);
  }
  if (row.image !== null) {
    item.thumbnail = row.image;
  }
  return item;
};

/** What every read does first, and how its failures reach the layer. */
const asked = <A, E extends { readonly message: string }, R>(
  account: string | undefined,
  operation: string,
  effect: Effect.Effect<A, E, R>
) =>
  Effect.gen(function* asking() {
    (yield* EvlogLogger).set({ podcasts: { operation } });
    if (account !== undefined && account !== service) {
      return yield* failed(
        "account_not_found",
        `Podcasts has no accounts but its own, ${service}.`
      );
    }
    return yield* effect.pipe(
      Effect.mapError((failure) =>
        failed(
          "_tag" in failure && failure._tag === "NoSuchEpisode"
            ? "not_found"
            : "unavailable",
          failure.message
        )
      )
    );
  });

const itemsPage = (
  filter: Omit<EpisodeFilter, "after" | "most">,
  limit: number | undefined,
  cursor: string | undefined
) =>
  Effect.map(
    pageOf({ ...filter, most: limit ?? PAGE }, cursor),
    ({ next_cursor, rows }) => ({
      account: service,
      items: rows.map((row) => itemOf(row)),
      next_cursor,
    })
  );

const releasesLive = implement(releases, ({ account, cursor, limit, since }) =>
  asked(
    account,
    "releases",
    itemsPage({ followedOnly: true, sinceMs: Date.parse(since) }, limit, cursor)
  )
);

const subscriptionsLive = implement(subscriptions, ({ account }) =>
  asked(
    account,
    "subscriptions",
    Effect.map(listFeeds(false), (rows) => ({
      account: service,
      next_cursor: null,
      subscriptions: rows.map((row): Subscription => {
        const feed = feedOf(row);
        const subscription: Types.Mutable<Subscription> = {
          account: service,
          id: feed.id,
          kind: "show",
          name: feed.title,
          service,
          since: feed.added_at,
          url: feed.website ?? `https://${feed.host}/`,
        };
        if (feed.image !== undefined) {
          subscription.thumbnail = feed.image;
        }
        return subscription;
      }),
    }))
  )
);

const listsLive = implement(lists, ({ account }) =>
  asked(
    account,
    "lists",
    Effect.succeed({
      account: service,
      lists: [
        {
          account: service,
          editable: false,
          id: CONTINUE,
          kind: "continue" as const,
          name: "Episodes begun",
          service,
        },
      ],
      next_cursor: null,
    })
  )
);

const listItemsLive = implement(listItems, ({ account, cursor, limit, list }) =>
  list === CONTINUE
    ? asked(
        account,
        "list-items",
        Effect.map(
          itemsPage({ begun: true }, limit, cursor),
          ({ items, ...rest }) => ({
            ...rest,
            entries: items.map((item) => ({ item })),
          })
        )
      )
    : Effect.fail(
        failed("not_found", `Podcasts has no list ${JSON.stringify(list)}.`)
      )
);

const progressLive = implement(progress, ({ account, item_ids }) =>
  asked(
    account,
    "progress",
    Effect.map(store.episodesByIds(item_ids), (rows) => ({
      account: service,
      progress: rows.map((row) => {
        const at: Types.Mutable<
          (typeof progress.output.Type)["progress"][number]
        > = {
          account: service,
          finished: row.finished === 1,
          item_id: row.id,
          position_seconds: row.position_seconds ?? 0,
          service,
        };
        if (row.duration_seconds !== null) {
          at.duration_seconds = row.duration_seconds;
        }
        if (row.progress_ms !== null) {
          at.updated_at = iso(row.progress_ms);
        }
        return at;
      }),
    }))
  )
);

const setProgressLive = implement(
  setProgress,
  ({ account, item_id, position_seconds }) =>
    asked(
      account,
      "set-progress",
      Effect.gen(function* setting() {
        const { duration_seconds } = yield* store.episodeById(item_id);
        yield* store.writeProgress(item_id, {
          finished:
            duration_seconds !== null &&
            position_seconds >= duration_seconds * HEARD
              ? 1
              : 0,
          position_seconds,
          progress_ms: yield* Clock.currentTimeMillis,
        });
        return {};
      })
    )
);

const setWatchedLive = implement(setWatched, ({ account, item_id, watched }) =>
  asked(
    account,
    "set-watched",
    Effect.gen(function* setting() {
      yield* store.episodeById(item_id);
      yield* store.writeProgress(item_id, {
        finished: watched ? 1 : 0,
        position_seconds: 0,
        progress_ms: yield* Clock.currentTimeMillis,
      });
      return {};
    })
  )
);

const noLists = () =>
  new NotPossible({
    capability: "changing a list",
    reason: "a podcast feed has no lists of its own",
    service,
  });

const playsLive = implement(plays, ({ account }) =>
  asked(account, "history", Effect.void).pipe(
    Effect.andThen(
      Effect.fail(
        new NotPossible({
          capability: "a history of plays",
          reason:
            "a feed does not know who listened; a player records each play with watching::history::record, and where the person is in an episode is watching::progress::get",
          service,
        })
      )
    )
  )
);

const episodeItemLive = implement(episodeItem, ({ id }) =>
  Effect.gen(function* itemHandler() {
    (yield* EvlogLogger).set({ podcasts: { episode: id } });
    return { item: itemOf(yield* store.episodeById(id)) };
  })
);

export const backendLive = [
  episodeItemLive,
  versionLive(service),
  releasesLive,
  subscriptionsLive,
  listsLive,
  listItemsLive,
  progressLive,
  setProgressLive,
  setWatchedLive,
  playsLive,
  implement(addToList, refusing(addToList, noLists)),
  implement(removeFromList, refusing(removeFromList, noLists)),
] as const;
