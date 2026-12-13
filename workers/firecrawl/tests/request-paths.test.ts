// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import { Layer } from "effect";
import type { Effect } from "effect";
import { call, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { cancelCrawl, getCrawl } from "../src/contracts.ts";
import { cancelCrawlLive, getCrawlLive } from "../src/crawls.ts";
import { settings } from "../src/settings.ts";

const functions = serve(getCrawlLive, cancelCrawlLive).pipe(
  Layer.provide(
    settings.of({
      crawl_pages: 50,
      crawl_pages_most: 200,
      crawl_read_pages: 2,
      map_links: 500,
      map_links_most: 1000,
      search_read_most: 20,
    })
  )
);

// Ids are letters, digits, _ and - (connect/service's Id), so nothing in them needs encoding.
const ID = "Crawl_1-a";

/** What a case is, the call it makes, and the requests that call sends, in order. */
type Case = readonly [
  string,
  Effect.Effect<unknown, unknown, IIIWorker>,
  readonly string[],
];

const cases: readonly Case[] = [
  [
    "getting a crawl",
    call(getCrawl, { account: "work", crawl_id: ID }),
    ["GET /v2/crawl/Crawl_1-a"],
  ],
  [
    "getting a crawl's next pages",
    call(getCrawl, { account: "work", after: 4, crawl_id: "c1" }),
    ["GET /v2/crawl/c1?skip=4"],
  ],
  [
    "cancelling a crawl",
    call(cancelCrawl, { account: "work", crawl_id: ID }),
    ["DELETE /v2/crawl/Crawl_1-a"],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(functions, { body: {}, status: 200 });
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
