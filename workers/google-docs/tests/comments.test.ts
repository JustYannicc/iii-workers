// Comments and suggestions on a test worker with a stand-in for connect: reading them with
// comments included, and each change as one batchUpdate request.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import {
  acceptSuggestion,
  createComment,
  deleteComment,
  deleteReply,
  deleteSuggestion,
  insertText,
  listComments,
  listSuggestions,
  rejectSuggestion,
  replyComment,
  updateComment,
} from "../src/contracts.ts";
import { functions, once } from "./fixture.ts";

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

await test("comments are read with comments included and suggestions inline, with where each sits", async () => {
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
        status: "OPEN",
      },
    ],
    cut: false,
    revision_id: "rev1",
  });
});

await test("suggestions are read with what they change", async () => {
  const { run } = withConnect(functions(), WITH_THREADS);
  const result = await run(call(listSuggestions, { document_id: "doc1" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.suggestions.length, 1);
  assert.equal(result.success.suggestions[0]?.suggestion_id, "suggest.1");
  assert.equal(result.success.suggestions[0]?.summary, "Add: tomatoes");
});

await test("a comment goes on a range and answers its id; replies resolve and assign", async () => {
  const made = await once(
    createComment,
    {
      assignee_email: "bo@example.com",
      content: "Check this",
      document_id: "doc1",
      end_index: 6,
      start_index: 1,
    },
    [{ insertComment: { commentThread: { commentId: "c9" } } }]
  );
  assert.deepEqual(made.request, {
    insertComment: {
      assigneeEmailAddress: "bo@example.com",
      content: "Check this",
      range: { endIndex: 6, startIndex: 1 },
    },
  });
  assert.ok(made.result._tag === "Success");
  assert.equal(made.result.success.comment_id, "c9");

  const resolved = await once(
    replyComment,
    { action: "RESOLVE", comment_id: "c9", document_id: "doc1" },
    [{ addCommentReply: { post: { postId: "p9" } } }]
  );
  assert.deepEqual(resolved.request, {
    addCommentReply: { commentId: "c9", post: { commentAction: "RESOLVE" } },
  });
  assert.ok(resolved.result._tag === "Success");
  assert.equal(resolved.result.success.post_id, "p9");

  const silent = await once(replyComment, {
    comment_id: "c9",
    document_id: "doc1",
  });
  assert.equal(silent.result._tag, "Failure");
  const both = await once(replyComment, {
    comment_id: "c9",
    content: "x",
    document_id: "doc1",
    suggestion_id: "suggest.1",
  });
  assert.equal(both.result._tag, "Failure");
  assert.equal(silent.sent.length + both.sent.length, 0);
});

await test("posts are edited and deleted on their thread, comments deleted whole", async () => {
  const edited = await once(updateComment, {
    comment_id: "c1",
    content: "Fixed",
    document_id: "doc1",
    post_id: "p2",
  });
  assert.deepEqual(edited.request, {
    updateCommentPost: { commentId: "c1", content: "Fixed", postId: "p2" },
  });
  const reply = await once(deleteReply, {
    document_id: "doc1",
    post_id: "p5",
    suggestion_id: "suggest.1",
  });
  assert.deepEqual(reply.request, {
    deleteCommentReply: { postId: "p5", suggestionId: "suggest.1" },
  });
  const whole = await once(deleteComment, {
    comment_id: "c1",
    document_id: "doc1",
  });
  assert.deepEqual(whole.request, { deleteComment: { commentId: "c1" } });
});

await test("suggestions are accepted, rejected or withdrawn by id", async () => {
  for (const [contract, kind] of [
    [acceptSuggestion, "acceptSuggestion"],
    [rejectSuggestion, "rejectSuggestion"],
    [deleteSuggestion, "deleteSuggestion"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- three cases, one after another
    const { request } = await once(contract, {
      document_id: "doc1",
      suggestion_id: "suggest.1",
    });
    assert.deepEqual(request, { [kind]: { suggestionId: "suggest.1" } });
  }
});

await test("an edit made as a suggestion asks Google for SUGGEST and answers the suggestions it made", async () => {
  const { run, sent } = withConnect(functions(), {
    body: {
      documentId: "doc1",
      replies: [{}],
      suggestionResponses: [{ createdSuggestionIds: ["suggest.2"] }],
      writeControl: { requiredRevisionId: "rev2" },
    },
    status: 200,
  });
  const result = await run(
    call(insertText, {
      document_id: "doc1",
      index: 1,
      suggest: true,
      text: "x",
    })
  );
  assert.deepEqual(sent[0]?.body, {
    requests: [{ insertText: { location: { index: 1 }, text: "x" } }],
    writeControl: { writeMode: "SUGGEST" },
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.suggestion_ids, ["suggest.2"]);
});
