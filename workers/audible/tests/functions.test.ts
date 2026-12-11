// The reading and writing functions on a test worker with connect standing in: what they ask
// connect to send, and what they make of Audible's answers. No engine, no Audible.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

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
  removePlusTitle,
  removeFromWishlist,
  returnBook,
  searchCatalog,
  setPosition,
  ServiceRefused,
} from "../src/contracts.ts";
import { product, spendingWhenRules, standIn } from "./fixtures.ts";

await test("the library comes back as books with their progress, the summary as plain text", async () => {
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
    call(listLibrary, { limit: 5, status: "unfinished" })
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

await test("positions leave out a book never opened", async () => {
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
      ],
    },
    status: 200,
  });
  const result = await run(
    call(getPositions, { asins: ["B000000001", "B000000002"] })
  );
  assert.equal(sent[0]?.path, "/1.0/annotations/lastpositions");
  assert.equal(sent[0]?.query?.asins, "B000000001,B000000002");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.positions, [
    {
      asin: "B000000001",
      position_ms: 123_456,
      updated_at: "2026-12-07 05:06:00.000",
    },
  ]);
});

await test("a search sends the words, the sort and the page, and gives each title's price and credit", async () => {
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
  assert.deepEqual(result.success.products[0]?.price, {
    credits: 1,
    list: { amount: 20, currency: "EUR" },
    lowest: { amount: 20, currency: "EUR" },
    on_sale: false,
  });
  assert.equal(result.success.products[0]?.in_plus_catalog, true);
});

await test("a search with nothing to search for is refused before anything is sent", async () => {
  const { run, sent } = standIn({ body: {}, status: 200 });
  const result = await run(call(searchCatalog, { page: 1 }));
  assert.equal(result._tag, "Failure");
  assert.equal(sent.length, 0);
});

await test("a title says whether the person owns it: the library's 404 means no", async () => {
  const { run } = standIn((sent) =>
    sent.path.startsWith("/1.0/library/")
      ? { body: { message: "Not found" }, status: 404 }
      : { body: { product: product("B000000004") }, status: 200 }
  );
  const result = await run(call(getBook, { asin: "B000000004" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.owned, false);
  assert.equal(result.success.price?.on_sale, true);
});

await test("the wishlist counts pages from 0 at Audible and from 1 here", async () => {
  const { run, sent } = standIn({
    body: { products: [product("B000000005")], total_results: 1 },
    status: 200,
  });
  const result = await run(call(listWishlist, { page: 1 }));
  assert.equal(sent[0]?.query?.page, "0");
  assert.ok(result._tag === "Success");
  assert.equal(result.success.items[0]?.asin, "B000000005");
});

await test("adding and removing a wishlist title are safe to repeat", async () => {
  const added = standIn({
    body: { message: "Item already exists in the wishlist" },
    status: 400,
  });
  const add = await added.run(call(addToWishlist, { asin: "B000000006" }));
  assert.deepEqual(added.sent[0]?.body, { asin: "B000000006" });
  assert.ok(add._tag === "Success" && add.success.wishlisted);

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

await test("the account says its store and membership, and no credit balance it cannot know", async () => {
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
  const result = await run(call(getAccount, {}));
  assert.equal(sent[0]?.query?.source, "Credit");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    credits: null,
    marketplace: "de",
    membership: {
      next_bill_at: "2027-01-03",
      plan: "Audible Premium Plus",
      price: { amount: 9.95, currency: "EUR" },
      status: "Active",
    },
  });
});

await test("orders keep pre-orders apart, in either way Audible marks them", async () => {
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
  assert.deepEqual(
    result.success.orders.map((order) => order.asins[0]),
    ["B000000007", "B000000008"]
  );
});

await test("bookmarks and returns refuse, naming the route that will serve them, and send nothing", async () => {
  const { run, sent } = standIn(
    { body: {}, status: 200 },
    spendingWhenRules("continue")
  );
  const marks = await run(call(listBookmarks, { asin: "B000000001" }));
  assert.ok(marks._tag === "Failure" && marks.failure instanceof NotOffered);
  assert.match(marks.failure.message, /cde-ta-g7g\.amazon\.com/u);
  const back = await run(
    call(returnBook, { asin: "B000000001", title: "Book B000000001" })
  );
  assert.ok(back._tag === "Failure" && back.failure instanceof NotOffered);
  assert.match(back.failure.route, /web session/u);
  assert.equal(sent.length, 0);
});

await test("setting a position and collections refuse, naming their route, and send nothing", async () => {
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

await test("marking finished, rating and Plus titles refuse, naming their route, and send nothing", async () => {
  const { run, sent } = standIn(
    { body: {}, status: 200 },
    spendingWhenRules("continue")
  );
  const results = [
    await run(call(markFinished, { asin: "B000000001", finished: true })),
    await run(call(rateBook, { asin: "B000000001", overall: 5 })),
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

await test("creating and emptying collections and statistics refuse, naming their route, and send nothing", async () => {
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
