import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";
import type { Pages } from "web-sessions/testing";

import {
  getSeries,
  listEpisodes,
  listSeries,
  ServiceFailed,
  watchingListItems,
} from "../src/contracts.ts";
import { browse, dropout, myList, storefront } from "../src/site.ts";
import {
  browsePage,
  episodeCard,
  extraCard,
  gridOf,
  moreLink,
  seasonMenu,
  seriesCard,
  seriesPage,
  showPage,
  toBrowse,
} from "./public-pages.ts";
import { card, grid, open } from "./storefront.ts";

type Opened = Awaited<ReturnType<typeof open>>;

/** Opens the site, runs `use`, and closes it again. */
const on = async (pages: Pages, use: (h: Opened) => Promise<void>) => {
  const h = await open(pages);
  try {
    await use(h);
  } finally {
    await h.close();
  }
};

const failureOf = (result: { _tag: string; failure?: unknown }) => {
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceFailed
  );
  return result.failure;
};

const SLUG = "sample-show";
const SEASON = `/${SLUG}/season:3`;
const videoAt = (name: string) => `${SEASON}/videos/${name}`;
const cards =
  episodeCard(1, "One", videoAt("one")) +
  extraCard("Behind One", videoAt("behind-one")) +
  episodeCard(2, "Two", videoAt("two"));
const menu = seasonMenu(SLUG, [3, 2, 1]);
const show = (given: Partial<Parameters<typeof showPage>[1]> = {}) =>
  showPage(SLUG, { cards, menu, ...given });
const season = { season: 3, series: SLUG };

test("the series are read as a visitor, page after page, and name no account", async () => {
  await on(
    {
      "/series": ({ query }) =>
        query.page === "2"
          ? seriesPage(seriesCard("Last", "last"))
          : seriesPage(
              seriesCard("First", "first") + seriesCard("Second", "second"),
              { more: moreLink("/series?page=2") }
            ),
    },
    async (h) => {
      const first = await h.run(call(listSeries, {}));
      assert.ok(first._tag === "Success");
      assert.deepEqual(first.success, {
        items: [
          {
            id: "/first",
            kind: "show",
            plays_in: "Dropout",
            service: "dropout",
            title: "First",
            url: `${storefront}/first`,
          },
          {
            id: "/second",
            kind: "show",
            plays_in: "Dropout",
            service: "dropout",
            title: "Second",
            url: `${storefront}/second`,
          },
        ],
        next_cursor: "2:0",
      });
      const last = await h.run(call(listSeries, { cursor: "2:0" }));
      assert.ok(last._tag === "Success");
      assert.deepEqual(
        last.success.items.map(({ title }) => title),
        ["Last"]
      );
      assert.equal(last.success.next_cursor, null);
      assert.deepEqual(
        h.seen.map(({ account, path, query }) => [account, path, query.page]),
        [
          [undefined, "/series", undefined],
          [undefined, "/series", "2"],
        ]
      );
    }
  );
});

test("a series has its title, what it says of itself, and its seasons with the newest last", async () => {
  await on({ [`/${SLUG}`]: show() }, async (h) => {
    const result = await h.run(call(getSeries, { series: SLUG }));
    assert.ok(result._tag === "Success");
    const { description, seasons, series } = result.success;
    assert.equal(description, "A show about samples.");
    assert.deepEqual(series, {
      id: `/${SLUG}`,
      kind: "show",
      plays_in: "Dropout",
      service: "dropout",
      title: "Sample Show",
      url: `${storefront}/${SLUG}`,
    });
    assert.deepEqual(
      seasons.map(({ kind, show: of, title, url }) => [kind, title, url, of]),
      [1, 2, 3].map((number) => [
        "season",
        `Season ${number}`,
        `${storefront}/${SLUG}/season:${number}`,
        { season: number, title: "Sample Show" },
      ])
    );
  });
});

test.each([
  ["no menu", ""],
  ["two menus", menu + menu],
  ["an empty menu", seasonMenu(SLUG, [])],
  ["a season twice", seasonMenu(SLUG, [3, 3])],
  ["another series' season", seasonMenu("other-show", [3, 2, 1])],
  [
    "an entry that is no season",
    menu.replace("</select>", "<option>All</option></select>"),
  ],
])("%s is not a list of seasons", async (_what, given) => {
  await on({ [`/${SLUG}`]: show({ menu: given }) }, async (h) => {
    const result = await h.run(call(getSeries, { series: SLUG }));
    assert.equal(failureOf(result).code, "unexpected");
  });
});

test("a season's videos keep the page's order, and only episodes have a number", async () => {
  await on(
    {
      [SEASON]: ({ query }) =>
        query.page === "2"
          ? show({ cards: episodeCard(3, "Three", videoAt("three")) })
          : show({ more: moreLink(`${SEASON}?html=1&page=2`) }),
    },
    async (h) => {
      const result = await h.run(call(listEpisodes, season));
      assert.ok(result._tag === "Success");
      const title = "Sample Show";
      assert.deepEqual(
        result.success.items.map((item) => [item.title, item.kind, item.show]),
        [
          ["One", "episode", { episode: 1, season: 3, title }],
          ["Behind One", "video", undefined],
          ["Two", "episode", { episode: 2, season: 3, title }],
        ]
      );
      assert.equal(
        result.success.items[0]?.url,
        `${storefront}${videoAt("one")}`
      );
      assert.equal(result.success.items[0]?.id, "/videos/one");
      assert.equal(result.success.left_out, undefined);
      const { next_cursor } = result.success;
      assert.ok(next_cursor !== null);
      const more = await h.run(
        call(listEpisodes, { ...season, cursor: next_cursor })
      );
      assert.ok(more._tag === "Success");
      assert.equal(more.success.items[0]?.show?.episode, 3);
      assert.equal(more.success.next_cursor, null);
    }
  );
});

test("a series or season Dropout sends to Browse instead is not found", async () => {
  await on(
    {
      [SEASON]: toBrowse,
      [`/${SLUG}`]: toBrowse,
      [browse]: browsePage,
    },
    async (h) => {
      const one = await h.run(call(getSeries, { series: SLUG }));
      const episodes = await h.run(call(listEpisodes, season));
      for (const result of [one, episodes]) {
        assert.equal(failureOf(result).code, "not_found");
      }
    }
  );
});

test("Browse in place of the series themselves is a page that changed", async () => {
  await on({ "/series": toBrowse, [browse]: browsePage }, async (h) => {
    const result = await h.run(call(listSeries, {}));
    assert.equal(failureOf(result).code, "unexpected");
  });
});

test.each(["login", "my-list", "browse", "search"])(
  "the site's own page %s is no series, and is not opened",
  async (series) => {
    await on({}, async (h) => {
      const one = await h.run(call(getSeries, { series }));
      const episodes = await h.run(call(listEpisodes, { season: 1, series }));
      assert.equal(failureOf(one).code, "not_found");
      assert.equal(failureOf(episodes).code, "not_found");
      assert.deepEqual(h.seen, []);
    });
  }
);

test("the site lets a run go no deeper than a season", async () => {
  await on({ [videoAt("one")]: show() }, async (h) => {
    const result = await h.run(
      dropout.run({
        guest: true,
        intent: "read",
        steps: [{ do: "go", path: videoAt("one") }],
      })
    );
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "NotAllowed");
    assert.deepEqual(h.seen, []);
  });
});

/** What can be wrong with any page of cards: each made of the whole page. */
const BROKEN = [
  ["no heading", (html: string) => html.replace(/<h1.*?<\/h1>/u, "")],
  [
    "two headings",
    (html: string) =>
      html.replace("<h1", '<h2 class="collection-title">More</h2><h1'),
  ],
  ["no grid", (html: string) => html.replace(/<section.*<\/section>/u, "")],
  [
    "two grids",
    (html: string) =>
      html.replace("<footer", `${gridOf(seriesCard("X", "x"))}<footer`),
  ],
  [
    "no cards",
    (html: string) =>
      html.replace(/(?<list><ul[^>]*>).*<\/ul>/u, "$<list></ul>"),
  ],
  ["no footer", (html: string) => html.replace(/<footer.*<\/footer>/u, "")],
  [
    "a card without a link",
    (html: string) => html.replace(/<a class="browse-item-link".*?<\/a>/u, ""),
  ],
  [
    "a card without a title",
    (html: string) => html.replace(/<strong>.*?<\/strong>/u, ""),
  ],
  [
    "a card that leads off the site",
    (html: string) =>
      html.replace(
        /(?<link>browse-item-link" href=")[^"]*/u,
        "$<link>//elsewhere.invalid/x"
      ),
  ],
  [
    "a link to more of something else",
    (html: string) =>
      html.replace("</section>", `${moreLink("/other?page=2")}</section>`),
  ],
  [
    "a link to more that skips a page",
    (html: string) =>
      html.replace("</section>", `${moreLink("/series?page=3")}</section>`),
  ],
] as const;

test.each(BROKEN)("a page with %s is not read", async (_what, breaking) => {
  await on(
    {
      "/series": breaking(seriesPage(seriesCard("First", "first"))),
      [SEASON]: breaking(show()),
    },
    async (h) => {
      const series = await h.run(call(listSeries, {}));
      const episodes = await h.run(call(listEpisodes, season));
      for (const result of [series, episodes]) {
        assert.equal(failureOf(result).code, "unexpected");
      }
    }
  );
});

test.each([
  ["another season", show({ menu: seasonMenu(SLUG, [3, 2, 1], 1) })],
  ["no menu", show({ menu: "" })],
  ["two menus", show({ menu: menu + menu })],
  [
    "an episode of another season",
    show({
      cards: episodeCard(1, "One", `/${SLUG}/season:1/videos/one`),
    }),
  ],
  [
    "an episode of another series",
    show({
      cards: episodeCard(1, "One", "/other-show/season:3/videos/one"),
    }),
  ],
  [
    "an episode with a second link, to another series first",
    show({
      cards: episodeCard(1, "One", videoAt("one")).replace(
        "<a class=",
        '<a class="browse-item-link" href="/other-show/season:3/videos/one"></a><a class='
      ),
    }),
  ],
  [
    "a video without a label",
    show({ cards: cards.replace(/<span class="media-i.*?<\/span>/u, "") }),
  ],
  [
    "an episode whose label cannot be read",
    show({ cards: cards.replace("Episode 2", "Ep. 2") }),
  ],
  ["another series", showPage("other-show", { cards, menu })],
])("a page that shows %s is not the season asked for", async (_what, html) => {
  await on({ [SEASON]: html }, async (h) => {
    const result = await h.run(call(listEpisodes, season));
    assert.equal(failureOf(result).code, "unexpected");
  });
});

// web-sessions withholds a link's part of 32 characters or more that mixes letters and digits in
// one word: it cannot tell it from a credential.
const LONG = "a-long-running-series-about-4x4-cars";
const longAt = `/${LONG}/season:2`;

test("a series whose long name is withheld is read by the name the caller gives", async () => {
  const other = "another-long-running-series-of-4x4";
  const html = showPage(LONG, {
    cards:
      episodeCard(1, "One", `${longAt}/videos/one`) +
      episodeCard(2, "Elsewhere", `/${other}/season:2/videos/two`) +
      episodeCard(
        3,
        "Hidden",
        `${longAt}/videos/a-very-long-name-for-an-episode-on-4x4`
      ),
    menu: seasonMenu(LONG, [2, 1]),
    more: moreLink(`${longAt}?page=2`),
  });
  await on({ [`/${LONG}`]: html, [longAt]: html }, async (h) => {
    const episodes = await h.run(
      call(listEpisodes, { season: 2, series: LONG })
    );
    assert.ok(episodes._tag === "Success");
    assert.deepEqual(
      episodes.success.items.map(({ url }) => url),
      [`${storefront}${longAt}/videos/one`]
    );
    assert.equal(episodes.success.left_out, 2);
    assert.equal(episodes.success.next_cursor, "2:0");
  });
  await on(
    { [`/${LONG}`]: html.replace(/<a class="js-load.*?<\/a>/u, "") },
    async (h) => {
      const one = await h.run(call(getSeries, { series: LONG }));
      assert.ok(one._tag === "Success");
      assert.deepEqual(
        one.success.seasons.map(({ url }) => url),
        [1, 2].map((number) => `${storefront}/${LONG}/season:${number}`)
      );
    }
  );
});

test("a long name of whole words and numbers is listed like any other", async () => {
  const name = "dimension-20-the-complete-series";
  await on(
    { "/series": seriesPage(seriesCard("Dimension 20", name)) },
    async (h) => {
      const result = await h.run(call(listSeries, {}));
      assert.ok(result._tag === "Success");
      assert.deepEqual(
        result.success.items.map(({ url }) => url),
        [`${storefront}/${name}`]
      );
      assert.equal(result.success.left_out, undefined);
    }
  );
});

test("the list of series says how many it had to leave out", async () => {
  await on(
    {
      "/series": seriesPage(
        seriesCard("Long", LONG) + seriesCard("First", "first")
      ),
    },
    async (h) => {
      const result = await h.run(call(listSeries, {}));
      assert.ok(result._tag === "Success");
      assert.deepEqual(
        result.success.items.map(({ title }) => title),
        ["First"]
      );
      assert.equal(result.success.left_out, 1);
    }
  );
});

test("a cursor of another kind never reaches a page", async () => {
  await on({}, async (h) => {
    const series = await h.run(call(listSeries, { cursor: "next" }));
    const episodes = await h.run(
      call(listEpisodes, { ...season, cursor: "0:0" })
    );
    assert.equal(failureOf(series).code, "refused");
    assert.equal(failureOf(episodes).code, "refused");
    assert.deepEqual(h.seen, []);
  });
});

test("a saved episode's link through its season is read from My List", async () => {
  await on(
    { [myList]: grid("My List", card("One", videoAt("one"), "video")) },
    async (h) => {
      const result = await h.run(call(watchingListItems, { list: "my-list" }));
      assert.ok(result._tag === "Success");
      assert.equal(
        result.success.entries[0]?.item.url,
        `${storefront}${videoAt("one")}`
      );
    }
  );
});
