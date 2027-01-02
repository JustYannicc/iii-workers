// Plex's own functions: what plays now, libraries, items and search. Each is one or two requests
// through connect to the person's server.
import { Effect, Option, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { watchStateSync } from "./account-history.ts";
import {
  getItem,
  listLibraries,
  listLibraryItems,
  listServers,
  listSessions,
  searchItems,
} from "./contracts.ts";
import type { Session } from "./contracts.ts";
import { childrenPage, metadataOf, who } from "./paging.ts";
import {
  container,
  Directory,
  Hubs,
  mayHaveMore,
  Page,
  toItem,
} from "./plex.ts";
import type { Metadata } from "./plex.ts";
import { choose, machineId, server, serversOf, toServer } from "./server.ts";
import type { PlexServer } from "./server.ts";
import { settings } from "./settings.ts";

const note = (fields: Record<string, unknown>) =>
  Effect.gen(function* noting() {
    const log = yield* EvlogLogger;
    log.set({ plex: fields });
  });

/** The plays on the server now, as Plex reports them. */
export const sessionsNow = (account: string | undefined, known?: string) =>
  Effect.gen(function* sessions() {
    const machine = known ?? (yield* machineId(account));
    const page = yield* toServer({
      ...who(account),
      method: "GET",
      path: "/status/sessions",
      query: { includeGuids: 1 },
    }).pipe(server.as(Page));
    return (page.MediaContainer.Metadata ?? []).map((metadata): Session => ({
      device:
        metadata.Player?.title ?? metadata.Player?.product ?? "a Plex player",
      item: toItem(metadata, machine),
      position_seconds: Math.round((metadata.viewOffset ?? 0) / 1000),
      ...(metadata.Player?.product === undefined
        ? {}
        : { product: metadata.Player.product }),
      // Plex's session id, or, from a server that gives none, its reused session number.
      session:
        metadata.Session?.id ??
        `key-${metadata.sessionKey ?? metadata.ratingKey ?? ""}`,
      state: metadata.Player?.state ?? "playing",
      user: metadata.User?.title ?? "",
      user_id: metadata.User?.id ?? "",
    }));
  });

export const listSessionsLive = implement(listSessions, ({ account }) =>
  sessionsNow(account).pipe(
    Effect.tap((sessions) => note({ sessions: sessions.length })),
    Effect.map((sessions) => ({ sessions }))
  )
);

export const listLibrariesLive = implement(listLibraries, ({ account }) =>
  Effect.gen(function* libraries() {
    const answer = yield* toServer({
      ...who(account),
      method: "GET",
      path: "/library/sections",
    }).pipe(
      server.as(
        container({ Directory: Schema.optionalKey(Schema.Array(Directory)) })
      )
    );
    const found = (answer.MediaContainer.Directory ?? []).map(
      ({ key, title, type }) => ({ id: key, kind: type, title })
    );
    yield* note({ libraries: found.length });
    return { libraries: found };
  })
);

export const listLibraryItemsLive = implement(
  listLibraryItems,
  ({ account, cursor, library, limit, unwatched }) =>
    Effect.gen(function* libraryItems() {
      const machine = yield* machineId(account);
      const size = limit ?? 50;
      const start = Number(cursor ?? 0) || 0;
      const page = yield* toServer({
        ...who(account),
        method: "GET",
        params: { library },
        path: `/library/sections/{library}/all`,
        query: {
          "X-Plex-Container-Size": size,
          "X-Plex-Container-Start": start,
          includeGuids: 1,
          unwatched: unwatched === true ? 1 : undefined,
        },
      }).pipe(server.as(Page));
      const found = page.MediaContainer.Metadata ?? [];
      const total = page.MediaContainer.totalSize;
      yield* note({ library, listed: found.length });
      return {
        items: found.map((metadata) => toItem(metadata, machine)),
        next_cursor:
          found.length < size ||
          (total !== undefined && start + found.length >= total)
            ? null
            : String(start + found.length),
      };
    })
);

export const getItemLive = implement(
  getItem,
  ({ account, children_cursor, id }) =>
    Effect.gen(function* item() {
      const machine = yield* machineId(account);
      const page = yield* toServer({
        ...who(account),
        method: "GET",
        params: { id },
        path: `/library/metadata/{id}`,
        query: { includeGuids: 1 },
      }).pipe(server.as(Page));
      const metadata = page.MediaContainer.Metadata?.[0] ?? { ratingKey: id };
      const parent = metadata.type === "show" || metadata.type === "season";
      const section = childrenPage(children_cursor);
      const children = parent
        ? yield* toServer({
            ...who(account),
            method: "GET",
            params: { id },
            path: `/library/metadata/{id}/children`,
            query: section.query,
          }).pipe(server.as(Page))
        : undefined;
      const found = children === undefined ? [] : metadataOf(children);
      yield* note({ children: found.length, item: id, kind: metadata.type });
      return {
        children: found.map((child) => toItem(child, machine)),
        next_children_cursor:
          children === undefined ? null : section.next(children),
        finished:
          (metadata.viewCount ?? 0) > 0 && metadata.viewOffset === undefined,
        item: toItem(metadata, machine),
        position_seconds: Math.round((metadata.viewOffset ?? 0) / 1000),
        ...(metadata.summary === undefined
          ? {}
          : { summary: metadata.summary }),
        view_count: Math.round(metadata.viewCount ?? 0),
      };
    })
);

/** What a search gives: films and shows, and no songs or people. */
const isShown = ({ type }: Metadata) =>
  ["movie", "show", "episode", "season"].includes(type ?? "");

export const searchItemsLive = implement(
  searchItems,
  ({ account, limit = 10, query }) =>
    Effect.gen(function* search() {
      const machine = yield* machineId(account);
      const answer = yield* toServer({
        ...who(account),
        method: "GET",
        path: "/hubs/search",
        query: { limit, query },
      }).pipe(server.as(Hubs));
      const hubs = answer.MediaContainer.Hub ?? [];
      const matches = hubs.flatMap((hub) => hub.Metadata ?? []).filter(isShown);
      const more =
        matches.length > limit ||
        // A full group of what is not shown here, such as songs, hides nothing.
        mayHaveMore(hubs, limit, isShown);
      const items = matches
        .slice(0, limit)
        .map((metadata) => toItem(metadata, machine));
      yield* note({ found: items.length, more });
      return { items, more };
    })
);

/** Where plays are followed from for the server used, and what the person must do, if anything. */
const followedFrom = (
  account: string | undefined,
  used: PlexServer | undefined
) =>
  Effect.gen(function* watchHistory() {
    if (used === undefined || used.owned) {
      return { from: "server" as const };
    }
    const synced = yield* watchStateSync(account).pipe(Effect.option);
    if (Option.isNone(synced)) {
      return { from: "account" as const };
    }
    return synced.value
      ? { from: "account" as const, synced: true }
      : {
          from: "account" as const,
          note: `Turn on Sync My Watch State and Ratings in Plex's settings, so plays on "${used.name}", which is shared with this account, are followed.`,
          synced: false,
        };
  });

export const listServersLive = implement(listServers, ({ account }) =>
  Effect.gen(function* listServersHandler() {
    const log = yield* EvlogLogger;
    const servers = yield* serversOf(account);
    const { server: wanted } = yield* settings.get;
    const picked = choose(servers, wanted);
    const used = "none" in picked ? undefined : picked;
    const watchHistory = yield* followedFrom(account, used);
    log.set({
      plex: {
        followed_from: watchHistory.from,
        servers: servers.length,
        shared: servers.filter(({ owned }) => !owned).length,
      },
    });
    return {
      servers: servers.map((one) => ({ ...one, chosen: used?.id === one.id })),
      watch_history: watchHistory,
    };
  })
);

export const functionsLive = [
  listServersLive,
  listSessionsLive,
  listLibrariesLive,
  listLibraryItemsLive,
  getItemLive,
  searchItemsLive,
] as const;
