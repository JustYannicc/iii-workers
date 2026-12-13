// Plex behind the watching layer, besides its lists (lists.ts): what was added since a moment,
// progress and watched state, and the server's play history.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { NotPossible, providerContracts, versionLive } from "watching/backend";

import { plexId, watchingFailures } from "./failures.ts";
import { historyPage } from "./history.ts";
import {
  addToListLive,
  listItemsLive,
  listsLive,
  removeFromListLive,
} from "./lists.ts";
import { accountUsed, metadataOf, nextOf, paging, who } from "./paging.ts";
import { iso, machineId, Page, toItem } from "./plex.ts";
import type { Metadata } from "./plex.ts";
import { server } from "./service.ts";

const watching = providerContracts("plex");
const LIBRARY = "com.plexapp.plugins.library";

const note = (fields: Record<string, unknown>) =>
  Effect.gen(function* noting() {
    const log = yield* EvlogLogger;
    log.set({ plex: fields });
  });

export const subscriptionsLive = implement(watching.subscriptions, () =>
  Effect.fail(
    new NotPossible({
      capability: "subscriptions",
      reason:
        "Plex follows nothing: a server's libraries are what it holds (plex::libraries::list), and what is new is watching::releases::list.",
      service: "plex",
    })
  )
);

export const releasesLive = implement(
  watching.releases,
  ({ account, cursor, limit, since }) =>
    watchingFailures(
      Effect.gen(function* releases() {
        const machine = yield* machineId(account);
        const size = limit ?? 50;
        const start = Number(cursor ?? 0) || 0;
        const page = yield* server
          .send({
            ...who(account),
            method: "GET",
            path: "/library/recentlyAdded",
            query: { ...paging(start, size), includeGuids: 1 },
          })
          .pipe(server.as(Page));
        const after = Date.parse(since) / 1000;
        const found = metadataOf(page);
        const items = found
          .filter((metadata) => (metadata.addedAt ?? 0) >= after)
          .map((metadata) => toItem(metadata, machine));
        // Newest first: once a page reaches before `since`, nothing later is new.
        const reachedSince = items.length < found.length;
        yield* note({ releases: items.length });
        return {
          account: yield* accountUsed(account, server),
          items,
          next_cursor: reachedSince
            ? null
            : nextOf(start, found.length, size, page.MediaContainer.totalSize),
        };
      })
    )
);

export const progressLive = implement(
  watching.progress,
  ({ account, item_ids }) =>
    watchingFailures(
      Effect.all(
        item_ids.map((itemId) =>
          Effect.gen(function* one() {
            const id = yield* plexId(itemId);
            const page = yield* server
              .send({
                ...who(account),
                method: "GET",
                params: { id },
                path: `/library/metadata/{id}`,
              })
              .pipe(server.as(Page));
            const metadata: Metadata | undefined = metadataOf(page)[0];
            const updated = iso(metadata?.lastViewedAt);
            return {
              ...(metadata?.duration === undefined
                ? {}
                : { duration_seconds: Math.round(metadata.duration / 1000) }),
              finished:
                (metadata?.viewCount ?? 0) > 0 &&
                metadata?.viewOffset === undefined,
              item_id: id,
              position_seconds: Math.round((metadata?.viewOffset ?? 0) / 1000),
              service: "plex",
              ...(updated === undefined ? {} : { updated_at: updated }),
            };
          })
        )
      ).pipe(
        Effect.flatMap((progress) =>
          Effect.map(accountUsed(account, server), (used) => ({
            account: used,
            progress,
          }))
        )
      )
    )
);

export const setProgressLive = implement(
  watching.setProgress,
  ({ account, item_id, position_seconds }) =>
    watchingFailures(
      Effect.gen(function* setProgress() {
        const id = yield* plexId(item_id);
        yield* note({ item: id, position_seconds });
        yield* server.send({
          ...who(account),
          method: "GET",
          path: "/:/progress",
          query: {
            identifier: LIBRARY,
            key: id,
            state: "stopped",
            time: position_seconds * 1000,
          },
        });
        return {};
      })
    )
);

export const setWatchedLive = implement(
  watching.setWatched,
  ({ account, item_id, watched }) =>
    watchingFailures(
      Effect.gen(function* setWatched() {
        const id = yield* plexId(item_id);
        yield* note({ item: id, watched });
        yield* server.send({
          ...who(account),
          method: "GET",
          path: watched ? "/:/scrobble" : "/:/unscrobble",
          query: { identifier: LIBRARY, key: id },
        });
        return {};
      })
    )
);

export const historyLive = implement(
  watching.history,
  ({ account, cursor, limit, since }) =>
    watchingFailures(
      historyPage(account, Number(cursor ?? 0) || 0, limit ?? 50, since).pipe(
        Effect.tap(({ plays }) => note({ history: plays.length })),
        Effect.flatMap((page) =>
          Effect.map(accountUsed(account, server), (used) => ({
            ...page,
            account: used,
          }))
        )
      )
    )
);

export const watchingLive = [
  versionLive("plex"),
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
