// The functions on a test worker with a stand-in for connect: what they ask connect to send, and
// what they make of Firecrawl's answer. No engine, no connect, no Firecrawl. The answers follow
// Firecrawl's v2 API reference.
import assert from "node:assert/strict";

import { refusedWith, withConnect as connectStandIn } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Layer } from "effect";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import { skipOf } from "../src/answers.ts";
import {
  cancelCrawl,
  extract,
  getCrawl,
  getCredits,
  map,
  search,
  ServiceRefused,
  startCrawl,
  TooManyPages,
  UnexpectedAnswer,
} from "../src/contracts.ts";
import {
  cancelCrawlLive,
  getCrawlLive,
  startCrawlLive,
} from "../src/crawls.ts";
import { settings } from "../src/settings.ts";
import {
  extractLive,
  getCreditsLive,
  mapLive,
  searchLive,
} from "../src/web.ts";

const SETTINGS = {
  crawl_pages: 50,
  crawl_pages_most: 200,
  crawl_read_pages: 2,
  map_links: 500,
  map_links_most: 1000,
  search_read_most: 20,
};

const withConnect = (
  answer: Answer | ((sent: Sent) => Answer),
  tuned: Partial<typeof SETTINGS> = {}
) =>
  connectStandIn(
    serve(
      searchLive,
      extractLive,
      mapLive,
      getCreditsLive,
      startCrawlLive,
      getCrawlLive,
      cancelCrawlLive
    ).pipe(Layer.provide(settings.of({ ...SETTINGS, ...tuned }))),
    answer
  );

const ok = (body: unknown): Answer => ({ body, status: 200 });

test("a search sends the query with Firecrawl's names, and nulls what Firecrawl left out", async () => {
  const { run, sent } = withConnect(
    ok({
      creditsUsed: 2,
      data: {
        news: [{ title: "Launch", url: "https://news.example.org/a" }],
        web: [
          {
            description: "Docs",
            markdown: "# Docs",
            title: "Example",
            url: "https://example.org/",
            unused: "dropped",
          },
        ],
      },
      success: true,
    })
  );
  const result = await run(
    call(search, {
      account: "work",
      include_domains: ["example.org"],
      limit: 3,
      news: true,
      query: "iii engine",
      read: true,
      since: "week",
    })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      body: {
        includeDomains: ["example.org"],
        limit: 3,
        query: "iii engine",
        scrapeOptions: {
          formats: [{ type: "markdown" }],
          onlyMainContent: true,
        },
        sources: [{ type: "web" }, { type: "news" }],
        tbs: "qdr:w",
        timeout: 25_000,
      },
      method: "POST",
      path: "/v2/search",
      service: "firecrawl",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    credits_used: 2,
    news: [
      {
        date: null,
        markdown: null,
        snippet: null,
        title: "Launch",
        url: "https://news.example.org/a",
      },
    ],
    web: [
      {
        description: "Docs",
        markdown: "# Docs",
        title: "Example",
        url: "https://example.org/",
      },
    ],
  });
});

test("a plain search asks for web results only and reads no pages", async () => {
  const { run, sent } = withConnect(ok({ data: {}, success: true }));
  const result = await run(call(search, { query: "iii" }));
  assert.deepEqual(sent[0]?.body, {
    query: "iii",
    sources: [{ type: "web" }],
    timeout: 25_000,
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { credits_used: null, news: [], web: [] });
});

test("extracting asks Firecrawl's model for JSON from the page and returns it with the final address", async () => {
  const schema = {
    properties: { price: { type: "number" } },
    type: "object",
  };
  const { run, sent } = withConnect(
    ok({
      data: {
        json: { price: 12.5 },
        metadata: {
          sourceURL: "https://shop.example.org/p",
          title: ["Widget", "Shop"],
          url: "https://shop.example.org/p/1",
        },
      },
      success: true,
    })
  );
  const result = await run(
    call(extract, {
      prompt: "The price",
      schema,
      url: "https://shop.example.org/p",
    })
  );
  assert.deepEqual(sent[0]?.body, {
    formats: [{ prompt: "The price", schema, type: "json" }],
    onlyMainContent: true,
    timeout: 25_000,
    url: "https://shop.example.org/p",
  });
  assert.equal(sent[0]?.path, "/v2/scrape");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    data: { price: 12.5 },
    title: "Widget",
    url: "https://shop.example.org/p/1",
    warning: null,
  });
});

test("extracting needs a prompt or a schema, and sends nothing without one", async () => {
  const { run, sent } = withConnect(ok({}));
  const result = await run(call(extract, { url: "https://example.org/" }));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});

test("an extract answer without the data is UnexpectedAnswer, not an empty success", async () => {
  const { run } = withConnect(ok({ data: { markdown: "# Page" } }));
  const result = await run(
    call(extract, { prompt: "x", url: "https://example.org/" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
  );
});

test("a map without a limit takes the map_links setting", async () => {
  const { run, sent } = withConnect(
    ok({ links: [{ url: "https://example.org/a" }], success: true })
  );
  const result = await run(
    call(map, { search: "blog", url: "https://example.org" })
  );
  assert.deepEqual(sent[0]?.body, {
    limit: 500,
    search: "blog",
    url: "https://example.org",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    links: [{ description: null, title: null, url: "https://example.org/a" }],
  });
});

test("a crawl without a limit takes the crawl_pages setting and reads pages as Markdown", async () => {
  const { run, sent } = withConnect(
    ok({ id: "0b9e5c1e-crawl", success: true, url: "https://docs.example.org" })
  );
  const result = await run(
    call(startCrawl, {
      exclude_paths: ["blog/.*"],
      url: "https://docs.example.org",
    })
  );
  assert.deepEqual(sent, [
    {
      body: {
        excludePaths: ["blog/.*"],
        limit: 50,
        scrapeOptions: {
          formats: [{ type: "markdown" }],
          onlyMainContent: true,
        },
        url: "https://docs.example.org",
      },
      method: "POST",
      path: "/v2/crawl",
      service: "firecrawl",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { crawl_id: "0b9e5c1e-crawl", limit: 50 });
});

test("a crawl asking more than crawl_pages_most is refused before Firecrawl is asked", async () => {
  const { run, sent } = withConnect(ok({ id: "c" }));
  const result = await run(
    call(startCrawl, { limit: 201, url: "https://docs.example.org" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof TooManyPages
  );
  assert.equal(result.failure.most, 200);
  assert.deepEqual(sent, []);
});

test("a crawl default above the most allowed is lowered to it, not refused", async () => {
  const { run, sent } = withConnect(ok({ id: "c1" }), { crawl_pages_most: 20 });
  const result = await run(
    call(startCrawl, { depth: 0, url: "https://docs.example.org" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.limit, 20);
  assert.deepEqual(sent[0]?.body, {
    limit: 20,
    maxDiscoveryDepth: 0,
    scrapeOptions: { formats: [{ type: "markdown" }], onlyMainContent: true },
    url: "https://docs.example.org",
  });
});

test("a search that would read more results than search_read_most is refused before Firecrawl is asked", async () => {
  const { run, sent } = withConnect(ok({ data: {} }));
  const result = await run(
    call(search, { limit: 15, news: true, query: "iii", read: true })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof TooManyPages
  );
  assert.deepEqual(
    [result.failure.asked, result.failure.most, result.failure.setting],
    [30, 20, "search_read_most"]
  );
  assert.deepEqual(sent, []);
});

test("a search that reads nothing is not limited by search_read_most", async () => {
  const { run, sent } = withConnect(ok({ data: {} }));
  const result = await run(call(search, { limit: 100, query: "iii" }));
  assert.ok(result._tag === "Success");
  assert.equal(sent.length, 1);
});

test("reading a crawl passes after on as Firecrawl's skip, and gives back only where the next part starts", async () => {
  const { run, sent } = withConnect(
    ok({
      completed: 12,
      creditsUsed: 12,
      data: [
        {
          markdown: "# One",
          metadata: {
            sourceURL: "https://docs.example.org/1",
            statusCode: 200,
            title: "One",
          },
        },
      ],
      expiresAt: "2026-12-09T10:00:00Z",
      next: "https://api.firecrawl.dev/v2/crawl/abc?skip=20",
      status: "scraping",
      success: true,
      total: 40,
    })
  );
  const result = await run(call(getCrawl, { after: 10, crawl_id: "abc" }));
  assert.deepEqual(sent, [
    {
      method: "GET",
      path: "/v2/crawl/abc",
      query: { skip: "10" },
      service: "firecrawl",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    completed: 12,
    credits_used: 12,
    expires_at: "2026-12-09T10:00:00Z",
    items: [
      {
        error: null,
        markdown: "# One",
        status_code: 200,
        title: "One",
        url: "https://docs.example.org/1",
      },
    ],
    next_after: 20,
    status: "scraping",
    total: 40,
  });
});

test("a crawl id that is not an id never becomes part of the address", async () => {
  const { run, sent } = withConnect(ok({ status: "cancelled" }));
  const result = await run(call(cancelCrawl, { crawl_id: "../team" }));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});

test("cancelling a crawl deletes it at Firecrawl", async () => {
  const { run, sent } = withConnect(ok({ status: "cancelled" }));
  const result = await run(call(cancelCrawl, { crawl_id: "abc" }));
  assert.equal(sent[0]?.method, "DELETE");
  assert.equal(sent[0]?.path, "/v2/crawl/abc");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { crawl_id: "abc", status: "cancelled" });
});

test("credits come back under the contract's names", async () => {
  const { run, sent } = withConnect(
    ok({
      data: {
        billingPeriodEnd: "2026-12-31T00:00:00Z",
        billingPeriodStart: null,
        planCredits: 3000,
        remainingCredits: 2471,
      },
      success: true,
    })
  );
  const result = await run(call(getCredits, {}));
  assert.equal(sent[0]?.path, "/v2/team/credit-usage");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    period_end: "2026-12-31T00:00:00Z",
    period_start: null,
    plan: 3000,
    remaining: 2471,
  });
});

test("Firecrawl's refusal reaches the caller as a typed failure with its status", async () => {
  const { run } = withConnect({
    body: {
      code: "insufficient_credits",
      error: "Insufficient credits",
      success: false,
    },
    status: 402,
  });
  const result = await run(call(search, { query: "iii" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  // Its status in connect's words, never "Insufficient credits" as the service said it.
  assert.deepEqual(refusedWith(result.failure), {
    code: "other",
    status: 402,
  });
  assert.ok(!result.failure.message.includes("Insufficient credits"));
});

test("only a whole-number skip is taken from Firecrawl's next address", () => {
  assert.equal(skipOf("https://api.firecrawl.dev/v2/crawl/a?skip=30"), 30);
  assert.equal(skipOf(null), null);
  assert.equal(skipOf("not an address"), null);
  assert.equal(skipOf("https://api.firecrawl.dev/v2/crawl/a?skip=-1"), null);
  assert.equal(skipOf("https://api.firecrawl.dev/v2/crawl/a"), null);
});

test("a map asking more links than map_links_most is refused before Firecrawl is asked", async () => {
  const { run, sent } = withConnect(ok({ links: [] }));
  const result = await run(
    call(map, { limit: 5000, url: "https://example.org" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof TooManyPages
  );
  assert.equal(result.failure.setting, "map_links_most");
  assert.deepEqual(sent, []);
});

const page = (n: number) => ({
  markdown: `# ${n}`,
  metadata: { url: `https://docs.example.org/${n}` },
});

test("reading a crawl hands out crawl_read_pages pages and asks Firecrawl from after them next", async () => {
  const { run } = withConnect(
    ok({
      data: [page(1), page(2), page(3)],
      next: "https://api.firecrawl.dev/v2/crawl/abc?skip=40",
      status: "completed",
    })
  );
  const result = await run(call(getCrawl, { after: 4, crawl_id: "abc" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.items.map((item) => item.url),
    ["https://docs.example.org/1", "https://docs.example.org/2"]
  );
  assert.equal(result.success.next_after, 6);
  assert.equal(result.success.completed, null);
});
