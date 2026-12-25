// The account's own watch history at plex.tv (Discover's "My Watch History"): where the person's
// Plex plays come from on a server shared with them, whose sessions and history are its owner's.
// plex.tv keeps it only while "Sync My Watch State and Ratings" is on. Its API is Plex Web's own
// and undocumented: every query the worker sends it is in this file, and an answer of another
// shape is a failure that names the query, never an empty history.
import { ServiceRefused, UnexpectedAnswer } from "connect/service";
import { Effect, Option, Schema } from "effect";
import type { Play } from "watching/backend";

import { toDiscoverItem } from "./plex.ts";
import type { Metadata } from "./plex.ts";
import { community, plexTv } from "./service.ts";

/** What Plex Web asks for the account's watch history, newest first, a page at a time. */
export const WATCH_HISTORY_QUERY =
  'query GetWatchHistoryHub($uuid: ID = "", $first: PaginationInt!, $after: String) { user(id: $uuid) { watchHistory(first: $first, after: $after) { nodes { id date metadataItem { id title type year index parent { index title } grandparent { title } } } pageInfo { hasNextPage endCursor } } } }';

/** Entries a page holds: Plex Web asks for 100 at most. */
const PAGE = 100;

export const Sync = Schema.Struct({ consent: Schema.Boolean });
export const User = Schema.Struct({ uuid: Schema.String });

const Watched = Schema.Struct({
  date: Schema.String,
  id: Schema.String,
  metadataItem: Schema.Struct({
    grandparent: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          title: Schema.optionalKey(Schema.NullOr(Schema.String)),
        })
      )
    ),
    id: Schema.String,
    index: Schema.optionalKey(Schema.NullOr(Schema.Int)),
    parent: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({ index: Schema.optionalKey(Schema.NullOr(Schema.Int)) })
      )
    ),
    title: Schema.String,
    type: Schema.String,
    year: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  }),
});
type Entry = typeof Watched.Type;

const HistoryPage = Schema.Struct({
  data: Schema.Struct({
    user: Schema.Struct({
      watchHistory: Schema.Struct({
        nodes: Schema.Array(Watched),
        pageInfo: Schema.Struct({
          endCursor: Schema.NullOr(Schema.String),
          hasNextPage: Schema.Boolean,
        }),
      }),
    }),
  }),
});

const GraphErrors = Schema.Struct({
  errors: Schema.Array(
    Schema.Struct({
      extensions: Schema.optionalKey(
        Schema.Struct({
          code: Schema.optionalKey(Schema.String),
          retryAfter: Schema.optionalKey(Schema.Finite),
        })
      ),
      message: Schema.String,
    })
  ),
});

const pageOf = Schema.decodeUnknownOption(HistoryPage);
const errorsOf = Schema.decodeUnknownOption(GraphErrors);

/** Whether plex.tv keeps the account's watch state and history ("Sync My Watch State and Ratings"). */
export const watchStateSync = (account: string | undefined) =>
  plexTv
    .send({ account, method: "GET", path: "/api/v2/user/view_state_sync" })
    .pipe(
      plexTv.as(Sync),
      Effect.map(({ consent }) => consent)
    );

/** The account's id at plex.tv, which the history query names. */
const uuidOf = (account: string | undefined) =>
  plexTv.send({ account, method: "GET", path: "/api/v2/user" }).pipe(
    plexTv.as(User),
    Effect.map(({ uuid }) => uuid)
  );

/** What a history answer that is not a page means: plex.tv asking to wait, or a shape not known. */
const notAPage = (errors: (typeof GraphErrors.Type)["errors"]) => {
  const limited = errors.find(
    ({ extensions }) => extensions?.code === "RATE_LIMITED"
  );
  if (limited !== undefined) {
    return new ServiceRefused({
      reason: `plex.tv asks to wait ${limited.extensions?.retryAfter ?? 60} seconds before reading the watch history again`,
      service: community.id,
      status: 429,
    });
  }
  return new UnexpectedAnswer({
    reason:
      errors.length > 0
        ? `plex.tv refused the watch history query (GetWatchHistoryHub): ${errors.map(({ message }) => message).join("; ")}`
        : "plex.tv answered the watch history query (GetWatchHistoryHub) in a shape this worker does not know",
    service: community.id,
  });
};

/** One page of the account's watch history, newest first, after `cursor` when given. */
export const historyPage = (
  account: string | undefined,
  uuid: string,
  cursor: string | undefined
) =>
  community
    .send({
      account,
      body: {
        operationName: "GetWatchHistoryHub",
        query: WATCH_HISTORY_QUERY,
        variables:
          cursor === undefined
            ? { first: PAGE, uuid }
            : { after: cursor, first: PAGE, uuid },
      },
      method: "POST",
      path: "/api",
      reads: true,
    })
    .pipe(
      Effect.flatMap((body) => {
        const page = pageOf(body);
        return Option.isSome(page)
          ? Effect.succeed(page.value.data.user.watchHistory)
          : Effect.fail(
              notAPage(Option.getOrUndefined(errorsOf(body))?.errors ?? [])
            );
      })
    );

/** Metadata as it is put together from a history entry. */
type Building = { -readonly [K in keyof Metadata]: Metadata[K] };
/** Which episode of which show, as it is put together from a history entry. */
type Episode = {
  -readonly [K in keyof NonNullable<Play["item"]["show"]>]: NonNullable<
    Play["item"]["show"]
  >[K];
};

/** An episode's show, season and number, as far as plex.tv said them. */
const episodeOf = (
  title: string,
  season: number | undefined,
  index: number | undefined
) => {
  const show: Episode = { title };
  if (season !== undefined) {
    show.season = season;
  }
  if (index !== undefined) {
    show.episode = index;
  }
  return show;
};

/** A watch history entry as a finished play of the account's own, kept under plex.tv's id. */
export const playOf = (entry: Entry): Play => {
  const { metadataItem: item } = entry;
  const type = item.type.toLowerCase();
  // Built step by step: what plex.tv left out stays out.
  const metadata: Building = {
    // Its id is Plex's own catalogue's, which a server's copy names too.
    guid: `plex://${type}/${item.id}`,
    ratingKey: item.id,
    title: item.title,
    type,
  };
  if (item.year !== undefined && item.year !== null) {
    metadata.year = item.year;
  }
  const found = toDiscoverItem(metadata);
  const show = item.grandparent?.title ?? undefined;
  const withShow =
    type === "episode" && show !== undefined
      ? {
          ...found,
          show: episodeOf(
            show,
            item.parent?.index ?? undefined,
            item.index ?? undefined
          ),
        }
      : found;
  return {
    at: entry.date,
    finished: true,
    item: withShow,
    key: `account-history:${entry.id}`,
    started_at: entry.date,
  };
};

/**
 * The account's plays since `since`, newest first, at most `pages` pages: what the history holds,
 * and whether there was more than that. The account must have watch state syncing on.
 */
export const accountPlaysSince = (
  account: string | undefined,
  since: string,
  pages: number
) =>
  Effect.gen(function* plays() {
    if (!(yield* watchStateSync(account))) {
      return yield* new ServiceRefused({
        reason:
          "Plex keeps no watch history for this account: turn on Sync My Watch State and Ratings in Plex's settings, and plays on a server shared with it are followed from then on",
        service: plexTv.id,
        status: 409,
      });
    }
    const uuid = yield* uuidOf(account);
    const from = Date.parse(since);
    const found: Play[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < pages; page += 1) {
      const { nodes, pageInfo } = yield* historyPage(account, uuid, cursor);
      const fresh = nodes.filter(({ date }) => Date.parse(date) >= from);
      found.push(...fresh.map(playOf));
      if (
        fresh.length < nodes.length ||
        !pageInfo.hasNextPage ||
        pageInfo.endCursor === null
      ) {
        return { more: false, plays: found };
      }
      cursor = pageInfo.endCursor;
    }
    return { more: true, plays: found };
  });
