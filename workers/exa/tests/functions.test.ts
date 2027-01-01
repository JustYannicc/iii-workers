// The functions on a test worker with a stand-in for connect: what they ask connect to send, and
// what they make of Exa's answer. No engine, no connect, no Exa. The answers are shaped as Exa's
// OpenAPI document (exa.ai/docs/exa-spec.yaml) describes them.
import assert from "node:assert/strict";

import { refusedWith, withConnect } from "connect/testing";
import type { Answer } from "connect/testing";
import { Layer, Schema } from "effect";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import {
  answer,
  readPages,
  search,
  ServiceRefused,
  TooManyPages,
} from "../src/contracts.ts";
import { answerLive, readPagesLive, searchLive } from "../src/functions.ts";
import { exa } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import type { ExaSettings } from "../src/settings.ts";

// The defaults a fresh engine stores, as the settings schema declares them.
const defaults: ExaSettings = Schema.decodeUnknownSync(settings.schema)({});

const exaWith = (
  reply: Answer,
  changed: Partial<ExaSettings> = {}
): ReturnType<typeof withConnect> =>
  withConnect(
    serve(searchLive, answerLive, readPagesLive).pipe(
      Layer.provide(settings.of({ ...defaults, ...changed }))
    ),
    reply
  );

test("a search sends the query with the settings' defaults and keeps the contract's fields", async () => {
  const { run, sent } = exaWith({
    body: {
      costDollars: { search: { neural: 0.005 }, total: 0.005 },
      requestId: "r1",
      results: [
        {
          author: null,
          highlights: ["Rust's borrow checker"],
          id: "https://example.com/a",
          publishedDate: "2026-03-01T00:00:00.000Z",
          title: "A",
          url: "https://example.com/a",
        },
        { title: null, url: "https://example.com/b" },
      ],
      searchTime: 812,
    },
    status: 200,
  });
  const result = await run(
    call(search, { account: "work", query: "posts about Rust" })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      body: {
        contents: { highlights: true },
        numResults: 10,
        query: "posts about Rust",
        type: "auto",
      },
      method: "POST",
      path: "/search",
      service: "exa",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    cost_dollars: 0.005,
    more: false,
    results: [
      {
        highlights: ["Rust's borrow checker"],
        published: "2026-03-01T00:00:00.000Z",
        title: "A",
        url: "https://example.com/a",
      },
      { url: "https://example.com/b" },
    ],
  });
});

test("a deep search asking for text passes every filter and returns Exa's synthesis", async () => {
  const { run, sent } = exaWith(
    {
      body: {
        output: { content: "Three vendors lead.", grounding: [] },
        results: [
          { text: "Full text", title: "C", url: "https://example.com/c" },
        ],
      },
      status: 200,
    },
    { searchContents: "none", searchType: "lite" }
  );
  const result = await run(
    call(search, {
      category: "news",
      contents: "text",
      exclude_domains: ["spam.example"],
      include_domains: ["example.com"],
      location: "CH",
      max_characters: 500,
      published_after: "2026-01-01",
      published_before: "2026-12-31T18:00:00+01:00",
      query: "vector database vendors",
      results: 3,
      type: "deep",
    })
  );
  assert.deepEqual(sent[0]?.body, {
    category: "news",
    contents: { text: { maxCharacters: 500 } },
    endPublishedDate: "2026-12-31T18:00:00+01:00",
    excludeDomains: ["spam.example"],
    includeDomains: ["example.com"],
    numResults: 3,
    query: "vector database vendors",
    startPublishedDate: "2026-01-01T00:00:00.000Z",
    type: "deep",
    userLocation: "CH",
  });
  assert.equal(sent[0]?.account, undefined);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    results: [{ text: "Full text", title: "C", url: "https://example.com/c" }],
    more: false,
    synthesis: "Three vendors lead.",
  });
});

test("a search with no contents tells Exa to send neither text nor highlights", async () => {
  const { run, sent } = exaWith(
    { body: { results: [] }, status: 200 },
    { searchContents: "none" }
  );
  const result = await run(call(search, { query: "anything" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(sent[0]?.body, {
    contents: { highlights: false, text: false },
    numResults: 10,
    query: "anything",
    type: "auto",
  });
});

test("an answer sends the question with the model and instructions, and names its sources", async () => {
  const { run, sent } = exaWith(
    {
      body: {
        answer: "Canberra.",
        citations: [
          {
            author: null,
            id: "x",
            publishedDate: "2025-05-05T00:00:00.000Z",
            title: "Australia",
            url: "https://example.org/au",
          },
        ],
        costDollars: { total: 0.01 },
      },
      status: 200,
    },
    { answerModel: "exa-pro" }
  );
  const result = await run(
    call(answer, {
      instructions: "One word.",
      query: "What is the capital of Australia?",
    })
  );
  assert.deepEqual(sent[0]?.body, {
    model: "exa-pro",
    query: "What is the capital of Australia?",
    systemPrompt: "One word.",
  });
  assert.equal(sent[0]?.path, "/answer");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    answer: "Canberra.",
    citations: [
      {
        published: "2025-05-05T00:00:00.000Z",
        title: "Australia",
        url: "https://example.org/au",
      },
    ],
    cost_dollars: 0.01,
  });
});

test("reading pages asks for Exa's stored copies only, returns their text and says which ones Exa could not give, and why", async () => {
  const { run, sent } = exaWith({
    body: {
      results: [{ text: "Hello", title: "A", url: "https://example.com/a" }],
      statuses: [
        { id: "https://example.com/a", source: "cached", status: "success" },
        {
          error: { httpStatusCode: 404, tag: "CRAWL_NOT_FOUND" },
          id: "https://example.com/gone",
          status: "error",
        },
        { error: null, id: "https://example.com/odd", status: "error" },
      ],
    },
    status: 200,
  });
  const result = await run(
    call(readPages, {
      urls: [
        "https://example.com/a",
        "https://example.com/gone",
        "https://example.com/odd",
      ],
    })
  );
  assert.deepEqual(sent[0]?.body, {
    maxAgeHours: -1,
    text: { maxCharacters: 20_000 },
    urls: [
      "https://example.com/a",
      "https://example.com/gone",
      "https://example.com/odd",
    ],
  });
  assert.equal(sent[0]?.path, "/contents");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    missed: [
      { reason: "CRAWL_NOT_FOUND, HTTP 404", url: "https://example.com/gone" },
      { reason: "no reason given", url: "https://example.com/odd" },
    ],
    pages: [{ text: "Hello", title: "A", url: "https://example.com/a" }],
  });
});

test("reading pages Exa gave nothing for, with no cost reported, is an answer with every page missed", async () => {
  const { run, sent } = exaWith({
    body: {
      statuses: [
        {
          error: { httpStatusCode: 403, tag: "CRAWL_FORBIDDEN" },
          id: "https://example.com/private",
          status: "error",
        },
      ],
    },
    status: 200,
  });
  const result = await run(
    call(readPages, {
      max_characters: 1000,
      urls: ["https://example.com/private"],
    })
  );
  assert.deepEqual(sent[0]?.body, {
    maxAgeHours: -1,
    text: { maxCharacters: 1000 },
    urls: ["https://example.com/private"],
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    missed: [
      {
        reason: "CRAWL_FORBIDDEN, HTTP 403",
        url: "https://example.com/private",
      },
    ],
    pages: [],
  });
});

test("a search Exa would refuse for its category is refused before anything is sent or spent", async () => {
  const { run, sent } = exaWith({ body: { results: [] }, status: 200 });
  const dated = await run(
    call(search, {
      category: "people",
      published_after: "2026-01-01",
      query: "founders",
    })
  );
  const excluding = await run(
    call(search, {
      category: "people",
      exclude_domains: ["example.com"],
      query: "founders",
    })
  );
  const allowed = await run(
    call(search, {
      category: "company",
      exclude_domains: ["example.com"],
      query: "vendors",
    })
  );
  assert.equal(dated._tag, "Failure");
  assert.equal(excluding._tag, "Failure");
  assert.equal(allowed._tag, "Success");
  assert.equal(sent.length, 1);
});

test("the description connect keeps sends the key in x-api-key to Exa's API only, and checks it with a page read that names no page", () => {
  assert.deepEqual(exa.service, {
    api: {
      base_url: "https://api.exa.ai",
      check: {
        accepted: { field: "tag", values: ["INVALID_REQUEST_BODY"] },
        body: {},
        method: "POST",
        path: "/contents",
        status: 400,
      },
      key_check: { paths: ["/search", "/answer", "/contents"] },
      limits: {
        headers: [],
        published:
          "allows 10 searches a second on its Starter plan, and more on others",
      },
    },
    auth: { in: "header", name: "x-api-key", type: "api_key" },
    connecting: {
      plans_url: "https://exa.ai/pricing",
      key_from: {
        how: "In Exa's dashboard, API Keys, then Create key.",
        url: "https://dashboard.exa.ai/api-keys",
      },
    },
    id: "exa",
    name: "Exa",
    vendor_reads: ["exa::web::search", "exa::web::answer"],
    vendor_sites: ["exa.ai/search"],
  });
});

test("Exa refusing a call, as when the team is out of credits, reaches the caller with its status", async () => {
  const { run } = exaWith({
    body: {
      error: "You have exceeded your credits limit",
      requestId: "r9",
      tag: "NO_MORE_CREDITS",
    },
    status: 402,
  });
  const result = await run(call(search, { query: "anything" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  // Its status in connect's words, never "credits limit" as the service said it.
  assert.deepEqual(refusedWith(result.failure), {
    code: "other",
    status: 402,
  });
  assert.ok(!result.failure.message.includes("credits limit"));
});

test("an answer that is not Exa's shape is a typed failure, not a guess", async () => {
  const { run } = exaWith({ body: { answer: { nested: true } }, status: 200 });
  const result = await run(call(answer, { query: "anything" }));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "UnexpectedAnswer");
});

test("a call asking for more pages than the setting allows sends nothing, and one at the limit goes out", async () => {
  const urls = Array.from(
    { length: 4 },
    (_, index) => `https://example.com/${index}`
  );
  for (const { asked, over } of [
    { asked: 4, over: true },
    { asked: 3, over: false },
  ]) {
    const { run, sent } = exaWith(
      { body: { results: [] }, status: 200 },
      { pagesMost: 3 }
    );
    for (const result of [
      // oxlint-disable-next-line no-await-in-loop -- one stand-in after the other
      await run(call(search, { query: "posts", results: asked })),
      // oxlint-disable-next-line no-await-in-loop -- one stand-in after the other
      await run(call(readPages, { urls: urls.slice(0, asked) })),
    ]) {
      assert.equal(
        result._tag === "Failure" && result.failure instanceof TooManyPages,
        over
      );
      if (result._tag === "Failure" && result.failure instanceof TooManyPages) {
        assert.equal(result.failure.most, 3);
        assert.match(
          result.failure.how,
          /at most `most` results; to find others, change the query/u
        );
        assert.match(result.failure.how, /split `urls`/u);
      }
    }
    assert.equal(sent.length, over ? 0 : 2);
  }
});

test("a search that names no number stays under the limit instead of failing", async () => {
  const { run, sent } = exaWith(
    { body: { results: [] }, status: 200 },
    { pagesMost: 3 }
  );
  const result = await run(call(search, { query: "posts" }));
  assert.equal(result._tag, "Success");
  assert.deepEqual(
    sent.map(({ body }) =>
      Schema.decodeUnknownSync(Schema.Struct({ numResults: Schema.Int }))(body)
    ),
    [{ numResults: 3 }]
  );
});

test("a full search and a page at the text budget warn independently", async () => {
  const url = "https://example.com/a";
  const response = {
    body: { results: [{ text: "x".repeat(100), url }] },
    status: 200,
  };
  const found = await exaWith(response).run(
    call(search, {
      contents: "text",
      max_characters: 100,
      query: "posts",
      results: 1,
    })
  );
  assert.ok(found._tag === "Success");
  assert.equal(found.success.more, true);
  assert.equal(found.success.results[0]?.text_possibly_cut_off, true);
  const read = await exaWith(response, { pageCharacters: 100 }).run(
    call(readPages, { urls: [url] })
  );
  assert.ok(read._tag === "Success");
  assert.equal(read.success.pages[0]?.text_possibly_cut_off, true);
});
