// Dropout's public pages: its series, a series' seasons, what a season holds, and its search. Each
// reads as a visitor: nothing on them is an account's.
import { Effect, Schema } from "effect";
import type { Types } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { Item } from "watching/backend";

import {
  Card,
  itemOf,
  SearchCard,
  searchItemOf,
  SeasonCard,
  seasonIn,
  seasonItemOf,
  thing,
} from "./card.ts";
import {
  getSeries,
  listEpisodes,
  listSeries,
  searchVideos,
} from "./contracts.ts";
import { placeOf, throughCards } from "./paging.ts";
import {
  changed,
  invalid,
  matches,
  nullable,
  problem,
  readCollection,
  Standing,
  visit,
  visitor,
} from "./reading.ts";
import type { Source } from "./reading.ts";
import {
  allSeries,
  episodeFields,
  mayBeSeries,
  searchSteps,
  seasonPath,
  seasonSteps,
  seriesPath,
  seriesSteps,
} from "./site.ts";

const NO_SERIES =
  "Dropout has no series by this name. Take the last part of a series' link.";
const NO_SEASON = "Dropout has no such series, or the series no such season.";

type Found = Pick<typeof listSeries.output.Type, "items" | "left_out">;

/** What was found, and how many more web-sessions withheld. */
const answered = ({
  items,
  omitted,
}: {
  readonly items: readonly Item[];
  readonly omitted: number;
}) => {
  const found: Types.Mutable<Found> = { items };
  if (omitted > 0) {
    found.left_out = omitted;
  }
  return found;
};

const Cards = Schema.Struct({ items: Schema.Array(Card) });

export const listSeriesLive = implement(listSeries, ({ cursor }) =>
  Effect.gen(function* listingSeries() {
    const from = yield* placeOf(cursor);
    const found = yield* throughCards(
      (page) =>
        Effect.gen(function* seriesPage() {
          const { also, more } = yield* readCollection(
            visitor,
            { path: allSeries, title: "Series" },
            page
          );
          const { items } = yield* also(Cards);
          return {
            empty: false,
            more,
            things: items.map((card) => itemOf(undefined, card)),
          };
        }),
      { from, list: "series" }
    );
    return { ...answered(found), next_cursor: found.next_cursor };
  })
);

const Shows = Schema.Struct({
  shows: Schema.Array(Schema.Struct({ description: nullable })),
});

/** A page of one series, which says of itself that it is that series'. */
const readShow = (source: Omit<Source, "title">, page: number) =>
  Effect.gen(function* readingShow() {
    const read = yield* readCollection(visitor, source, page);
    const {
      shows: [show],
    } = yield* read.also(Shows);
    return show === undefined ? yield* changed() : { ...read, show };
  });

const Seasons = Schema.Struct({
  menus: Schema.Array(Schema.Record(Schema.String, nullable)),
  options: matches,
});

/** The seasons in a menu, newest last; none when one of its entries is not a season of it. */
const seasonsIn = (
  menu: Readonly<Record<string, string | null>>,
  count: number
) => {
  const seasons = new Map<number, string>();
  for (let index = 0; index < count; index += 1) {
    const number = seasonIn(menu[`link_${index}`]);
    const name = menu[`name_${index}`]?.trim() ?? "";
    if (number === undefined || name === "" || seasons.has(number)) {
      return [];
    }
    seasons.set(number, name);
  }
  return [...seasons]
    .map(([number, name]) => ({ name, number }))
    .toSorted((one, other) => one.number - other.number);
};

export const getSeriesLive = implement(getSeries, ({ series: slug }) =>
  Effect.gen(function* gettingSeries() {
    if (!mayBeSeries(slug)) {
      return yield* problem("not_found", NO_SERIES);
    }
    const path = seriesPath(slug);
    const { also, show, title } = yield* readShow(
      { also: seriesSteps(slug), missing: NO_SERIES, path },
      1
    );
    const { menus, options } = yield* also(Seasons);
    // Every series has one menu, one of a single season too.
    const [menu] = menus;
    const seasons =
      menu === undefined || menus.length > 1
        ? []
        : seasonsIn(menu, options.length);
    if (seasons.length === 0) {
      return yield* changed();
    }
    const log = yield* EvlogLogger;
    log.set({ dropout: { count: seasons.length, list: "seasons" } });
    const found: Types.Mutable<typeof getSeries.output.Type> = {
      seasons: seasons.map(({ name, number }) => {
        const at = seasonPath(slug, number);
        return {
          ...thing(undefined, {
            id: at,
            kind: "season",
            path: at,
            title: name,
          }),
          show: { season: number, title },
        };
      }),
      series: thing(undefined, { id: path, kind: "show", path, title }),
    };
    const description = show.description?.trim() ?? "";
    if (description !== "") {
      found.description = description;
    }
    return found;
  })
);

const Season = Schema.Struct({
  items: Schema.Array(SeasonCard),
  menus: Schema.Array(Schema.Struct({ shown: nullable })),
});

export const listEpisodesLive = implement(
  listEpisodes,
  ({ cursor, season, series: slug }) =>
    Effect.gen(function* listingEpisodes() {
      if (!mayBeSeries(slug)) {
        return yield* problem("not_found", NO_SEASON);
      }
      const from = yield* placeOf(cursor);
      const source = {
        also: seasonSteps(slug, season),
        cardFields: episodeFields(slug),
        missing: NO_SEASON,
        path: seasonPath(slug, season),
      };
      const found = yield* throughCards(
        (page) =>
          Effect.gen(function* seasonPage() {
            const { also, more, title } = yield* readShow(source, page);
            const { items, menus } = yield* also(Season);
            // The page's one menu stands on the season asked for.
            if (
              menus.length !== 1 ||
              menus.some(({ shown }) => shown === null)
            ) {
              return yield* changed();
            }
            return {
              empty: false,
              more,
              things: items.map((card) =>
                seasonItemOf(card, { season, slug, title })
              ),
            };
          }),
        { from, list: "episodes" }
      );
      return { ...answered(found), next_cursor: found.next_cursor };
    })
);

const Results = Schema.Struct({ items: Schema.Array(SearchCard) });
const SearchPage = Schema.Struct({
  grids: matches,
  page: Schema.Struct({
    ...Standing.fields,
    index: nullable,
    none: nullable,
    said: nullable,
  }),
  viewers: matches,
});

export const searchVideosLive = implement(searchVideos, ({ cursor, query }) =>
  Effect.gen(function* searching() {
    if (cursor !== undefined) {
      return yield* invalid();
    }
    const from = yield* placeOf();
    const found = yield* throughCards(
      () =>
        Effect.gen(function* searchPage() {
          const { also, answer } = yield* visit(
            visitor,
            searchSteps(query),
            SearchPage
          );
          const { grids, page } = answer;
          const { items } = yield* also(Results);
          const none =
            page.none !== null && /\bno results for\b/iu.test(page.said ?? "");
          // Results in one list, or the page's word that there are none: never both, or neither.
          const clear = none
            ? items.length === 0
            : page.none === null && grids.length === 1;
          if (page.index === null || !clear) {
            return yield* changed();
          }
          return {
            empty: none,
            more: false,
            things: items.map(searchItemOf),
          };
        }),
      { from, list: "search" }
    );
    return { ...answered(found), next_cursor: null };
  })
);

export const catalogueLive = [
  listSeriesLive,
  getSeriesLive,
  listEpisodesLive,
  searchVideosLive,
] as const;
