// Whether the server has a thing another service or a catalogue names. Plex's own id
// (plex://movie/5d77…) is looked up on the whole server; the server matches it from its start, so
// what it answers is compared whole. It offers no lookup by the ids of IMDb, TMDB or TVDB: a thing
// known only by those is searched by its title and taken only for having the same id. Finding
// nothing never says that it is not there: a server can hold a film it could not match to any
// catalogue, and only the server in use is looked through.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { NotPossible, providerContracts } from "watching/backend";
import type { Item } from "watching/backend";

import { watchingFailures } from "./failures.ts";
import { accountUsed, metadataOf, who } from "./paging.ts";
import { externalIds, Hubs, mayHaveMore, Page, toItem } from "./plex.ts";
import type { Metadata } from "./plex.ts";
import { server, serverFor, serversOf, toServer } from "./server.ts";
import type { PlexServer } from "./server.ts";

/** Plex's numbers for the kinds of thing a catalogue names. */
const TYPES: Partial<Record<Item["kind"], number>> = {
  episode: 4,
  movie: 1,
  show: 2,
};
const PLEX_ID = /^[0-9a-f]{24}$/u;
const MOST_FOUND = 50;

/** The server looked through, and those the account reaches besides it. */
const lookedIn = (account: string | undefined, used: PlexServer) =>
  serversOf(account).pipe(
    Effect.map((servers) => {
      const others = servers.filter(({ id }) => id !== used.id);
      const besides = others.map(({ name }) => `"${name}"`).join(", ");
      return others.length === 0
        ? `the Plex server "${used.name}"`
        : `the Plex server "${used.name}"; this account also reaches ${besides}, not looked through`;
    })
  );

export const findLive = implement(
  providerContracts("plex").find,
  ({ account, item }) =>
    watchingFailures(
      Effect.gen(function* find() {
        const log = yield* EvlogLogger;
        const type = TYPES[item.kind];
        if (type === undefined) {
          return yield* new NotPossible({
            capability: "items::find",
            reason:
              "Plex knows only films, shows and episodes by an id other services share.",
            service: "plex",
          });
        }
        const wanted = item.external_ids ?? {};
        // What no catalogue knows is still the server's own item, by its number and its title.
        const isOwn = (metadata: Metadata) =>
          item.service === "plex" &&
          metadata.ratingKey === item.id &&
          metadata.title === item.title &&
          Object.keys(externalIds(metadata)).length === 0;
        const isIt = (metadata: Metadata) =>
          metadata.type === item.kind &&
          (isOwn(metadata) ||
            Object.entries(externalIds(metadata)).some(
              ([catalogue, id]) => wanted[catalogue] === id
            ));
        const at = yield* serverFor(account);
        const { plex: plexId = "" } = wanted;
        const isKnown = PLEX_ID.test(plexId);
        const answer = (found: readonly Metadata[], more: boolean) =>
          Effect.gen(function* answering() {
            log.set({
              plex: { found: found.length, looked_up: isKnown, more },
            });
            return {
              account: yield* accountUsed(account, server),
              items: found.map((metadata) => toItem(metadata, at.id)),
              looked_in: yield* lookedIn(account, at),
              looked_up: isKnown,
              ...(more && { more: true as const }),
            };
          });

        let partial = false;
        if (isKnown) {
          const page = yield* toServer({
            ...who(account),
            method: "GET",
            path: "/library/all",
            query: {
              guid: `plex://${item.kind}/${plexId}`,
              includeGuids: 1,
              type,
            },
          }).pipe(server.as(Page));
          const rows = metadataOf(page);
          partial = rows.length < (page.MediaContainer.totalSize ?? 0);
          const found = rows.filter(isIt);
          if (found.length > 0) {
            return yield* answer(found, partial);
          }
        }
        const hubs = yield* toServer({
          ...who(account),
          method: "GET",
          path: "/hubs/search",
          query: { includeGuids: 1, limit: MOST_FOUND, query: item.title },
        }).pipe(server.as(Hubs));
        const groups = hubs.MediaContainer.Hub ?? [];
        // The limit applies to each group before the comparison by id.
        const full = mayHaveMore(
          groups,
          MOST_FOUND,
          ({ type: kind }) => kind === item.kind
        );
        const rows = groups.flatMap(({ Metadata: each = [] }) => each);
        return yield* answer(rows.filter(isIt), partial || full);
      })
    )
);
