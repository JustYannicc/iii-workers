import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { searchVideos, ServiceFailed } from "../src/contracts.ts";
import { dropout, searchSteps, storefront } from "../src/site.ts";
import { foundCard, foundList, noneFound, searchPage } from "./public-pages.ts";
import { open } from "./storefront.ts";

const found = foundList(
  foundCard("series", { href: `${storefront}/first`, short: "First" }) +
    foundCard("video", {
      full: "A Long Title",
      href: "/videos/long-title",
      short: "A Lo…",
    })
);

/** What a search answers when the page has drawn `drawn`. */
const searched = async (
  drawn: string,
  { query = "first", ...rest }: Partial<typeof searchVideos.input.Type> = {}
) => {
  const h = await open({
    "/search": searchPage(drawn),
  });
  try {
    const result = await h.run(call(searchVideos, { ...rest, query }));
    return { events: h.events, result, seen: h.seen };
  } finally {
    await h.close();
  }
};

type Result = Awaited<ReturnType<typeof searched>>["result"];
const codeOf = (result: Result) => {
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceFailed
  );
  return result.failure.code;
};

test("a search gives series and videos in the page's order, with their whole titles", async () => {
  const { result, seen } = await searched(found);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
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
        id: "/videos/long-title",
        kind: "video",
        plays_in: "Dropout",
        service: "dropout",
        title: "A Long Title",
        url: `${storefront}/videos/long-title`,
      },
    ],
    next_cursor: null,
  });
  assert.deepEqual(
    seen.map(({ account }) => account),
    [undefined]
  );
});

test("a result whose link is withheld is counted, not passed over", async () => {
  const { result } = await searched(
    foundList(
      foundCard("video", {
        href: "/videos/a-very-long-video-about-some-4x4-cars",
        short: "Cars",
      }) + foundCard("series", { href: "/first", short: "First" })
    )
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.items.length, 1);
  assert.equal(result.success.left_out, 1);
});

test("the words arrive as they were written, and stay out of failures and events", async () => {
  const query = "zebra & q=other #1 100% é+ü/\\?";
  const good = await searched(found, { query });
  assert.equal(good.result._tag, "Success");
  assert.equal(good.seen[0]?.query.q, query);
  assert.deepEqual(Object.keys(good.seen[0]?.query ?? {}), ["q"]);
  const bad = await searched(noneFound("Something went wrong"), { query });
  assert.equal(codeOf(bad.result), "unexpected");
  const kept = JSON.stringify([good.events, bad.events, bad.result]);
  assert.ok(!kept.includes("zebra"));
  // Half a character cannot be sent as it is.
  const half = `a${String.fromCodePoint(0xd8_00)}`;
  const mended = await searched(found, { query: half });
  assert.equal(mended.seen[0]?.query.q, half.toWellFormed());
});

test("nothing found is an answer only when the page says so", async () => {
  const { result } = await searched(noneFound("No results for “first”"));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { items: [], next_cursor: null });
});

const none = noneFound("No results for “first”");
test.each([
  ["an empty state that says something else", noneFound("Try again later")],
  ["results beside the word that there are none", none + found],
  ["results beside another empty state", noneFound("Try again later") + found],
  ["two lists", found + found],
  ["a card without a link", found.replace(/href="[^"]*"/u, "")],
  ["a card without a title", found.replace("First", "")],
  [
    "a card that leads off the site",
    found.replace(storefront, "//else.invalid"),
  ],
])("%s is not an answer", async (_what, drawn) => {
  const { result } = await searched(drawn);
  assert.equal(codeOf(result), "unexpected");
});

test("another page than the search is not an answer", async () => {
  const h = await open({
    "/search": searchPage(found).replace("search-index", "browse-index"),
  });
  try {
    const result = await h.run(call(searchVideos, { query: "first" }));
    assert.equal(codeOf(result), "unexpected");
  } finally {
    await h.close();
  }
});

test("a page that has drawn neither is waited for, not read", async () => {
  const h = await open({ "/search": searchPage(foundList("")) });
  try {
    // The worker's own steps, with less patience.
    const steps = searchSteps("first").map((step) =>
      step.do === "wait" ? { ...step, timeout_ms: 250 } : step
    );
    const result = await h.run(
      dropout.run({ guest: true, intent: "read", steps })
    );
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "PageChanged"
    );
    assert.equal(result.failure.step, 2);
  } finally {
    await h.close();
  }
});

test("a cursor or an empty search never reaches the page", async () => {
  const cursor = await searched(found, { cursor: "2:0", query: "first" });
  assert.equal(codeOf(cursor.result), "refused");
  assert.deepEqual(cursor.seen, []);
  const blank = await searched(found, { query: "  " });
  assert.equal(blank.result._tag, "Failure");
  assert.deepEqual(blank.seen, []);
});
