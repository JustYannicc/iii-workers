// The server's history of finished plays, for the users the settings follow: read by the
// follower and by watching::history::import alike. A viewer is the server and the user together,
// since every server's owner is user 1.
import { Effect, Schema } from "effect";
import type { Play } from "watching/backend";

import { metadataOf, nextOf, paging, who } from "./paging.ts";
import { container, iso, Page, toItem } from "./plex.ts";
import { machineId, server, toServer } from "./server.ts";
import { settings } from "./settings.ts";

/** A Plex user on one server: user ids repeat across servers (every owner is 1). */
export const viewerOf = (machine: string, userId: string) =>
  `${machine}:${userId}`;

const Accounts = container({
  Account: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.Finite,
        name: Schema.optionalKey(Schema.String),
      })
    )
  ),
});

/**
 * The Plex user ids the settings follow: ids as given, names looked up in the server's accounts,
 * the server's owner (1) when none are given. History entries carry only the id.
 */
export const followedIds = (
  account: string | undefined,
  users: readonly string[]
) =>
  Effect.gen(function* followed() {
    if (users.length === 0) {
      return ["1"];
    }
    const ids = users.filter((user) => /^[0-9]+$/u.test(user));
    if (ids.length === users.length) {
      return ids;
    }
    const known = yield* toServer({
      ...who(account),
      method: "GET",
      path: "/accounts",
    }).pipe(server.as(Accounts));
    const named = (known.MediaContainer.Account ?? [])
      .filter(({ name }) => name !== undefined && users.includes(name))
      .map(({ id }) => String(id));
    return [...ids, ...named];
  });

/** The server's history of finished plays, for whose plays the settings follow. */
export const historyPage = (
  account: string | undefined,
  start: number,
  size: number,
  since?: string,
  known?: { readonly machine: string; readonly viewers: readonly string[] }
) =>
  Effect.gen(function* history() {
    const { users } = yield* settings.get;
    const machine = known?.machine ?? (yield* machineId(account));
    const viewers = known?.viewers ?? (yield* followedIds(account, users));
    const query = {
      ...paging(start, size),
      sort: "viewedAt:desc",
      ...(viewers.length === 1 ? { accountID: viewers[0] } : {}),
      ...(since === undefined
        ? {}
        : { "viewedAt>": Math.floor(Date.parse(since) / 1000) - 1 }),
    };
    const page = yield* toServer({
      ...who(account),
      method: "GET",
      path: "/status/sessions/history/all",
      query,
    }).pipe(server.as(Page));
    const found = metadataOf(page);
    const theirs = found.filter((metadata) =>
      viewers.includes(String(metadata.accountID ?? "1"))
    );
    const plays: Play[] = theirs
      .filter(
        (metadata) =>
          metadata.viewedAt !== undefined && metadata.ratingKey !== undefined
      )
      .map((metadata) => ({
        at: iso(metadata.viewedAt) ?? "",
        finished: true,
        item: toItem(metadata, machine),
        key: `history:${metadata.historyKey ?? `${metadata.ratingKey}@${metadata.viewedAt}`}`,
        viewer: viewerOf(machine, String(metadata.accountID ?? "1")),
      }));
    return {
      next_cursor: nextOf(
        start,
        found.length,
        size,
        page.MediaContainer.totalSize
      ),
      plays,
      // Without a time or an item there is no play to keep.
      skipped: theirs.length - plays.length,
    };
  });
