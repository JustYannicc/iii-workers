// The account's own watch history at plex.tv (Discover's "My Watch History"): where the person's
// Plex plays come from on a server shared with them, whose sessions and history are its owner's.
// plex.tv keeps it only while "Sync My Watch State and Ratings" is on. Its API is Plex Web's own
// and undocumented: every query the worker sends it is in this file, and an answer of another
// shape is a failure that names the query, never an empty history.
import { ServiceRefused, UnexpectedAnswer } from "connect/service";
import { Effect, Option, Schema } from "effect";
import { Instant } from "watching/backend";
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
  // One that does not read is an answer of another shape: every reader goes by it.
  date: Instant,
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
        ? "plex.tv refused the watch history query (GetWatchHistoryHub)"
        : "plex.tv answered the watch history query (GetWatchHistoryHub) in a shape this worker does not know",
    service: community.id,
  });
};

/** One page of the account's watch history, newest first, after `cursor` when given. */
const historyPage = (
  account: string | undefined,
  uuid: string,
  cursor: string | undefined,
  size: number
) =>
  community
    .send({
      account,
      body: {
        operationName: "GetWatchHistoryHub",
        query: WATCH_HISTORY_QUERY,
        variables:
          cursor === undefined
            ? { first: size, uuid }
            : { after: cursor, first: size, uuid },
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

/** Refuses while plex.tv keeps no history for the account, which it would answer as an empty one. */
const mustSync = (account: string | undefined) =>
  Effect.flatMap(watchStateSync(account), (synced) =>
    synced
      ? Effect.void
      : Effect.fail(
          new ServiceRefused({
            reason:
              "Plex keeps no watch history for this account: turn on Sync My Watch State and Ratings in Plex's settings, and plays on a server shared with it are followed from then on",
            service: plexTv.id,
            status: 409,
          })
        )
  );

/** Where plex.tv's next page starts; one it says is there and does not name is no end of the history. */
const nextPage = (cursor: string | null) =>
  cursor === null
    ? Effect.fail(
        new UnexpectedAnswer({
          reason:
            "plex.tv said that the watch history (GetWatchHistoryHub) goes on, and not where",
          service: community.id,
        })
      )
    : Effect.succeed(cursor);

/** The plays of one page at or after `since`, and where the next page starts, null after the last. */
const playsOf = (
  account: string | undefined,
  uuid: string,
  {
    cursor,
    since,
    size = PAGE,
  }: {
    readonly cursor: string | undefined;
    readonly since: string | undefined;
    readonly size?: number;
  }
) =>
  Effect.gen(function* freshOnes() {
    const { nodes, pageInfo } = yield* historyPage(account, uuid, cursor, size);
    const from =
      since === undefined ? Number.NEGATIVE_INFINITY : Date.parse(since);
    const isFresh = ({ date }: Entry) => Date.parse(date) >= from;
    // Newest first: a page that ends before `since`, or holds nothing, is the last.
    const oldest = nodes.at(-1);
    const goesOn =
      pageInfo.hasNextPage && oldest !== undefined && isFresh(oldest);
    const plays = nodes.filter(isFresh).map(playOf);
    return {
      next_cursor: goesOn ? yield* nextPage(pageInfo.endCursor) : null,
      plays,
    };
  });

/** One page of the account's plays, newest first, for watching::history::import. */
export const accountPlaysPage = (
  account: string | undefined,
  page: {
    readonly cursor: string | undefined;
    readonly limit: number;
    readonly since: string | undefined;
  }
) =>
  Effect.gen(function* playsPage() {
    // Asked for every page: it can be switched off between two calls, and then reads as the end.
    yield* mustSync(account);
    const uuid = yield* uuidOf(account);
    return yield* playsOf(account, uuid, {
      cursor: page.cursor,
      since: page.since,
      size: Math.min(page.limit, PAGE),
    });
  });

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
    yield* mustSync(account);
    const uuid = yield* uuidOf(account);
    const found: Play[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < pages; page += 1) {
      const read = yield* playsOf(account, uuid, { cursor, since });
      found.push(...read.plays);
      if (read.next_cursor === null) {
        return { more: false, plays: found };
      }
      cursor = read.next_cursor;
    }
    return { more: true, plays: found };
  });
