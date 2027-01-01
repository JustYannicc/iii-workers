// Audible behind the watching layer: its lists, where the person is in a book and each book as one
// play, through the layer's own functions. Connect stands in for Audible; no engine, no Audible.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { Effect } from "effect";
import type { WideEvent } from "evlog";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  watchingAddToList,
  watchingHistory,
  watchingListItems,
  watchingLists,
  watchingProgress,
  watchingReleases,
  watchingRemoveFromList,
  watchingSetProgress,
  watchingSetWatched,
  watchingSubscriptions,
} from "../src/contracts.ts";
import { product, standIn } from "./fixtures.ts";

const book = (asin: string, percent: number, more = {}) =>
  product(asin, {
    listening_status: {
      is_finished: percent === 100,
      percent_complete: percent,
    },
    ...more,
  });
const position = (asin: string, ms: number, at?: string) => ({
  asin,
  last_position_heard:
    at === undefined
      ? { position_ms: ms }
      : { last_updated: at, position_ms: ms },
});

const HEARD = "B000000001";
const DONE = "B000000002";
const NEW = "B000000003";
const UNDATED = "B000000004";
const GERMAN = "B000000005";

const LIBRARIES = new Map(
  Object.entries({
    "api.audible.com": [
      book(HEARD, 40),
      book(DONE, 100),
      book(NEW, 0),
      book(UNDATED, 100),
    ],
    "api.audible.de": [book(GERMAN, 10)],
  })
);
const POSITIONS = [
  position(HEARD, 90_400, "2026-12-07 05:06:00.000"),
  position(DONE, 36_000_000, "2025-01-02 03:04:05.000"),
  position(UNDATED, 1000),
  position(GERMAN, 5000, "2026-12-08T01:00:00Z"),
];

/** Audible with books in two marketplaces, as connect answers for it. */
const store = ({
  method,
  path,
  query = {},
  site = "api.audible.com",
}: Sent): Answer => {
  const library = LIBRARIES.get(site);
  if (path === "/1.0/library") {
    if (library === undefined) {
      return { body: {}, status: 403 };
    }
    const size = Number(query.num_results);
    const from = (Number(query.page ?? 1) - 1) * size;
    return { body: { items: library.slice(from, from + size) }, status: 200 };
  }
  if (path.startsWith("/1.0/library/")) {
    const asin = path.slice("/1.0/library/".length);
    const item = (library ?? []).find((each) =>
      JSON.stringify(each).includes(asin)
    );
    return item === undefined
      ? { body: {}, status: 404 }
      : { body: { item }, status: 200 };
  }
  if (path === "/1.0/annotations/lastpositions") {
    const asked = String(query.asins).split(",");
    return {
      body: {
        asin_last_position_heard_annots: POSITIONS.filter(({ asin }) =>
          asked.includes(asin)
        ),
      },
      status: 200,
    };
  }
  if (path === "/1.0/wishlist" && method === "GET") {
    const all = [product("B0000000W1"), product("B0000000W2")];
    const size = Number(query.num_results);
    const from = Number(query.page) * size;
    return {
      body: { products: all.slice(from, from + size), total_results: 2 },
      status: 200,
    };
  }
  if (path === "/1.0/account/information") {
    return {
      body: {
        account: {
          subscription_details:
            site === "api.audible.de"
              ? [{ name: "Old plan", status: "Cancelled" }]
              : [{ name: "Premium Plus", status: "Active" }],
        },
      },
      status: 200,
    };
  }
  return { body: {}, status: 200 };
};

/** The account's own id at connect, which stays when its name changes. */
const ACCOUNT = "5b0c2f1e-7a52-4c1a-9f57-2f6f0d9c1a11";

const answer = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) => {
  const { run, sent } = standIn(
    store,
    undefined,
    {},
    {
      account: { account_id: ACCOUNT },
    }
  );
  const result = await run(effect);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return { sent, value: result.success };
};
const refusal = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) => {
  const { run, sent } = standIn(store);
  const result = await run(Effect.flip(effect));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return { failure: result.success, sent };
};

test("the wishlist of each marketplace and the books begun are lists, page by page", async () => {
  const { value } = await answer(
    Effect.gen(function* listing() {
      const { lists } = yield* call(watchingLists, {});
      const list = "wishlist/us";
      const first = yield* call(watchingListItems, { limit: 1, list });
      const second = yield* call(watchingListItems, {
        cursor: first.next_cursor ?? "",
        limit: 1,
        list,
      });
      const begun = yield* call(watchingListItems, { list: "begun" });
      return { begun, first, lists, second };
    })
  );
  assert.deepEqual(
    value.lists.map(({ editable, id, kind }) => [id, kind, editable]),
    [
      ["wishlist/us", "watchlist", true],
      ["wishlist/de", "watchlist", true],
      ["begun", "continue", false],
    ]
  );
  const ids = ({ entries }: typeof value.first) =>
    entries.map(({ item }) => item.id);
  assert.deepEqual(
    [ids(value.first), ids(value.second)],
    [["us/B0000000W1"], ["us/B0000000W2"]]
  );
  assert.deepEqual(ids(value.begun), [`us/${HEARD}`, `de/${GERMAN}`]);
  assert.equal(value.begun.next_cursor, null);
  assert.deepEqual(value.begun.entries[1]?.item, {
    account: value.begun.account,
    channel: { name: "Ada Author" },
    duration_seconds: 612 * 60,
    external_ids: { asin: GERMAN },
    id: `de/${GERMAN}`,
    kind: "audiobook",
    plays_in: "Audible",
    published_at: "2021-03-04T00:00:00.000Z",
    released_at: "2021-03-04T00:00:00.000Z",
    service: "audible",
    show: { episode: 2, title: "The Stand-ins" },
    thumbnail: "https://images.example.com/cover.jpg",
    title: `Book ${GERMAN}`,
    url: `https://www.audible.de/pd/${GERMAN}`,
  });
});

test("a title goes on and off the wishlist of its own marketplace only", async () => {
  const change = { item_id: "de/B0000000W9", list: "wishlist/de" };
  const { sent } = await answer(
    Effect.andThen(
      call(watchingAddToList, change),
      call(watchingRemoveFromList, change)
    )
  );
  assert.deepEqual(
    sent.map(({ method, path, site }) => [method, path, site]),
    [
      ["POST", "/1.0/wishlist", "api.audible.de"],
      ["DELETE", "/1.0/wishlist/B0000000W9", "api.audible.de"],
    ]
  );
  for (const wrong of [
    { ...change, list: "wishlist/us" },
    { ...change, list: "begun" },
    { ...change, item_id: "B0000000W9" },
  ]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
    const refused = await refusal(call(watchingAddToList, wrong));
    assert.equal(refused.failure._tag, "ServiceFailed");
    assert.deepEqual(refused.sent, []);
  }
});

test("where the person is comes from the last position and the library", async () => {
  const { value } = await answer(
    call(watchingProgress, {
      item_ids: [
        `us/${HEARD}`,
        `us/${DONE}`,
        `us/${NEW}`,
        `de/${GERMAN}`,
        // Given back: not in the library any more, and never begun there.
        "de/B0000000X1",
      ],
    })
  );
  assert.deepEqual(
    value.progress.map(
      ({ finished, item_id, position_seconds, updated_at }) => [
        item_id,
        finished,
        position_seconds,
        updated_at,
      ]
    ),
    [
      [`us/${HEARD}`, false, 90, "2026-12-07T05:06:00.000Z"],
      [`us/${DONE}`, true, 36_000, "2025-01-02T03:04:05.000Z"],
      [`de/${GERMAN}`, false, 5, "2026-12-08T01:00:00.000Z"],
    ]
  );
  assert.equal(value.progress[0]?.duration_seconds, 612 * 60);
});

test("each book heard is one play that stands where listening stopped, and one without a time is left out", async () => {
  const { value } = await answer(
    Effect.gen(function* reading() {
      const all = yield* call(watchingHistory, {});
      const since = yield* call(watchingHistory, {
        since: "2026-12-08T00:00:00Z",
      });
      const first = yield* call(watchingHistory, { limit: 1 });
      let cursor = first.next_cursor;
      const paged = [...first.plays];
      let skipped = first.skipped ?? 0;
      while (cursor !== null) {
        const page = yield* call(watchingHistory, { cursor, limit: 1 });
        assert.ok(page.plays.length <= 1);
        paged.push(...page.plays);
        skipped += page.skipped ?? 0;
        cursor = page.next_cursor;
      }
      return { all, paged, since, skipped };
    })
  );
  assert.equal(value.all.next_cursor, null);
  assert.deepEqual(
    value.all.plays.map(({ at, finished, item, key, position_seconds }) => [
      item.id,
      at,
      position_seconds,
      finished,
      key,
    ]),
    [
      [
        `us/${HEARD}`,
        "2026-12-07T05:06:00.000Z",
        90,
        false,
        `last-position:us/${HEARD}`,
      ],
      [
        `us/${DONE}`,
        "2025-01-02T03:04:05.000Z",
        36_000,
        true,
        `last-position:us/${DONE}`,
      ],
      [
        `de/${GERMAN}`,
        "2026-12-08T01:00:00.000Z",
        5,
        false,
        `last-position:de/${GERMAN}`,
      ],
    ]
  );
  assert.ok(value.all.plays.every(({ viewer }) => viewer === ACCOUNT));
  assert.deepEqual(value.paged, value.all.plays);
  assert.equal(value.all.skipped, 1);
  assert.equal(value.skipped, 1);
  assert.equal(value.all.incomplete, undefined);
  assert.deepEqual(
    value.since.plays.map(({ item }) => item.id),
    [`de/${GERMAN}`]
  );
});

test("a store that refuses for a reason of its own is named as missing from every answer", async () => {
  const { run } = standIn((asked) =>
    asked.site === "api.audible.de" ? { body: {}, status: 400 } : store(asked)
  );
  const result = await run(
    Effect.all([
      call(watchingLists, {}),
      call(watchingListItems, { list: "begun" }),
      call(watchingHistory, {}),
      call(watchingSubscriptions, {}),
    ])
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const [lists, begun, history] = result.success;
  assert.deepEqual(
    lists.lists.map(({ id }) => id),
    ["wishlist/us", "begun"]
  );
  assert.deepEqual(
    begun.entries.map(({ item }) => item.id),
    [`us/${HEARD}`]
  );
  assert.equal(history.plays.length, 2);
  for (const { incomplete } of result.success) {
    assert.equal(incomplete?.code, "refused");
    assert.match(incomplete.reason, /: de \(400\)$/u);
  }
});

test("a membership that runs is a subscription, and what Audible does not give refuses with why", async () => {
  const { value } = await answer(call(watchingSubscriptions, {}));
  assert.deepEqual(
    value.subscriptions.map(({ id, kind, tier }) => [id, kind, tier]),
    [["membership/us", "membership", "Premium Plus"]]
  );
  const item = { item_id: `us/${HEARD}` };
  const refused = await Promise.all([
    refusal(call(watchingReleases, { since: "2026-12-01T00:00:00Z" })),
    refusal(call(watchingSetProgress, { ...item, position_seconds: 1 })),
    refusal(call(watchingSetWatched, { ...item, watched: true })),
  ]);
  for (const { failure, sent } of refused) {
    assert.equal(failure._tag, "NotOffered");
    assert.deepEqual(sent, []);
  }
  const bad = await refusal(call(watchingHistory, { cursor: "nonsense" }));
  assert.equal(bad.failure._tag, "ServiceFailed");
  // A wishlist goes on with its own cursors only.
  const other = await refusal(
    call(watchingListItems, { cursor: "de:1::de", list: "wishlist/us" })
  );
  assert.equal(other.failure._tag, "ServiceFailed");
});

/**
 * Two books heard in Germany and two in the US, read in two calls with a change in between:
 * `changed` answers in Audible's place where it gives an answer.
 */
const acrossAChange = async (
  limit: number,
  changed: (asked: Sent, isLater: boolean) => Answer | undefined
) => {
  const german = [book(GERMAN, 10), book(DONE, 100)];
  let isLater = false;
  const { run } = standIn(
    (asked) => {
      const instead = changed(asked, isLater);
      if (instead !== undefined) {
        return instead;
      }
      return asked.path === "/1.0/library" && asked.site === "api.audible.de"
        ? {
            body: {
              items: german.slice(0, Number(asked.query?.num_results)),
            },
            status: 200,
          }
        : store(asked);
    },
    undefined,
    // Nothing is remembered of which stores are reached, so each call asks again.
    { reachHours: 0 }
  );
  const first = await run(call(watchingHistory, { limit }));
  assert.ok(first._tag === "Success", JSON.stringify(first));
  isLater = true;
  const cursor = first.success.next_cursor ?? "";
  const second = await run(call(watchingHistory, { cursor }));
  return {
    first: first.success,
    get rest() {
      assert.ok(second._tag === "Success", JSON.stringify(second));
      return second.success;
    },
    second,
  };
};
const idsOf = ({ plays }: typeof watchingHistory.output.Type) =>
  plays.map(({ item }) => item.id);

test("a store that answers again while reading goes on is named, never passed over in silence", async () => {
  const { first, rest } = await acrossAChange(1, ({ site }, isLater) =>
    site === "api.audible.de" || isLater ? undefined : { body: {}, status: 400 }
  );
  assert.deepEqual(idsOf(first), [`de/${GERMAN}`]);
  assert.match(first.incomplete?.reason ?? "", /refused.*us \(400\)/u);
  assert.deepEqual(idsOf(rest), [`de/${DONE}`]);
  assert.equal(rest.next_cursor, null);
  assert.match(rest.incomplete?.reason ?? "", /from the start.*: us$/u);
});

test("a book that loses its time while reading goes on takes no other book with it", async () => {
  const { first, rest } = await acrossAChange(1, (asked, isLater) => {
    if (asked.site !== "api.audible.de") {
      return { body: {}, status: 403 };
    }
    return isLater && asked.path === "/1.0/annotations/lastpositions"
      ? {
          body: {
            asin_last_position_heard_annots: POSITIONS.filter(
              ({ asin: of }) => of === DONE
            ),
          },
          status: 200,
        }
      : undefined;
  });
  assert.deepEqual(idsOf(first), [`de/${GERMAN}`]);
  assert.deepEqual(idsOf(rest), [`de/${DONE}`]);
  assert.equal(rest.next_cursor, null);
});

const asin = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(9, "0")}`;
/** Germany alone, with these books before the change and those after it, each heard at one time. */
const germany =
  (before: readonly string[], after: readonly string[], begun = before) =>
  ({ path, query = {}, site }: Sent, isLater: boolean): Answer => {
    if (site !== "api.audible.de") {
      return { body: {}, status: 403 };
    }
    if (path !== "/1.0/library") {
      return {
        body: {
          asin_last_position_heard_annots: String(query.asins)
            .split(",")
            .map((of) => position(of, 1000, "2026-12-07 05:06:00.000")),
        },
        status: 200,
      };
    }
    const size = Number(query.num_results);
    const from = (Number(query.page ?? 1) - 1) * size;
    return {
      body: {
        items: (isLater ? after : before)
          .slice(from, from + size)
          .map((of) => book(of, begun.includes(of) ? 30 : 0)),
      },
      status: 200,
    };
  };
const ofGermany = (n: number) => asin("D", n);
const germanBooks = (count: number) =>
  Array.from({ length: count }, (_, n) => ofGermany(n));

test("a book taken out of a page that was read takes none of the next page with it", async () => {
  const books = germanBooks(27);
  const { first, rest } = await acrossAChange(
    25,
    germany(books, books.slice(1))
  );
  assert.equal(first.plays.length, 25);
  assert.deepEqual(idsOf(rest), [`de/${ofGermany(25)}`, `de/${ofGermany(26)}`]);
  assert.equal(rest.next_cursor, null);
});

test("when the last book that was read is gone, reading on is refused and never looks done", async () => {
  const [heard = "", unheard = "", next = ""] = germanBooks(3);
  const { first, second } = await acrossAChange(
    1,
    germany([heard, unheard, next], [heard, next], [heard, next])
  );
  assert.deepEqual(idsOf(first), [`de/${heard}`]);
  assert.ok(
    second._tag === "Failure" && second.failure._tag === "ServiceFailed"
  );
  assert.match(second.failure.reason, /start again/u);
});

test("a store no longer found while reading goes on is read to its end, and no other again", async () => {
  const { first, rest } = await acrossAChange(
    3,
    ({ path, query, site }, isLater) =>
      isLater &&
      site === "api.audible.de" &&
      path === "/1.0/library" &&
      Number(query?.num_results) === 1
        ? { body: {}, status: 403 }
        : undefined
  );
  assert.deepEqual(idsOf(first), [`us/${HEARD}`, `us/${DONE}`, `de/${GERMAN}`]);
  assert.deepEqual(idsOf(rest), [`de/${DONE}`]);
  assert.equal(rest.next_cursor, null);
  assert.equal(rest.incomplete, undefined);
});

const readAll = (limit: number) =>
  Effect.gen(function* reading() {
    const ids: string[] = [];
    let page = yield* call(watchingHistory, { limit });
    for (;;) {
      assert.ok(page.plays.length <= limit);
      ids.push(...page.plays.map(({ item }) => item.id));
      if (page.next_cursor === null) {
        break;
      }
      page = yield* call(watchingHistory, { cursor: page.next_cursor, limit });
    }
    return ids;
  });

test("many books in two marketplaces come whole and once, whatever the limit, and a series without a number has none", async () => {
  const many = new Map([
    [
      "api.audible.com",
      Array.from({ length: 60 }, (_, n) =>
        book(asin("U", n), n % 3 === 0 ? 0 : 30, {
          series: [{ asin: "B0SERIES01", sequence: "", title: "Unnumbered" }],
        })
      ),
    ],
    [
      "api.audible.de",
      Array.from({ length: 50 }, (_, n) => book(asin("D", n), 30)),
    ],
  ]);
  const events: WideEvent[] = [];
  const { run, sent } = standIn(
    (asked) => {
      const { path, query = {}, site = "api.audible.com" } = asked;
      if (path === "/1.0/library") {
        const library = many.get(site) ?? [];
        const size = Number(query.num_results);
        const from = (Number(query.page ?? 1) - 1) * size;
        return {
          body: { items: library.slice(from, from + size) },
          status: 200,
        };
      }
      const asins = String(query.asins).split(",");
      return {
        body: {
          asin_last_position_heard_annots: asins.map((each) =>
            [asin("U", 1), asin("D", 1)].includes(each)
              ? position(each, 1000)
              : position(each, 1000, "2026-12-07 05:06:00.000")
          ),
        },
        status: 200,
      };
    },
    undefined,
    {},
    {
      onEvent: (event) => {
        events.push(event);
      },
    }
  );
  const result = await run(
    Effect.gen(function* reading() {
      const seven = yield* readAll(7);
      const before = sent.length;
      const all = yield* readAll(200);
      const begun = yield* call(watchingListItems, {
        limit: 200,
        list: "begun",
      });
      return { all, begun, requests: sent.length - before, seven };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { all, begun, seven } = result.success;
  // 40 begun in one marketplace and 50 in the other, one of each without a time.
  assert.equal(new Set(all).size, 88);
  assert.deepEqual(seven, all);
  assert.equal(begun.entries.length, 90);
  assert.deepEqual(begun.entries[0]?.item.show, { title: "Unnumbered" });
  assert.match(JSON.stringify(events), /"undated":2/u);
});

const membership = async (status: number) => {
  const { run } = standIn((asked) =>
    asked.path === "/1.0/account/information" && asked.site === "api.audible.de"
      ? { body: {}, status }
      : store(asked)
  );
  return await run(call(watchingSubscriptions, {}));
};

test("a marketplace that does not know the account has no membership, and one that fails is no answer", async () => {
  const unknown = await membership(403);
  assert.ok(unknown._tag === "Success", JSON.stringify(unknown));
  assert.equal(unknown.success.subscriptions.length, 1);
  const away = await membership(500);
  assert.ok(away._tag === "Failure");
  assert.match(String(away.failure), /unavailable/u);
});
