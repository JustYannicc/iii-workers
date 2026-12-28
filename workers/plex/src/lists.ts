// Plex's lists behind the watching layer: On Deck, the plex.tv watchlist and the server's video
// playlists; reading them a page at a time, and putting items on and taking them off.
import { Duration, Effect, Result, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import {
  NotPossible,
  providerContracts,
  ServiceFailed,
} from "watching/backend";
import type { Entry, List } from "watching/backend";

import { plexId, watchingFailures } from "./failures.ts";
import { accountUsed, metadataOf, nextOf, paging, who } from "./paging.ts";
import { container, Page, Playlist, toDiscoverItem, toItem } from "./plex.ts";
import { machineId, server, toServer } from "./server.ts";
import { discover as plexTv } from "./service.ts";

const watching = providerContracts("plex");
const LIBRARY = "com.plexapp.plugins.library";
const ON_DECK = "on-deck";
const WATCHLIST = "watchlist";
const PLAYLIST = /^playlist:(?<id>[0-9]{1,20})$/u;

const note = (fields: Record<string, unknown>) =>
  Effect.gen(function* noting() {
    const log = yield* EvlogLogger;
    log.set({ plex: fields });
  });

/** Its items come from the server. */
const ON_DECK_LIST: List = {
  editable: false,
  id: ON_DECK,
  kind: "continue",
  name: "On Deck",
  service: "plex",
};
/** Kept at plex.tv, whatever server the account reaches. */
const WATCHLIST_LIST: List = {
  editable: true,
  id: WATCHLIST,
  kind: "watchlist",
  name: "Watchlist",
  service: "plex",
  url: "https://app.plex.tv/desktop/#!/watchlist",
};

/** The server's lists: On Deck leads the first page, its video playlists follow, a page at a time. */
const serversLists = (
  account: string | undefined,
  start: number,
  size: number
) =>
  Effect.gen(function* readingServer() {
    const { MediaContainer } = yield* toServer({
      ...who(account),
      method: "GET",
      path: "/playlists",
      query: { ...paging(start, size), playlistType: "video" },
    }).pipe(
      server.as(
        container({
          Metadata: Schema.optionalKey(Schema.Array(Playlist)),
          totalSize: Schema.optionalKey(Schema.Finite),
        })
      )
    );
    const found = MediaContainer.Metadata ?? [];
    return {
      next_cursor: nextOf(start, found.length, size, MediaContainer.totalSize),
      playlists: found.map((each): List => ({
        ...(each.leafCount === undefined ? {} : { count: each.leafCount }),
        editable: each.smart !== true,
        id: `playlist:${each.ratingKey}`,
        kind: "playlist",
        name: each.title,
        service: "plex",
      })),
    };
  });

/**
 * How long the server may take before the watchlist is answered without it: well under what the
 * layer waits for a service (service_timeout_seconds), which has to do for the watchlist too.
 */
const SERVER_WITHIN = Duration.seconds(8);

/** What is wrong with the account itself, which the watchlist needs as well. */
const OF_THE_ACCOUNT = new Set(["account_not_found", "sign_in_required"]);

export const listsLive = implement(
  watching.lists,
  ({ account, cursor, limit }) =>
    Effect.gen(function* lists() {
      const start = Number(cursor ?? 0) || 0;
      const asked = watchingFailures(serversLists(account, start, limit ?? 50));
      // A later page is the server's alone, so nothing is won by giving up on it early.
      const read = yield* Effect.result(
        start > 0
          ? asked
          : Effect.timeoutOrElse(asked, {
              duration: SERVER_WITHIN,
              orElse: () =>
                Effect.fail(
                  new ServiceFailed({
                    code: "unavailable",
                    reason: `reading it took longer than ${Duration.toSeconds(SERVER_WITHIN)} seconds`,
                    service: "plex",
                  })
                ),
            })
      );
      if (Result.isSuccess(read)) {
        const { next_cursor, playlists } = read.success;
        yield* note({ playlists: playlists.length });
        return {
          account: yield* watchingFailures(accountUsed(account, server)),
          lists: [
            ...(start === 0 ? [ON_DECK_LIST, WATCHLIST_LIST] : []),
            ...playlists,
          ],
          next_cursor,
        };
      }
      const { failure } = read;
      // The watchlist needs no server, only the same sign-in.
      if (
        start > 0 ||
        !(failure instanceof ServiceFailed) ||
        OF_THE_ACCOUNT.has(failure.code)
      ) {
        return yield* Effect.fail(failure);
      }
      yield* note({ server_not_read: failure.code });
      return {
        account: yield* watchingFailures(accountUsed(account, plexTv)),
        incomplete: {
          code: failure.code,
          reason: `On Deck and the playlists are missing, since the server could not be read: ${failure.reason}`,
        },
        lists: [WATCHLIST_LIST],
        next_cursor: null,
      };
    })
);

export const listItemsLive = implement(
  watching.listItems,
  ({ account, cursor, limit, list }) =>
    watchingFailures(
      Effect.gen(function* listItems() {
        const size = limit ?? 50;
        const start = Number(cursor ?? 0) || 0;
        yield* note({ list });
        if (list === WATCHLIST) {
          const page = yield* plexTv
            .send({
              ...who(account),
              method: "GET",
              path: "/library/sections/watchlist/all",
              query: paging(start, size),
            })
            .pipe(plexTv.as(Page));
          const found = metadataOf(page);
          return {
            account: yield* accountUsed(account, plexTv),
            entries: found.map((metadata): Entry => ({
              item: toDiscoverItem(metadata),
            })),
            next_cursor: nextOf(
              start,
              found.length,
              size,
              page.MediaContainer.totalSize
            ),
          };
        }
        const machine = yield* machineId(account);
        const playlist = PLAYLIST.exec(list)?.groups?.id;
        const onDeck =
          list === ON_DECK ? { path: "/library/onDeck" } : undefined;
        const where =
          playlist === undefined
            ? onDeck
            : { params: { playlist }, path: "/playlists/{playlist}/items" };
        if (where === undefined) {
          return yield* new ServiceFailed({
            code: "not_found",
            reason: `Plex has no list ${list}.`,
            service: "plex",
          });
        }
        const page = yield* toServer({
          ...who(account),
          method: "GET",
          ...where,
          query: { ...paging(start, size), includeGuids: 1 },
        }).pipe(server.as(Page));
        const found = metadataOf(page);
        return {
          account: yield* accountUsed(account, server),
          entries: found.map((metadata): Entry => ({
            item: toItem(metadata, machine),
          })),
          next_cursor: nextOf(
            start,
            found.length,
            size,
            page.MediaContainer.totalSize
          ),
        };
      })
    )
);

/** The plex.tv id of an item: given as one, or read from a server item's plex:// guid. */
const discoverId = (account: string | undefined, itemId: string) =>
  Effect.gen(function* discover() {
    if (/^[0-9a-f]{24}$/u.test(itemId)) {
      return itemId;
    }
    const page = yield* toServer({
      ...who(account),
      method: "GET",
      params: { itemId },
      path: `/library/metadata/{itemId}`,
    }).pipe(server.as(Page));
    const guid = metadataOf(page)[0]?.guid ?? "";
    const id = /^plex:\/\/[a-z]+\/(?<id>[0-9a-f]{24})$/u.exec(guid)?.groups?.id;
    if (id === undefined) {
      return yield* new ServiceFailed({
        code: "not_found",
        reason: `Server item ${itemId} has no plex.tv match to put on the watchlist.`,
        service: "plex",
      });
    }
    return id;
  });

const change = (direction: "add" | "remove") =>
  implement(
    direction === "add" ? watching.addToList : watching.removeFromList,
    ({ account, item_id, list }) =>
      watchingFailures(
        Effect.gen(function* changeList() {
          const id = yield* plexId(item_id);
          yield* note({ change: direction, item: id, list });
          if (list === WATCHLIST) {
            const target = yield* discoverId(account, id);
            yield* plexTv.send({
              ...who(account),
              method: "PUT",
              path:
                direction === "add"
                  ? "/actions/addToWatchlist"
                  : "/actions/removeFromWatchlist",
              query: { ratingKey: target },
            });
            return {};
          }
          if (list === ON_DECK) {
            if (direction === "add") {
              return yield* new NotPossible({
                capability: "putting an item On Deck",
                reason:
                  "Plex fills On Deck by itself from what was started and what comes next.",
                service: "plex",
              });
            }
            yield* toServer({
              ...who(account),
              method: "PUT",
              path: "/actions/removeFromContinueWatching",
              query: { ratingKey: id },
            });
            return {};
          }
          const playlist = PLAYLIST.exec(list)?.groups?.id;
          if (playlist === undefined) {
            return yield* new ServiceFailed({
              code: "not_found",
              reason: `Plex has no list ${list}.`,
              service: "plex",
            });
          }
          if (direction === "add") {
            const machine = yield* machineId(account);
            yield* toServer({
              ...who(account),
              method: "PUT",
              params: { playlist },
              path: `/playlists/{playlist}/items`,
              query: {
                uri: `server://${machine}/${LIBRARY}/library/metadata/${id}`,
              },
            });
            return {};
          }
          const items = yield* toServer({
            ...who(account),
            method: "GET",
            params: { playlist },
            path: `/playlists/{playlist}/items`,
          }).pipe(server.as(Page));
          const entries = metadataOf(items).filter(
            (metadata) => metadata.ratingKey === id
          );
          for (const entry of entries) {
            yield* toServer({
              ...who(account),
              method: "DELETE",
              params: { playlist, playlistItemID: entry.playlistItemID },
              path: `/playlists/{playlist}/items/{playlistItemID}`,
            });
          }
          yield* note({ removed: entries.length });
          return {};
        })
      )
  );

export const addToListLive = change("add");
export const removeFromListLive = change("remove");
