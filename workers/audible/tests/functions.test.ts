// The reading and writing functions on a test worker with connect standing in: what they ask
// connect to send, and what they make of Audible's answers. No engine, no Audible.
import assert from "node:assert/strict";

import { SignInRequired } from "connect/service-contract";
import { refusedWith } from "connect/testing";
import type { Sent } from "connect/testing";
import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { unshownFields } from "person-approval/testing";
import { test } from "vitest";

import {
  addPlusTitle,
  createCollection,
  getStats,
  removeFromCollection,
  addToCollection,
  addToWishlist,
  getAccount,
  getBook,
  getPositions,
  listBookmarks,
  listCollections,
  listLibrary,
  listOrders,
  listWishlist,
  markFinished,
  NotOffered,
  rateBook,
  describeRating,
  removePlusTitle,
  removeFromWishlist,
  searchCatalog,
  setPosition,
  ServiceRefused,
} from "../src/contracts.ts";
import { product, spendingWhenRules, standIn } from "./fixtures.ts";

test("the library comes back as books with their progress, the summary as plain text", async () => {
  const { run, sent } = standIn({
    body: {
      items: [
        product("B000000001", {
          is_returnable: true,
          listening_status: {
            is_finished: false,
            percent_complete: 42.5,
            time_remaining_seconds: 3600.4,
          },
          origin_type: "Purchase",
          purchase_date: "2026-11-01T10:00:00Z",
        }),
        product("B000000002", {
          is_ayce: true,
          listening_status: { is_finished: true, percent_complete: 100 },
        }),
      ],
    },
    status: 200,
  });
  const result = await run(
    call(listLibrary, { limit: 5, marketplace: "de", status: "unfinished" })
  );
  // One marketplace named: its store alone, and no other is asked.
  assert.deepEqual(
    sent.map((one) => one.site),
    ["api.audible.de"]
  );
  assert.equal(sent[0]?.path, "/1.0/library");
  // A status filter reads Audible in pages of 50 until this page of matches is full.
  assert.equal(sent[0]?.query?.num_results, "50");
  assert.equal(sent[0]?.query?.sort_by, "-PurchaseDate");
  assert.ok(result._tag === "Success");
  assert.equal(result.success.items.length, 1);
  const [book] = result.success.items;
  assert.deepEqual(
    { ...book },
    {
      asin: "B000000001",
      authors: ["Ada Author"],
      cover_url: "https://images.example.com/cover.jpg",
      finished: false,
      kind: "owned",
      language: "english",
      marketplace: "de",
      narrators: ["Ned Narrator"],
      percent_complete: 42.5,
      publisher: "Stand-in House",
      purchased_at: "2026-11-01T10:00:00Z",
      rating: { average: 4.5, count: 1200 },
      release_date: "2021-03-04",
      returnable: true,
      runtime_minutes: 612,
      seconds_left: 3600,
      series: [{ asin: "B0SERIES01", position: "2", title: "The Stand-ins" }],
      summary: "A stand-in book & its summary.",
      title: "Book B000000001",
    }
  );
});

test("missing positions say why for each requested book, without repeating Audible's words", async () => {
  const { run, sent } = standIn({
    body: {
      asin_last_position_heard_annots: [
        {
          asin: "B000000001",
          last_position_heard: {
            last_updated: "2026-12-07 05:06:00.000",
            position_ms: 123_456,
            status: "Exists",
          },
        },
        { asin: "B000000002", last_position_heard: { status: "DoesNotExist" } },
        {
          asin: "B000000003",
          last_position_heard: { position_ms: null, status: "private detail" },
        },
        { asin: "B000000005", last_position_heard: null },
      ],
    },
    status: 200,
  });
  const asins = ["B000000001", "B000000002", "B000000003", "B000000004"];
  const result = await run(call(getPositions, { asins }));
  assert.equal(sent[0]?.path, "/1.0/annotations/lastpositions");
  assert.equal(sent[0]?.query?.asins, asins.join(","));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.missing_positions, [
    { asin: "B000000002", reason: "not_saved" },
    { asin: "B000000003", reason: "unreadable" },
    { asin: "B000000004", reason: "not_returned" },
  ]);
  assert.deepEqual(result.success.positions, [
    {
      asin: "B000000001",
      position_ms: 123_456,
      updated_at: "2026-12-07 05:06:00.000",
    },
  ]);
});

test("a search sends the words, the sort and the page, and gives each title's price and credit", async () => {
  const { run, sent } = standIn({
    body: {
      products: [
        product("B000000003", {
          price: {
            credit_price: 1,
            is_credit_price_eligible: true,
            list_price: { base: 20, currency_code: "EUR" },
          },
        }),
      ],
      total_results: 31,
    },
    status: 200,
  });
  const result = await run(
    call(searchCatalog, { keywords: "power", page: 2, sort: "newest" })
  );
  assert.deepEqual(
    {
      keywords: sent[0]?.query?.keywords,
      page: sent[0]?.query?.page,
      sort: sent[0]?.query?.products_sort_by,
    },
    { keywords: "power", page: "2", sort: "-ReleaseDate" }
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.total, 31);
  assert.equal(result.success.more, false);
  assert.equal(result.success.next_page, null);
  assert.deepEqual(result.success.products[0]?.price, {
    credits: 1,
    list: { amount: 20, currency: "EUR" },
    lowest: { amount: 20, currency: "EUR" },
    on_sale: false,
  });
  assert.equal(result.success.products[0]?.in_plus_catalog, true);
});

test("a full catalogue page without a total may have another page", async () => {
  const { run } = standIn({
    body: { products: [product("B000000003")], total_results: null },
    status: 200,
  });
  const result = await run(call(searchCatalog, { keywords: "book", limit: 1 }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.total, null);
  assert.equal(result.success.more, true);
  assert.equal(result.success.next_page, 2);
});

test("an empty page is the end even when the total says otherwise", async () => {
  const { run } = standIn({
    body: { products: [], total_results: 500 },
    status: 200,
  });
  const result = await run(
    call(searchCatalog, { keywords: "book", limit: 10, page: 3 })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.total, 500);
  assert.equal(result.success.more, false);
  assert.equal(result.success.next_page, null);
});

test("a search with nothing to search for is refused before anything is sent", async () => {
  const { run, sent } = standIn({ body: {}, status: 200 });
  const result = await run(call(searchCatalog, { page: 1 }));
  assert.equal(result._tag, "Failure");
  assert.equal(sent.length, 0);
});

test("a title says whether the person owns it: the library's 404 means no", async () => {
  const { run, sent } = standIn((one) =>
    one.path.startsWith("/1.0/library/")
      ? { body: { message: "Not found" }, status: 404 }
      : { body: { product: product("B000000004") }, status: 200 }
  );
  const result = await run(call(getBook, { asin: "B000000004" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.owned, false);
  assert.equal(result.success.price?.on_sale, true);
  // No marketplace: the US store, which a request naming no site goes to.
  assert.equal(result.success.marketplace, "us");
  assert.deepEqual(
    sent.map((one) => one.site),
    [undefined, undefined]
  );
});

test("a title in another marketplace is read, and owned, at that marketplace's store", async () => {
  const { run, sent } = standIn((one) =>
    one.path.startsWith("/1.0/library/")
      ? { body: { item: product("B000000004") }, status: 200 }
      : { body: { product: product("B000000004") }, status: 200 }
  );
  const result = await run(
    call(getBook, { asin: "B000000004", marketplace: "de" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.owned, true);
  assert.equal(result.success.marketplace, "de");
  assert.deepEqual(
    sent.map((one) => one.site),
    ["api.audible.de", "api.audible.de"]
  );
});

/** The library at each store, by its host; every other store refuses the account. */
const libraries =
  (stores: Readonly<Record<string, readonly string[]>>) =>
  (one: { readonly site?: string; readonly query?: unknown }) => {
    const asins = stores[one.site ?? "api.audible.com"];
    return asins === undefined
      ? { body: { message: "Customer not found" }, status: 403 }
      : {
          body: {
            items: asins.map((asin) =>
              product(asin, {
                origin_type: "Purchase",
                purchase_date: `2026-${asin.slice(-2)}-01T10:00:00Z`,
              })
            ),
          },
          status: 200,
        };
  };

test("the library without a marketplace merges every marketplace the account reaches, newest first", async () => {
  const { run, sent } = standIn(
    libraries({
      "api.audible.com": ["B000000003", "B000000001"],
      "api.audible.de": ["B000000002"],
      // Reaches no books: not reached.
      "api.audible.fr": [],
    })
  );
  // The reach is kept: a second list asks no store again.
  const result = await run(
    Effect.all([call(listLibrary, {}), call(listLibrary, {})])
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  const [first, second] = result.success;
  assert.deepEqual(
    first.items.map(({ asin, marketplace }) => [marketplace, asin]),
    [
      ["us", "B000000003"],
      ["de", "B000000002"],
      ["us", "B000000001"],
    ]
  );
  assert.deepEqual(second.items, first.items);
  // Every store was asked for one book once, the refusing ones and the empty one included.
  const probes = sent.filter((one) => one.query?.num_results === "1");
  assert.equal(probes.length, 11);
  assert.ok(probes.some((one) => one.site === "api.audible.it"));
  const pages = sent.filter((one) => one.query?.num_results === "20");
  assert.deepEqual(
    pages.map((one) => one.site ?? "").toSorted((a, b) => a.localeCompare(b)),
    ["api.audible.com", "api.audible.com", "api.audible.de", "api.audible.de"]
  );
});

test.each([403, 404])(
  "a store that answers %i does not know the account, and that is kept",
  async (status) => {
    const known = libraries({ "api.audible.com": ["B000000003"] });
    const { run, sent } = standIn((one) =>
      one.site === "api.audible.de" ? { body: {}, status } : known(one)
    );
    const result = await run(
      Effect.all([call(listLibrary, {}), call(listLibrary, {})])
    );
    assert.ok(result._tag === "Success");
    assert.deepEqual(
      result.success.map(({ items }) => items.map(({ asin }) => asin)),
      [["B000000003"], ["B000000003"]]
    );
    const probes = sent.filter((one) => one.query?.num_results === "1");
    assert.equal(probes.length, 11);
  }
);

test.each([
  ["its limit", { body: {}, status: 429 }, "ServiceRefused"],
  ["an outage", { body: {}, status: 503 }, "ServiceRefused"],
  [
    "an answer that cannot be read",
    { body: [], status: 200 },
    "UnexpectedAnswer",
  ],
  [
    "a sign-in that ended",
    new SignInRequired({
      account: "main",
      reason: "Sign in again.",
      service: "audible-app",
      sign_in_url: "http://127.0.0.1:3111/connect/start",
    }),
    "SignInRequired",
  ],
] as const)(
  "%s says nothing of a store: the call fails with it, and the stores are asked again",
  async (_what, answer, tag) => {
    const known = libraries({
      "api.audible.com": ["B000000003"],
      "api.audible.de": ["B000000002"],
    });
    let failing = true;
    const { run } = standIn((one) =>
      failing && one.site === "api.audible.de" ? answer : known(one)
    );
    const results = await run(
      Effect.gen(function* twice() {
        const first = yield* Effect.result(call(listLibrary, {}));
        failing = false;
        return { first, second: yield* call(listLibrary, {}) };
      })
    );
    assert.ok(results._tag === "Success");
    const { first, second } = results.success;
    assert.ok(first._tag === "Failure");
    assert.equal(first.failure._tag, tag);
    if (first.failure instanceof ServiceRefused && "status" in answer) {
      assert.equal(first.failure.status, answer.status);
    }
    assert.deepEqual(
      second.items.map(({ asin }) => asin),
      ["B000000003", "B000000002"]
    );
  }
);

/** The books and the stores left out, as an answer has them. */
const shownOf = ({ items, left_out }: typeof listLibrary.output.Type) => ({
  asins: items.map(({ asin }) => asin),
  left: left_out?.map(({ marketplace, status }) => [marketplace, status]),
});

test("a store that refuses for a reason of its own is left out of one call, which says so, and is asked again", async () => {
  const known = libraries({
    "api.audible.com": ["B000000003"],
    "api.audible.de": ["B000000002"],
  });
  let refusing = true;
  const { run } = standIn((one) =>
    refusing && one.site === "api.audible.de"
      ? { body: { message: "words of the service" }, status: 400 }
      : known(one)
  );
  const result = await run(
    Effect.gen(function* twice() {
      const first = yield* call(listLibrary, {});
      refusing = false;
      return [first, yield* call(listLibrary, {})];
    })
  );
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(result.success.map(shownOf), [
    { asins: ["B000000003"], left: [["de", 400]] },
    { asins: ["B000000003", "B000000002"], left: undefined },
  ]);
  assert.doesNotMatch(JSON.stringify(result.success), /words of the service/u);
});

test("a store remembered as reached that refuses its page is left out too; one asked for by name fails", async () => {
  const known = libraries({
    "api.audible.com": ["B000000003"],
    "api.audible.de": ["B000000002"],
  });
  let refusing = false;
  const { run } = standIn((one) =>
    refusing && one.site === "api.audible.de"
      ? { body: {}, status: 400 }
      : known(one)
  );
  const result = await run(
    Effect.gen(function* remembered() {
      yield* call(listLibrary, {});
      refusing = true;
      return {
        all: yield* call(listLibrary, {}),
        named: yield* Effect.result(call(listLibrary, { marketplace: "de" })),
      };
    })
  );
  assert.ok(result._tag === "Success", String(result));
  const { all, named } = result.success;
  assert.deepEqual(shownOf(all), {
    asins: ["B000000003"],
    left: [["de", 400]],
  });
  assert.ok(named._tag === "Failure");
  assert.equal(refusedWith(named.failure)?.status, 400);
});

test("a full page of any store says which page follows, so it never passes for the whole library", async () => {
  const { run } = standIn(
    libraries({
      "api.audible.com": ["B000000003", "B000000001"],
      "api.audible.de": ["B000000002"],
    })
  );
  const result = await run(
    Effect.all([
      call(listLibrary, { limit: 2 }),
      call(listLibrary, { limit: 2, page: 4 }),
      call(listLibrary, { limit: 3 }),
      // The last page that can be asked for: the rest is out of reach, and it says so.
      call(listLibrary, { limit: 2, page: 1000 }),
    ])
  );
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(
    result.success.map(({ cut_off, next_page }) => [next_page, cut_off]),
    [
      [2, undefined],
      [5, undefined],
      [undefined, undefined],
      [undefined, true],
    ]
  );
});

test("a search for finished books that ends before the library does says that some can be missing", async () => {
  // Every page is full and none of its books is finished, as in a library longer than is read.
  const many = Array.from(
    { length: 50 },
    (_each, index) => `B0000000${index + 10}`
  );
  const { run, sent } = standIn(libraries({ "api.audible.de": many }));
  const result = await run(
    call(listLibrary, { marketplace: "de", status: "finished" })
  );
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(result.success, { cut_off: true, items: [] });
  assert.equal(sent.length, 50);
});

test("a call that no store answers fails with what they answered", async () => {
  const { run } = standIn({ body: {}, status: 400 });
  const result = await run(call(listLibrary, {}));
  assert.ok(result._tag === "Failure");
  assert.equal(refusedWith(result.failure)?.status, 400);
});

test("an account that reaches no marketplace's books is read in the US store", async () => {
  const { run, sent } = standIn(libraries({ "api.audible.com": [] }));
  const result = await run(call(listLibrary, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.items, []);
  const pages = sent.filter((one) => one.query?.num_results === "20");
  assert.deepEqual(
    pages.map((one) => one.site),
    ["api.audible.com"]
  );
});

test("the wishlist counts pages from 0 at Audible and from 1 here", async () => {
  const { run, sent } = standIn({
    body: { products: [product("B000000005")], total_results: 1 },
    status: 200,
  });
  const result = await run(call(listWishlist, { limit: 1, page: 1 }));
  assert.equal(sent[0]?.query?.page, "0");
  assert.ok(result._tag === "Success");
  assert.equal(result.success.items[0]?.asin, "B000000005");
  assert.equal(result.success.total, 1);
  assert.equal(result.success.more, false);
  assert.equal(result.success.next_page, null);
});

test("a wishlist without a total can go on even beyond the last allowed page", async () => {
  const { run, sent } = standIn({
    body: { products: [product("B000000005")] },
    status: 200,
  });
  const result = await run(
    Effect.all([
      call(listWishlist, { limit: 1, page: 2 }),
      call(listWishlist, { limit: 1, page: 1000 }),
      call(listWishlist, { limit: 2, page: 2 }),
    ])
  );
  assert.ok(result._tag === "Success");
  assert.equal(sent[0]?.query?.page, "1");
  assert.deepEqual(
    result.success.map(({ total, more, next_page }) => [
      total,
      more,
      next_page,
    ]),
    [
      [null, true, 3],
      [null, true, null],
      [null, false, null],
    ]
  );
});

// Audible refuses adding a title already there, and connect passes none of its words on: the
// wishlist is read, and the title on it makes the add done.
const wished = (onIt: boolean) => (asked: Sent) =>
  asked.method === "POST"
    ? {
        body: { message: "Item already exists in the wishlist" },
        status: 400,
      }
    : {
        body: { products: onIt ? [product("B000000006")] : [] },
        status: 200,
      };

test("adding and removing a wishlist title are safe to repeat", async () => {
  const added = standIn(wished(true));
  const add = await added.run(call(addToWishlist, { asin: "B000000006" }));
  assert.deepEqual(added.sent[0]?.body, { asin: "B000000006" });
  assert.deepEqual(
    added.sent.map((one) => `${one.method} ${one.path}`),
    ["POST /1.0/wishlist", "GET /1.0/wishlist"]
  );
  assert.ok(add._tag === "Success" && add.success.wishlisted);

  // Refused, and not on the wishlist: the refusal stands.
  const notThere = standIn(wished(false));
  const refusedAdd = await notThere.run(
    call(addToWishlist, { asin: "B000000006" })
  );
  assert.ok(
    refusedAdd._tag === "Failure" &&
      refusedAdd.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(refusedAdd.failure), {
    code: "other",
    status: 400,
  });

  const removed = standIn({ body: {}, status: 404 });
  const remove = await removed.run(
    call(removeFromWishlist, { asin: "B000000006" })
  );
  assert.equal(removed.sent[0]?.method, "DELETE");
  assert.equal(removed.sent[0]?.path, "/1.0/wishlist/B000000006");
  assert.ok(remove._tag === "Success" && !remove.success.wishlisted);

  const other = standIn({ body: { message: "nope" }, status: 500 });
  const failed = await other.run(call(addToWishlist, { asin: "B000000006" }));
  assert.ok(
    failed._tag === "Failure" && failed.failure instanceof ServiceRefused
  );
});

test("the account says the marketplace read and its membership, and no credit balance it cannot know", async () => {
  const { run, sent } = standIn({
    body: {
      account: {
        plan_summary: [{ plan_name: "AudibleBasic" }],
        subscription_details: [
          {
            name: "Audible Premium Plus",
            next_bill_amount: { base: 9.95, currency_code: "EUR" },
            next_bill_date: "2027-01-03",
            status: "Active",
          },
        ],
      },
    },
    status: 200,
  });
  const result = await run(call(getAccount, { marketplace: "de" }));
  assert.equal(sent[0]?.query?.source, "Credit");
  assert.equal(sent[0]?.site, "api.audible.de");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    marketplace: "de",
    membership: {
      next_bill_at: "2027-01-03",
      plan: "Audible Premium Plus",
      price: { amount: 9.95, currency: "EUR" },
      status: "Active",
    },
  });
});

test("orders keep pre-orders apart, in either way Audible marks them", async () => {
  const { run } = standIn({
    body: {
      orders: [
        {
          date: "2026-11-20",
          items: [{ asin: "B000000007" }],
          state: "ORDER_PENDING_PREORDER",
        },
        {
          date: "2026-11-21",
          detail_state: "ORDER_CREATED",
          is_preorder: true,
          items: [{ asin: "B000000008" }],
          state: "ORDER_CREATED",
        },
        {
          date: "2026-10-01",
          items: [{ asin: "B000000009" }],
          state: "ORDER_COMPLETE",
        },
      ],
    },
    status: 200,
  });
  const result = await run(call(listOrders, { preorders: true }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.history_window, "about the last six months");
  assert.deepEqual(
    result.success.orders.map((order) => order.asins[0]),
    ["B000000007", "B000000008"]
  );
});

test("bookmarks refuse, naming the route that will serve them, and send nothing", async () => {
  const { run, sent } = standIn({ body: {}, status: 200 });
  const marks = await run(call(listBookmarks, { asin: "B000000001" }));
  assert.ok(marks._tag === "Failure" && marks.failure instanceof NotOffered);
  assert.match(marks.failure.message, /cde-ta-g7g\.amazon\.com/u);
  assert.equal(sent.length, 0);
});

test("setting a position and collections refuse, naming their route, and send nothing", async () => {
  const { run, sent } = standIn(
    { body: {}, status: 200 },
    spendingWhenRules("continue")
  );
  const position = await run(
    call(setPosition, { asin: "B000000001", position_ms: 60_000 })
  );
  assert.ok(
    position._tag === "Failure" && position.failure instanceof NotOffered
  );
  assert.match(position.failure.route, /lastpositions/u);
  const listed = await run(call(listCollections, {}));
  assert.ok(listed._tag === "Failure" && listed.failure instanceof NotOffered);
  const added = await run(
    call(addToCollection, { asin: "B000000001", collection: "c1" })
  );
  assert.ok(added._tag === "Failure" && added.failure instanceof NotOffered);
  assert.equal(sent.length, 0);
});

test("marking finished, rating and Plus titles refuse, naming their route, and send nothing", async () => {
  const { run, sent } = standIn(
    { body: {}, status: 200 },
    spendingWhenRules("continue")
  );
  const results = [
    await run(call(markFinished, { asin: "B000000001", finished: true })),
    await run(
      call(rateBook, { asin: "B000000001", overall: 5, title: "Dune" })
    ),
    await run(call(addPlusTitle, { asin: "B000000001" })),
    await run(call(removePlusTitle, { asin: "B000000001" })),
  ];
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered
    );
  }
  assert.equal(sent.length, 0);
});

test("creating and emptying collections and statistics refuse, naming their route, and send nothing", async () => {
  const { run, sent } = standIn({ body: {}, status: 200 });
  const results = [
    await run(call(createCollection, { name: "To read" })),
    await run(
      call(removeFromCollection, { asin: "B000000001", collection: "c1" })
    ),
    await run(call(getStats, {})),
  ];
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered
    );
  }
  assert.equal(sent.length, 0);
});

test("the line of a rating says every field, whatever the review's length", async () => {
  const { run } = standIn({ body: {}, status: 200 });
  const lineOf = async (input: typeof rateBook.input.Type) => {
    const result = await run(call(describeRating, { arguments: input }));
    assert.ok(result._tag === "Success");
    return result.success.summary;
  };
  const plain = {
    account: "work",
    asin: "B000000001",
    overall: 5,
    performance: 4,
    review: "Loved it",
    story: 3,
    title: "Dune",
  };
  assert.equal(
    await lineOf(plain),
    'Rate "Dune" on Audible 5 of 5, performance 4, story 3, with the review "Loved it": other customers can read it. As account "work" (B000000001)'
  );
  assert.deepEqual(
    await unshownFields({
      contract: rateBook,
      crowd: { review: "Loved it. ".repeat(60) },
      held: { asin: "the title names the book; the id is in the call" },
      lineOf,
      plain,
      samples: [
        { account: "home" },
        { overall: 1 },
        { performance: 1 },
        { review: "Too long" },
        { story: 1 },
        { title: "Emma" },
      ],
    }),
    []
  );
});

test("a write takes no field it does not know, and says which", () => {
  // As an agent's call arrives: plain JSON.
  assert.throws(
    () =>
      Schema.decodeUnknownSync(addToWishlist.input)({
        asin: "B000000001",
        shelf: "Later",
      }),
    /it takes no field shelf/u
  );
});
