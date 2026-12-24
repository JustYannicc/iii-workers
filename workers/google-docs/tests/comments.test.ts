// Comments and suggestions on a test worker with a stand-in for connect: reading them with
// comments included. What changes them is in asks.test.ts.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import { test } from "vitest";

import {
  appendText,
  batchUpdate,
  deleteTab,
  insertPerson,
  listComments,
  listSuggestions,
} from "../src/contracts.ts";
import { allHandlers } from "../src/functions.ts";
import { functions } from "./fixture.ts";

/** The same function called without its input's types, as an agent calls it. */
const untyped = ({ id }: { readonly id: string }) =>
  defineFunction({
    description: "As the engine passes it on.",
    id,
    input: Schema.Unknown,
    output: Schema.Unknown,
  });

const post = (id: string, content: string, extra: object = {}) => ({
  author: { displayName: "Ada", me: false },
  content,
  createTime: "2026-12-08T09:00:00Z",
  postId: id,
  ...extra,
});

// As documents.get answers with commentsViewMode COMMENTS_VIEW_MODE_INCLUDED.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#Document
const WITH_THREADS = {
  body: {
    comments: [
      {
        anchorId: "kix.a1",
        commentId: "c1",
        headPost: post("p1", "Is this right?"),
        plainTextQuote: "Hello",
        replies: [post("p2", "Yes", { author: { me: true } })],
        status: "OPEN",
      },
      {
        anchorId: "kix.a2",
        commentId: "c2",
        headPost: post("p3", "Done"),
        status: "RESOLVED",
      },
    ],
    documentId: "doc1",
    revisionId: "rev1",
    suggestions: [
      {
        headPost: post("p4", ""),
        status: "OPEN",
        suggestionId: "suggest.1",
        summaryText: "Add: tomatoes",
      },
    ],
    tabs: [
      {
        documentTab: {
          body: { content: [] },
          commentAnchors: {
            "kix.a1": {
              anchorId: "kix.a1",
              ranges: [{ endIndex: 6, startIndex: 1, tabId: "t.0" }],
            },
          },
        },
        tabProperties: { index: 0, tabId: "t.0", title: "Tab 1" },
      },
    ],
    title: "Garden plans",
  },
  status: 200,
};

test("comments are read with comments included and suggestions inline, with where each sits", async () => {
  const { run, sent } = withConnect(functions(), WITH_THREADS);
  const result = await run(
    call(listComments, { document_id: "doc1", status: "OPEN" })
  );
  assert.deepEqual(sent[0]?.query, {
    commentsViewMode: "COMMENTS_VIEW_MODE_INCLUDED",
    includeTabsContent: "true",
    suggestionsViewMode: "SUGGESTIONS_INLINE",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    comments: [
      {
        comment_id: "c1",
        head: {
          action: null,
          assignee_email: null,
          author: "Ada",
          author_is_me: false,
          content: "Is this right?",
          created_at: "2026-12-08T09:00:00Z",
          deleted: false,
          post_id: "p1",
          updated_at: null,
        },
        quote: "Hello",
        ranges: [
          { end_index: 6, segment_id: null, start_index: 1, tab_id: "t.0" },
        ],
        replies: [
          {
            action: null,
            assignee_email: null,
            author: null,
            author_is_me: true,
            content: "Yes",
            created_at: "2026-12-08T09:00:00Z",
            deleted: false,
            post_id: "p2",
            updated_at: null,
          },
        ],
        replies_cut: false,
        status: "OPEN",
      },
    ],
    cut: false,
    next: null,
    revision_id: "rev1",
    title: "Garden plans",
  });
});

test("suggestions are read with what they change", async () => {
  const { run } = withConnect(functions(), WITH_THREADS);
  const result = await run(call(listSuggestions, { document_id: "doc1" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.suggestions.length, 1);
  assert.equal(result.success.suggestions[0]?.suggestion_id, "suggest.1");
  assert.equal(result.success.suggestions[0]?.summary, "Add: tomatoes");
});

const schemaText = (schema: Schema.Top) =>
  JSON.stringify(Schema.toJsonSchemaDocument(schema));
/** The input and answer of every function served, as its JSON schemas say them. */
const served = allHandlers.map(({ spec }) => ({
  answer: schemaText(spec.output),
  id: spec.id,
  input: schemaText(spec.input),
  reads: spec.readOnly === true,
}));

/** Making a document, mentioning a person, and two that refuse every call. */
const CHANGE_NO_DOCUMENT: ReadonlySet<string> = new Set([
  "google-docs::documents::create",
  // It asks first, and has no such field to give.
  "google-docs::person-chips::insert",
  "google-docs::tabs::duplicate",
  "google-docs::versions::restore",
]);

test("no edit drops a request to be a suggestion: each says that it takes only false", () => {
  // An edit answers the document's new revision; the threads have functions of their own.
  const edits = served.filter(
    ({ answer, id, reads }) =>
      !reads &&
      answer.includes('"revision_id"') &&
      !/::(?:comments|suggestions|reactions)::/u.test(id) &&
      !CHANGE_NO_DOCUMENT.has(id)
  );
  assert.ok(edits.length > 40, `${edits.length} edits`);
  const loose = edits.filter(
    ({ input }) =>
      !/"suggest":\{[^}]*"(?:const":false|enum":\[false\])/u.test(input)
  );
  assert.deepEqual(
    loose.map(({ id }) => id),
    []
  );
});

test("an edit asked to be a suggestion is refused, never made as an edit", async () => {
  const { run, sent } = withConnect(functions(), WITH_THREADS);
  const asked = [
    { id: appendText.id, input: { text: "x" } },
    { id: deleteTab.id, input: { tab_id: "t.1" } },
    {
      id: insertPerson.id,
      input: { document_title: "Garden plans", email: "ada@example.com" },
    },
    { id: batchUpdate.id, input: { requests: [{ insertText: {} }] } },
  ];
  for (const { id, input } of asked) {
    // As a caller that does not know better sends it.
    const input_ = { document_id: "doc1", ...input, suggest: true };
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const result = await run(call(untyped({ id }), input_));
    assert.equal(result._tag, "Failure", id);
    assert.equal(sent.length, 0, id);
  }
});

const thread = (n: number, extra: object = {}) => ({
  anchorId: "kix.none",
  commentId: `c${String(n).padStart(2, "0")}`,
  headPost: post(`p${n}`, "x".repeat(60), {
    createTime: `2026-12-08T09:${String(n).padStart(2, "0")}:00Z`,
  }),
  status: "OPEN",
  ...extra,
});

const answerWith = (comments: unknown[]) => ({
  body: { ...WITH_THREADS.body, comments },
  status: 200,
});

test("long thread lists come oldest first in pages that meet, and a thread resolved between pages skips none", async () => {
  const all = Array.from({ length: 30 }, (_, n) => thread(n));
  // The threads as Google answers them, in no promised order.
  const asked = all.toReversed();
  const first = withConnect(
    functions({ getMaxChars: 1000 }),
    answerWith(asked)
  );
  const page = await first.run(
    call(listComments, { document_id: "doc1", status: "OPEN" })
  );
  assert.ok(page._tag === "Success");
  const firstIds = page.success.comments.map((each) => each.comment_id);
  assert.ok(firstIds.length > 0 && firstIds.length < 30);
  assert.deepEqual(
    firstIds,
    all.slice(0, firstIds.length).map((each) => each.commentId)
  );
  // Every thread of the first page is resolved before the next is asked for.
  const resolved = asked.map((each) =>
    firstIds.includes(each.commentId) ? { ...each, status: "RESOLVED" } : each
  );
  const second = withConnect(
    functions({ getMaxChars: 1000 }),
    answerWith(resolved)
  );
  const after = page.success.next ?? "";
  const rest = await second.run(
    call(listComments, { after, document_id: "doc1", status: "OPEN" })
  );
  assert.ok(rest._tag === "Success");
  assert.equal(
    rest.success.comments[0]?.comment_id,
    all[firstIds.length]?.commentId
  );
});

test("a thread larger than an answer comes alone, with its last replies left out and said so", async () => {
  const replies = Array.from({ length: 40 }, (_, n) =>
    post(`r${n}`, "y".repeat(100))
  );
  const { run } = withConnect(
    functions({ getMaxChars: 1000 }),
    answerWith([thread(1, { replies }), thread(2)])
  );
  const page = await run(call(listComments, { document_id: "doc1" }));
  assert.ok(page._tag === "Success");
  assert.equal(page.success.comments.length, 1);
  const [only] = page.success.comments;
  assert.ok(only !== undefined);
  assert.equal(only.replies_cut, true);
  assert.ok(only.replies.length < 40);
  assert.ok(JSON.stringify(only).length <= 1000);
  assert.ok(page.success.next !== null);
});

const startedTogether = (id: string) => ({
  anchorId: "kix.none",
  commentId: id,
  headPost: post(`p${id}`, "x".repeat(200), {
    createTime: "2026-12-08T09:00:00Z",
  }),
  status: "OPEN",
});

test("threads started at the same moment page in one order whatever their ids' case", async () => {
  const ids = ["_x", "a-b", "aaa", "AAB", "ab", "Zz", "zz"];
  const { run } = withConnect(
    functions({ getMaxChars: 1000 }),
    answerWith(ids.map(startedTogether).toReversed())
  );
  const pageAt = async (after: string | undefined) =>
    await run(
      call(listComments, {
        document_id: "doc1",
        ...(after === undefined ? {} : { after }),
      })
    );
  const seen: string[] = [];
  let after: string | undefined;
  let pages = 0;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page starts where the one before ended
    const page = await pageAt(after);
    assert.ok(page._tag === "Success");
    seen.push(...page.success.comments.map((each) => each.comment_id));
    after = page.success.next ?? undefined;
    pages += 1;
  } while (after !== undefined && pages < 20);
  assert.deepEqual(seen.toSorted(), ids.toSorted());
  assert.equal(new Set(seen).size, ids.length);
});
