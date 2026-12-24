// A crawl spends credits, so it runs only on the person's approval of exactly that call.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { Layer, Schema } from "effect";
import { call, serve } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn, unshownFields } from "person-approval/testing";
import { test } from "vitest";

import { describeCrawl, startCrawl, TooManyPages } from "../src/contracts.ts";
import { describeCrawlLive, startCrawlLive } from "../src/crawls.ts";
import { settings } from "../src/settings.ts";

const gate = new GateStandIn();
const functions = serve(startCrawlLive, describeCrawlLive, gate.consume).pipe(
  Layer.provide(
    settings.of({
      crawl_pages_most: 200,
      crawl_read_pages: 2,
      map_links: 500,
      map_links_most: 1000,
      search_read_most: 20,
    })
  )
);
const answer = (_sent: Sent) => ({ body: { id: "crawl-1" }, status: 200 });

/** A call an agent makes, which the person approved unless said otherwise. */
const asked = async <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  allowed = true
) => {
  const { run, sent } = withConnect(functions, answer, {
    caller: { worker: "harness" },
  });
  if (allowed) {
    gate.allow(spec, input, "s_1");
  }
  const result = await run(
    call(spec, input, { metadata: { __harness_session: "s_1" } })
  );
  return { result, sent };
};

const lineOf = async <I>(
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  input: I
) => {
  const { run } = withConnect(functions, answer);
  const result = await run(call(describe, { arguments: input }));
  assert.ok(result._tag === "Success");
  assert.ok(result.success.summary.length <= 256, result.success.summary);
  return result.success.summary;
};

interface Shown<I> {
  readonly crowd?: Partial<I>;
  readonly held?: Readonly<Record<string, string>>;
  readonly plain: I;
  readonly samples: readonly Partial<I>[];
}

/** Every field is in the line, each change of one on its own changes it, and `crowd` hides none. */
const showsEach = async <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: Parameters<typeof lineOf<I>>[0],
  { crowd = {}, held = {}, plain, samples }: Shown<I>
) => {
  assert.deepEqual(
    await unshownFields({
      contract,
      crowd,
      held,
      lineOf: async (input) => await lineOf(describe, input),
      plain,
      samples,
    }),
    []
  );
};

const crawl = {
  account: "work",
  exclude_paths: ["blog/.*"],
  limit: 50,
  url: "https://docs.example.org",
};

test("an approved crawl reads pages as Markdown, up to its limit", async () => {
  const { result, sent } = await asked(startCrawl, { ...crawl, depth: 0 });
  assert.deepEqual(sent.map(wentTo), ["POST /v2/crawl"]);
  assert.deepEqual(sent[0]?.body, {
    excludePaths: ["blog/.*"],
    limit: 50,
    maxDiscoveryDepth: 0,
    scrapeOptions: { formats: [{ type: "markdown" }], onlyMainContent: true },
    url: "https://docs.example.org",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { crawl_id: "crawl-1", limit: 50 });
});

test("pages of a PDF past pdf_pages are not read, and images still are", async () => {
  const { sent } = await asked(startCrawl, { ...crawl, pdf_pages: 5 });
  assert.deepEqual(sent[0]?.body, {
    excludePaths: ["blog/.*"],
    limit: 50,
    scrapeOptions: {
      formats: [{ type: "markdown" }],
      onlyMainContent: true,
      parsers: [{ maxPages: 5, type: "pdf" }, "image"],
    },
    url: "https://docs.example.org",
  });
});

test("nothing is crawled without the approval, or past crawl_pages_most", async () => {
  const held = await asked(startCrawl, crawl, false);
  assert.ok(held.result._tag === "Failure");
  assert.equal(held.result.failure._tag, "NeedsPersonApproval");
  const many = await asked(startCrawl, { ...crawl, limit: 201 });
  assert.ok(
    many.result._tag === "Failure" &&
      many.result.failure instanceof TooManyPages
  );
  assert.equal(many.result.failure.most, 200);
  assert.deepEqual([...held.sent, ...many.sent], []);
});

test("the line says what is crawled and the most it can cost, field by field", async () => {
  assert.equal(
    await lineOf(describeCrawl, crawl),
    'Crawl "https://docs.example.org" (not "blog/.*"): up to 50 pages, one Firecrawl credit each, one more for each page of a PDF. With auto top-up on, Firecrawl charges the card for more. As account "work"'
  );
  await showsEach(startCrawl, describeCrawl, {
    plain: crawl,
    samples: [
      { account: "home" },
      { depth: 0 },
      { depth: 3 },
      { entire_domain: true },
      { exclude_paths: [] },
      { include_paths: ["docs/.*"] },
      { limit: 51 },
      { pdf_pages: 5 },
      { sitemap: "skip" },
      { subdomains: true },
      { url: "https://example.org" },
    ],
  });
  // Nothing is filtered by an empty list, and one of a thing is said as one.
  assert.match(
    await lineOf(describeCrawl, {
      ...crawl,
      depth: 1,
      exclude_paths: [],
      include_paths: [],
      limit: 1,
      pdf_pages: 5,
    }),
    /^Crawl "https:\/\/docs\.example\.org" \(1 link deep\): up to 1 page, .* page of a PDF \(at most 5 read of each\)\. With/u
  );
  // An ordinary address with its filters fits.
  assert.match(
    await lineOf(describeCrawl, {
      ...crawl,
      include_paths: ["docs/.*"],
      url: "https://docs.example.org/en/latest/guides/index.html",
    }),
    /^Crawl /u
  );
  const long = await asked(
    startCrawl,
    { ...crawl, include_paths: ["docs/.*".repeat(40)] },
    false
  );
  assert.ok(long.result._tag === "Failure");
  assert.notEqual(long.result.failure._tag, "NeedsPersonApproval");
  assert.match(
    await lineOf(describeCrawl, {
      ...crawl,
      include_paths: ["docs/.*".repeat(40)],
    }),
    /^This will be refused: /u
  );
});

test("a field it does not take is refused by its name, before anyone is asked", async () => {
  const { run, sent } = withConnect(functions, answer);
  const loose = defineFunction({ ...startCrawl, input: Schema.Unknown });
  const result = await run(call(loose, { ...crawl, colour: "red" }));
  assert.ok(result._tag === "Failure");
  assert.match(result.failure.message, /takes no field colour/u);
  assert.deepEqual(sent, []);
});
