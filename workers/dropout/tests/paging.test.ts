import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  ServiceFailed,
  watchingListItems,
  watchingLists,
} from "../src/contracts.ts";
import { myList, storefront } from "../src/site.ts";
import { card, grid, open, pages } from "./storefront.ts";

// A long link that mixes letters and digits in one word is withheld. The real web-sessions
// stand-in applies the same withholding rules as the worker.
const hidden = card(
  "Same",
  "/videos/a-very-long-video-about-some-4x4-cars",
  "video"
);
const numbered = hidden.replace(
  "</li>",
  '<div id="collection-tooltip-123"></div></li>'
);
const first = card("Same", "/videos/first", "video");
const second = card("Same", "/videos/second", "video");
const list = "my-list";
const next = (page: number) =>
  `<a class="js-load-more-link" href="${myList}?page=${page}">More</a>`;

test("redacted cards alone fail the item read, while discovery still works", async () => {
  const h = await open({
    ...pages,
    [myList]: grid("My List", hidden + numbered),
  });
  try {
    const discovery = await h.run(call(watchingLists, {}));
    assert.ok(discovery._tag === "Success");
    assert.equal(discovery.success.lists[0]?.id, list);
    const result = await h.run(call(watchingListItems, { list }));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof ServiceFailed
    );
    assert.equal(result.failure.code, "unavailable");
    assert.match(result.failure.reason, /withheld/u);
  } finally {
    await h.close();
  }
});

test("same-title videos keep their own ids and links through reordering and deletion", async () => {
  let cards = hidden + first + numbered + second;
  const h = await open({ [myList]: () => grid("My List", cards) });
  const read = async () => {
    const answer = await h.run(call(watchingListItems, { list }));
    assert.ok(answer._tag === "Success");
    return answer.success.entries.map(({ item }) => [item.id, item.url]);
  };
  try {
    const one = ["/videos/first", `${storefront}/videos/first`];
    const two = ["/videos/second", `${storefront}/videos/second`];
    assert.deepEqual(await read(), [one, two]);
    cards = second + hidden + first;
    assert.deepEqual(await read(), [two, one]);
    cards = numbered + second;
    assert.deepEqual(await read(), [two]);
  } finally {
    await h.close();
  }
});

test("a cursor skips withheld cards within and across pages without losing a readable item", async () => {
  const h = await open({
    [myList]: ({ query }) => {
      if (query.page === "2") {
        return grid("My List", hidden, next(3));
      }
      if (query.page === "3") {
        return grid("My List", numbered + card("Last", "/last") + hidden);
      }
      return grid(
        "My List",
        hidden + first + numbered + second + hidden,
        next(2)
      );
    },
  });
  try {
    const result = await h.run(call(watchingListItems, { list, limit: 1 }));
    assert.ok(result._tag === "Success");
    assert.deepEqual(
      result.success.entries.map(({ item }) => item.id),
      ["/videos/first"]
    );
    assert.equal(result.success.next_cursor, "1:3");
    assert.equal(result.success.incomplete?.code, "unavailable");
    assert.match(result.success.incomplete.reason, /are missing.*: 2$/u);
    const more = await h.run(
      call(watchingListItems, {
        list,
        limit: 1,
        cursor: result.success.next_cursor,
      })
    );
    assert.ok(more._tag === "Success");
    assert.deepEqual(
      more.success.entries.map(({ item }) => item.id),
      ["/videos/second"]
    );
    assert.equal(more.success.next_cursor, "2:0");
    const last = await h.run(
      call(watchingListItems, { list, cursor: more.success.next_cursor })
    );
    assert.ok(last._tag === "Success");
    assert.deepEqual(
      last.success.entries.map(({ item }) => item.id),
      ["/last"]
    );
    assert.equal(last.success.next_cursor, null);
    assert.deepEqual(
      h.seen.map(({ query }) => query.page),
      [undefined, undefined, "2", "3"]
    );
  } finally {
    await h.close();
  }
});

test("a long title of whole words and numbers in a link is read like any other", async () => {
  const path = "/videos/very-important-people-season-4-trailer";
  const h = await open({
    [myList]: grid("My List", card("Trailer", path, "video")),
  });
  try {
    const answer = await h.run(call(watchingListItems, { list }));
    assert.ok(answer._tag === "Success");
    assert.deepEqual(
      answer.success.entries.map(({ item }) => item.url),
      [storefront + path]
    );
    assert.equal(answer.success.incomplete, undefined);
  } finally {
    await h.close();
  }
});

test("a collection URL cannot be returned as an item link", async () => {
  const h = await open({ [myList]: grid("My List", card("Wrong", myList)) });
  try {
    const answer = await h.run(call(watchingListItems, { list }));
    assert.ok(
      answer._tag === "Failure" && answer.failure instanceof ServiceFailed
    );
    assert.equal(answer.failure.code, "unexpected");
  } finally {
    await h.close();
  }
});

test("a stream of withheld pages terminates with a typed failure", async () => {
  const h = await open({
    [myList]: ({ query }) =>
      grid("My List", numbered, next(Number(query.page ?? 1) + 1)),
  });
  try {
    const answer = await h.run(call(watchingListItems, { list }));
    assert.ok(
      answer._tag === "Failure" && answer.failure instanceof ServiceFailed
    );
    assert.equal(answer.failure.code, "unavailable");
    assert.equal(h.seen.length, 3);
  } finally {
    await h.close();
  }
});
