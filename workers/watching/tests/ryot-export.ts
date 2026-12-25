// A made-up Ryot export, as archives/ryot.sql writes one: two films, a show of two episodes, a
// book, plays with a repeat, a rewatch and one left half way, a rating and three lists.
const thing = (id: string, lot: string, identifier: string, title: string) => ({
  thing: {
    id,
    identifier,
    lot,
    minutes: lot === "movie" ? 100 : null,
    published: "2001-02-03",
    source: lot === "book" ? "openlibrary" : "tmdb",
    title,
    tvdb: null,
  },
});

export const seen = (
  id: string,
  of: string,
  finished: string | null,
  more: {
    readonly episode?: number;
    readonly providers?: readonly string[];
    readonly season?: number;
    readonly started?: string;
    readonly state?: string;
  } = {}
) => ({
  seen: {
    episode: null,
    finished,
    id,
    percent: finished === null ? 25 : 100,
    providers: ["Trakt"],
    season: null,
    started: null,
    state: finished === null ? "in_progress" : "completed",
    thing: of,
    updated: finished ?? "2026-03-01T21:00:00+00:00",
    ...more,
  },
});

const member = (collection: string, of: string) => ({
  member: { added: "2025-01-01T10:00:00.5+00:00", collection, thing: of },
});

export const exportLines = [
  { users: 1 },
  thing("met_a", "movie", "11", "The Paper Lighthouse"),
  thing("met_b", "movie", "12", "Amber Tides"),
  thing("met_c", "show", "13", "Harbour Nine"),
  thing("met_d", "book", "OL1", "A Book"),
  ...[1, 2].map((episode) => ({
    episode: {
      episode,
      id: `90${episode}`,
      minutes: 40,
      name: `Part ${episode}`,
      published: "2002-01-01",
      season: 1,
      thing: "met_c",
    },
  })),
  seen("see_1", "met_a", "2024-05-01T20:00:00+00:00"),
  // The same film a year later: a play of its own.
  seen("see_2", "met_a", "2025-05-01T20:00:00+00:00"),
  // Noted a second time ten minutes later: nobody watches a film in ten minutes.
  seen("see_3", "met_a", "2025-05-01T20:10:00+00:00"),
  seen("see_4", "met_b", null, { providers: ["Plex"] }),
  seen("see_5", "met_c", "2026-02-01T20:00:00+00:00", {
    episode: 1,
    providers: ["Plex"],
    season: 1,
    started: "2026-02-01T19:20:00+00:00",
  }),
  seen("see_6", "met_c", "2026-02-01T20:45:00+00:00", {
    episode: 2,
    season: 1,
  }),
  // An episode Ryot kept no details of.
  seen("see_7", "met_c", "2026-02-02T20:45:00+00:00", {
    episode: 3,
    season: 1,
  }),
  seen("see_8", "met_d", "2026-02-03T20:00:00+00:00"),
  {
    review: {
      episode: 2,
      id: "rev_1",
      posted: "2026-02-04T08:00:00+00:00",
      rating: 70,
      season: 1,
      text: false,
      thing: "met_c",
    },
  },
  { collection: { description: null, id: "col_1", name: "Watchlist" } },
  { collection: { description: "Seaside", id: "col_2", name: "By the sea" } },
  { collection: { description: null, id: "col_3", name: "Completed" } },
  { collection: { description: null, id: "col_4", name: "Empty" } },
  member("col_1", "met_b"),
  member("col_1", "met_c"),
  member("col_2", "met_a"),
  member("col_3", "met_a"),
];

export const exported = (lines: readonly object[] = exportLines) =>
  lines.map((line) => JSON.stringify(line)).join("\n");
