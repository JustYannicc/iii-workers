// YouTube behind the watching layer: its accounts and the ten operations on them. Each
// is one or a few Data API requests through connect; what the API cannot reach fails with
// NotOffered and the route that reaches it. Liked videos is read as a list; adding to it or
// removing from it would be liking or taking a like back, an opinion in the person's name, so the
// layer refuses it with NotPossible and points to youtube::videos::rate, which runs only on the
// person's approval.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { providerFailures, versionLive } from "watching/backend";
import type { Entry, List, NotOffered, NotPossible } from "watching/backend";

import { accountsToRead } from "./accounts.ts";
import {
  accountUsed,
  DEFAULT_LIMIT,
  MOST_PAGE,
  playlistItems,
  read,
  upTo,
  videosById,
  requireChannel,
  write,
} from "./api.ts";
import { watching, watchingAccounts } from "./contracts.ts";
import {
  forLayer,
  impossible,
  IMPOSSIBLE,
  notFound,
  ON_ANOTHER_ROUTE,
  refuse,
} from "./failures.ts";
import { releasesLive, subscriptionsLive } from "./releases.ts";
import { settings } from "./settings.ts";
import {
  itemOfEntry,
  itemOfVideo,
  LikedVideos,
  listOfPlaylist,
  Playlists,
  playlistUrl,
  usableId,
  withDetails,
} from "./shapes.ts";

/** YouTube's own ids for the lists every account has. */
export const LIKED = "LL";
export const WATCH_LATER = "WL";
export const HISTORY = "HL";

const fixedLists: readonly List[] = [
  // Read here; liking is youtube::videos::rate, on the person's approval.
  {
    editable: false,
    id: LIKED,
    kind: "liked",
    name: "Liked videos",
    service: "youtube",
    url: playlistUrl(LIKED),
  },
  // Listed so a person sees it is there; its items and changes wait on the web session route.
  {
    editable: false,
    id: WATCH_LATER,
    kind: "watch_later",
    name: "Watch later",
    service: "youtube",
    url: playlistUrl(WATCH_LATER),
  },
];

type Change = "read" | "add" | "remove";

/** The refusal for a list no route reaches, by what was asked of it; undefined for one the API serves. */
const UNREACHABLE: Readonly<
  Record<
    string,
    Readonly<
      Partial<
        Record<
          Change,
          Effect.Effect<never, NotOffered | NotPossible, EvlogLogger>
        >
      >
    >
  >
> = {
  [HISTORY]: {
    add: impossible(IMPOSSIBLE.addToHistory),
    read: refuse(ON_ANOTHER_ROUTE.history),
    remove: refuse(ON_ANOTHER_ROUTE.removeFromHistory),
  },
  [LIKED]: {
    add: impossible(IMPOSSIBLE.like),
    remove: impossible(IMPOSSIBLE.like),
  },
  [WATCH_LATER]: {
    add: refuse(ON_ANOTHER_ROUTE.watchLater),
    read: refuse(ON_ANOTHER_ROUTE.watchLater),
    remove: refuse(ON_ANOTHER_ROUTE.watchLater),
  },
};
const unreachable = (list: string, change: Change) =>
  Object.hasOwn(UNREACHABLE, list) ? UNREACHABLE[list]?.[change] : undefined;

export const listsLive = implement(
  watching.lists,
  ({ account, cursor, limit }) =>
    Effect.gen(function* lists() {
      const log = yield* EvlogLogger;
      // Reads of the account's own lists need a channel too (see requireChannel).
      yield* requireChannel(account);
      // Liked videos and Watch later come first, on the first page; the playlists page on.
      const fixed = cursor === undefined ? fixedLists : [];
      const own = yield* upTo(
        Math.max((limit ?? DEFAULT_LIMIT) - fixed.length, 1),
        cursor,
        (pageToken, maxResults) =>
          read(
            account,
            "playlists",
            {
              maxResults,
              mine: true,
              pageToken,
              part: "snippet,contentDetails",
            },
            Playlists
          )
      );
      log.set({
        youtube: { playlists: own.items.length, units: 1 + own.pages },
      });
      return {
        account: yield* accountUsed(account),
        lists: [...fixed, ...own.items.map(listOfPlaylist)],
        next_cursor: own.next ?? null,
      };
    }).pipe(forLayer(account))
);

/** What a page says of the entries that came without a video id; nothing when all had one. */
const withoutId = (count: number) =>
  count === 0
    ? {}
    : {
        incomplete: {
          code: "unreadable",
          reason: `${count} playlist ${count === 1 ? "entry" : "entries"} on this page came without a video id.`,
        },
      };

export const listItemsLive = implement(
  watching.listItems,
  ({ account, cursor, limit, list }) =>
    Effect.gen(function* listItems() {
      const log = yield* EvlogLogger;
      const refusal = unreachable(list, "read");
      if (refusal !== undefined) {
        return yield* refusal;
      }
      const maxResults = Math.min(limit ?? DEFAULT_LIMIT, MOST_PAGE);
      if (list === LIKED) {
        yield* requireChannel(account);
        const liked = yield* read(
          account,
          "videos",
          {
            maxResults,
            myRating: "like",
            pageToken: cursor,
            part: "snippet,contentDetails",
          },
          LikedVideos
        );
        const videos = liked.items.flatMap(({ id, ...rest }) =>
          id === undefined || id === "" ? [] : [{ ...rest, id }]
        );
        const unusable = liked.items.length - videos.length;
        log.set({
          youtube: {
            entries: liked.items.length,
            list: "liked",
            unusable,
            units: 2,
          },
        });
        return {
          account: yield* accountUsed(account),
          entries: videos.map((video): Entry => ({ item: itemOfVideo(video) })),
          ...withoutId(unusable),
          next_cursor: liked.nextPageToken ?? null,
        };
      }
      const { concurrency } = yield* settings.get;
      const page = yield* playlistItems(account, list, {
        maxResults,
        pageToken: cursor,
      });
      const readable = page.items.flatMap((entry) => {
        const id = usableId(entry);
        return id === undefined ? [] : [{ entry, id }];
      });
      const unusable = page.items.length - readable.length;
      const ids = readable.map(({ id }) => id);
      // Length and live state are not on a playlist's entries: one more unit per 50.
      const details = yield* videosById(account, ids, concurrency);
      log.set({
        youtube: {
          entries: page.items.length,
          list: "playlist",
          unusable,
          units: 1 + Math.ceil(ids.length / 50),
        },
      });
      return {
        account: yield* accountUsed(account),
        entries: readable.map(({ entry, id }): Entry => {
          const item = withDetails(itemOfEntry(entry, id), details.get(id));
          return entry.snippet.publishedAt === undefined
            ? { item }
            : { added_at: entry.snippet.publishedAt, item };
        }),
        ...withoutId(unusable),
        next_cursor: page.nextPageToken ?? null,
      };
    }).pipe(forLayer(account))
);

export const addToListLive = implement(
  watching.addToList,
  ({ account, item_id, list }) =>
    Effect.gen(function* addToList() {
      const log = yield* EvlogLogger;
      const refusal = unreachable(list, "add");
      if (refusal !== undefined) {
        return yield* refusal;
      }
      // As in YouTube's own "Save to playlist", a video already on the playlist stays there
      // once: a call repeated after a timeout does not add it twice. Adding needs a channel.
      yield* requireChannel(account);
      const found = yield* playlistItems(account, list, {
        maxResults: 1,
        videoId: item_id,
      });
      if (found.items.length > 0) {
        log.set({ youtube: { added: "already", units: 2 } });
        return {};
      }
      yield* write(
        account,
        "POST",
        "playlistItems",
        { part: "snippet" },
        {
          snippet: {
            playlistId: list,
            resourceId: { kind: "youtube#video", videoId: item_id },
          },
        }
      );
      log.set({ youtube: { added: "playlist", units: 52 } });
      return {};
    }).pipe(forLayer(account))
);

export const removeFromListLive = implement(
  watching.removeFromList,
  ({ account, item_id, list }) =>
    Effect.gen(function* removeFromList() {
      const log = yield* EvlogLogger;
      const refusal = unreachable(list, "remove");
      if (refusal !== undefined) {
        return yield* refusal;
      }
      // YouTube removes an entry by the entry's id: find every entry of the video, then remove
      // each, as a video can be on one playlist more than once.
      const found = yield* playlistItems(account, list, {
        maxResults: MOST_PAGE,
        videoId: item_id,
      });
      if (found.items.length === 0) {
        return yield* Effect.fail(
          notFound(`the video ${item_id} is not on the playlist ${list}.`)
        );
      }
      yield* requireChannel(account);
      yield* Effect.all(
        found.items.map((entry) =>
          write(account, "DELETE", "playlistItems", { id: entry.id })
        ),
        { discard: true }
      );
      log.set({
        youtube: {
          removed: found.items.length,
          units: 2 + 50 * found.items.length,
        },
      });
      return {};
    }).pipe(forLayer(account))
);

export const progressLive = implement(watching.progress, () =>
  refuse(ON_ANOTHER_ROUTE.progress)
);
export const setProgressLive = implement(watching.setProgress, () =>
  refuse(ON_ANOTHER_ROUTE.setProgress)
);
export const setWatchedLive = implement(watching.setWatched, () =>
  impossible(IMPOSSIBLE.watched)
);
export const historyLive = implement(watching.history, () =>
  refuse(ON_ANOTHER_ROUTE.history)
);

const accountsLive = implement(watchingAccounts, () =>
  Effect.gen(function* accountsHandler() {
    const { accounts, units } = yield* accountsToRead.pipe(
      providerFailures("youtube")
    );
    (yield* EvlogLogger).set({ youtube: { accounts: accounts.length, units } });
    return { accounts };
  })
);

/** Every operation the layer finds by id, and the version of the contract they speak. */
export const providers = [
  versionLive("youtube"),
  accountsLive,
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
