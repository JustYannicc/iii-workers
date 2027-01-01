// The real handlers and connect's tool client, with Google's published schemas and made-up data.
import "iii-effect/private";
import assert from "node:assert/strict";

import { getAccount } from "connect/contracts";
import {
  askedAtEveryStep,
  toolReply,
  toolStandIn,
  withConnect,
} from "connect/testing";
import type { ToolReply, ToolWorld } from "connect/testing";
import { Route } from "connect/tools";
import { Effect, Layer, Result, Schema } from "effect";
import { bytesOf, MOST_BYTES } from "google-suite/answer-size";
import {
  docsTools as published,
  googleBlocked,
  googleDeclined,
} from "google-suite/testing/tools";
import { call, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  countDocument,
  findText,
  getDocument,
  getText,
  listComments,
  listSuggestions,
} from "../src/contracts.ts";
import { docsTools as tools } from "../src/fetch.ts";
import { THERE } from "./approvals.ts";
import { DOCUMENT, documentWith, functions, textRun } from "./fixture.ts";

const input = { account: "work", document_id: "doc1" };
const plain = { documentId: "doc1" };
const threads = {
  ...plain,
  commentsIncluded: true,
  suggestionsViewMode: "SUGGESTIONS_INLINE",
};
const json = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Json)
);
const answer = () => toolReply.answers({ content: json(THERE) });

const readWith = (
  reply: ToolReply = answer(),
  route: "tools" | "unknown" = "tools"
) => {
  const stand = toolStandIn({ answer: () => reply, published, tools });
  let lookups = 0;
  const { run, sent: toApi } = withConnect(
    Layer.mergeAll(functions(), stand.door),
    { body: THERE, status: 200 },
    {
      account: { agents_use: route },
      intercept: ({ functionId }, proceed) => {
        if (functionId === getAccount.id) {
          lookups += 1;
        }
        return proceed;
      },
      service: tools.service,
    }
  );
  return { ...stand, lookups: () => lookups, run, toApi };
};

type Case = readonly [
  string,
  Effect.Effect<unknown, unknown, IIIWorker>,
  object,
];

const reads: readonly Case[] = [
  [
    "structure",
    call(getDocument, {
      ...input,
      suggestions_view_mode: "PREVIEW_WITHOUT_SUGGESTIONS",
    }),
    { ...plain, suggestionsViewMode: "PREVIEW_WITHOUT_SUGGESTIONS" },
  ],
  [
    "nested tab",
    call(getText, {
      ...input,
      suggestions_view_mode: "PREVIEW_SUGGESTIONS_ACCEPTED",
      tab_id: "t.notes",
    }),
    { ...plain, suggestionsViewMode: "PREVIEW_SUGGESTIONS_ACCEPTED" },
  ],
  ["header", call(getText, { ...input, segment_id: "kix.header1" }), plain],
  ["word count", call(countDocument, input), plain],
  ["matches", call(findText, { ...input, find: "CELL" }), plain],
  [
    "comments",
    call(listComments, {
      ...input,
      after: "|c1",
      status: "OPEN",
      tab_id: "t.0",
    }),
    threads,
  ],
  ["suggestions", call(listSuggestions, { ...input, status: "OPEN" }), threads],
];

for (const [name, read, args] of reads) {
  test(`${name} comes from one read_doc and agrees with the API`, async () => {
    const stand = readWith();
    const actual = await stand.run(read);
    assert.deepEqual(stand.sent, [
      { account: "work", arguments: args, tool: "read_doc" },
    ]);
    assert.equal(stand.lookups(), 1);
    assert.deepEqual([...stand.faults, ...stand.toApi], []);
    assert.ok(Result.isSuccess(actual), String(actual));
    const api = toolStandIn({ answer, published, tools });
    const { run, sent } = withConnect(Layer.mergeAll(functions(), api.door), {
      body: THERE,
      status: 200,
    });
    const expected = await run(read);
    assert.ok(Result.isSuccess(expected), String(expected));
    assert.deepEqual(actual.success, expected.success);
    assert.equal(sent.length, 1);
    assert.deepEqual(api.sent, []);
  });
}

test("a question before any read reaches the caller and the same read can resume", async () => {
  const options = {
    answer,
    published,
    tools,
    world: (door: ReturnType<typeof toolStandIn>["door"]): ToolWorld => {
      const layer = Layer.mergeAll(
        functions().pipe(Layer.provide(Layer.succeed(Route, "tools"))),
        door
      ).pipe(Layer.provideMerge(testLayer()));
      return {
        run: async (effect) =>
          await Effect.runPromise(
            Effect.result(effect).pipe(Effect.provide(layer))
          ),
      };
    },
  };
  assert.equal(await askedAtEveryStep(getDocument, input, options), 1);
  assert.equal(await askedAtEveryStep(getText, input, options), 1);
  assert.equal(await askedAtEveryStep(countDocument, input, options), 1);
  assert.equal(
    await askedAtEveryStep(findText, { ...input, find: "Hello" }, options),
    1
  );
  assert.equal(await askedAtEveryStep(listComments, input, options), 1);
  assert.equal(await askedAtEveryStep(listSuggestions, input, options), 1);
});

test.each([
  ["person", googleDeclined],
  ["administrator", googleBlocked],
  ["limit", toolReply.http(429)],
  ["unavailable", toolReply.breaks],
] as const)(
  "a refused or unanswered read stays off the API (%s)",
  async (why, reply) => {
    const stand = readWith(reply);
    const result = await stand.run(call(getText, input));
    assert.ok(Result.isFailure(result));
    const { failure } = result;
    if (why === "unavailable") {
      assert.equal(failure._tag, "ServiceUnavailable");
    } else {
      assert.ok(failure._tag === "ToolRefused");
      assert.equal(failure.by, why);
      assert.equal(failure.may_have_run, undefined);
    }
    assert.doesNotMatch(failure.message, /Google's words/u);
    assert.equal(stand.sent.length, 1);
    assert.deepEqual([...stand.faults, ...stand.toApi], []);
  }
);

test("when connect cannot say which way, nothing goes to Google", async () => {
  const stand = readWith(answer(), "unknown");
  const result = await stand.run(call(countDocument, input));
  assert.ok(Result.isFailure(result));
  assert.equal(result.failure._tag, "ServiceUnavailable");
  assert.deepEqual([...stand.sent, ...stand.toApi], []);
});

test("a document in JSON text reads the same, even though the published schema says object", async () => {
  const stand = readWith(
    toolReply.answers({ content: JSON.stringify(DOCUMENT) })
  );
  const result = await stand.run(call(getDocument, input));
  assert.ok(Result.isSuccess(result));
  assert.deepEqual(
    result.success.content,
    DOCUMENT.tabs[0]?.documentTab.body.content
  );
  assert.deepEqual(stand.toApi, []);
  assert.deepEqual(stand.faults, [
    "read_doc: the test's answer /content: is no object",
  ]);
});

test.each([
  {},
  { content: {} },
  { content: { ...DOCUMENT, documentId: "another" } },
  { content: { ...DOCUMENT, tabs: [] } },
  { content: { ...DOCUMENT, title: ["Garden plans"] } },
  {
    content: {
      ...DOCUMENT,
      tabs: [{ tabProperties: { tabId: "t.0", title: "Tab" } }],
    },
  },
  { content: { ...documentWith([{}]).body, documentId: "doc1" } },
  {
    content: {
      ...documentWith([{ endIndex: 2, paragraph: {} }]).body,
      documentId: "doc1",
    },
  },
])(
  "unreadable content fails without quoting the document or counting it as empty (%#)",
  async (given) => {
    const stand = readWith(toolReply.answers(json(given)));
    const result = await stand.run(call(countDocument, input));
    assert.ok(Result.isFailure(result));
    assert.equal(result.failure._tag, "UnexpectedAnswer");
    assert.doesNotMatch(
      result.failure.message,
      /Garden plans|Hello|Notes|another/u
    );
    assert.deepEqual([...stand.faults, ...stand.toApi], []);
  }
);

test("an absent list is not evidence there are no threads", async () => {
  const stand = readWith(toolReply.answers({ content: json(DOCUMENT) }));
  const comments = await stand.run(call(listComments, input));
  const suggestions = await stand.run(call(listSuggestions, input));
  for (const result of [comments, suggestions]) {
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "UnexpectedAnswer");
  }
  assert.deepEqual([...stand.faults, ...stand.toApi], []);
});

test("a long paragraph resumes at the same index on both ways and fits with the title and tabs", async () => {
  const text = `${"漢".repeat(30_000)}\n`;
  const document = documentWith([
    {
      startIndex: 1,
      endIndex: 1 + text.length,
      paragraph: { elements: [textRun(1, text)] },
    },
  ]);
  const stand = readWith(toolReply.answers({ content: json(document.body) }));
  const api = withConnect(functions(), document);
  const first = call(getText, { document_id: "doc2" });
  const start = await stand.run(first);
  assert.ok(Result.isSuccess(start), String(start));
  assert.deepEqual(start, await api.run(first));
  const { next_index, paragraphs } = start.success;
  assert.ok(next_index !== null && next_index > 1);
  assert.ok(bytesOf(JSON.stringify(start.success)) < MOST_BYTES);
  const second = call(getText, { document_id: "doc2", from_index: next_index });
  const end = await stand.run(second);
  assert.ok(Result.isSuccess(end));
  assert.deepEqual(end, await api.run(second));
  assert.equal(end.success.next_index, null);
  assert.equal(
    [...paragraphs, ...end.success.paragraphs]
      .map((line) => line.text)
      .join(""),
    text
  );
  assert.deepEqual([...stand.faults, ...stand.toApi], []);
});

test("empty threads and an absent revision are read without guessing an id", async () => {
  const document = {
    documentId: "doc1",
    tabs: DOCUMENT.tabs,
    title: "Draft",
    comments: [],
    suggestions: [],
  };
  const stand = readWith(toolReply.answers({ content: json(document) }));
  const comments = await stand.run(call(listComments, input));
  const suggestions = await stand.run(call(listSuggestions, input));
  assert.ok(Result.isSuccess(comments) && Result.isSuccess(suggestions));
  assert.deepEqual(comments.success.comments, []);
  assert.deepEqual(suggestions.success.suggestions, []);
  assert.equal(comments.success.revision_id, null);
  assert.equal(suggestions.success.revision_id, null);
  assert.deepEqual([...stand.faults, ...stand.toApi], []);
});

test("an invalid document id reaches neither the API nor the tool", async () => {
  const stand = readWith();
  const result = await stand.run(call(getText, { document_id: "../x" }));
  assert.ok(Result.isFailure(result));
  assert.deepEqual([...stand.sent, ...stand.toApi], []);
});
