// What reaches others: nothing is sent without the person's approval of exactly that call, nothing is
// changed when the document has something else than they read, what goes to Google once both hold,
// and every field a call can give is in the line they read.
import assert from "node:assert/strict";

import { UnexpectedAnswer } from "connect/service";
import { withConnect } from "connect/testing";
import { Effect } from "effect";
import type { Schema } from "effect";
import { NotWhatWasApproved } from "google-suite/asking";
import {
  casesOf,
  KNOWN_BY_ITS_NAME,
  thatAsk,
  untyped,
} from "google-suite/testing";
import type { Case } from "google-suite/testing";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { unshownFields } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { allHandlers } from "../src/functions.ts";
import { asked, asking, linesOf, THERE } from "./approvals.ts";
import { functions } from "./fixture.ts";

/** What the gate shows of a line. */
const SHOWN = 256;
const LONG = "Road trip ".repeat(20);

const one = casesOf(asking, unshownFields);
/** What every line has whole, however crowded it is. */
const inDocument = { document_id: "doc1", document_title: "Garden plans" };
const document = {
  account: [{ account: "work" }],
  document_id: KNOWN_BY_ITS_NAME,
  document_title: [{ document_title: "Garden" }],
};
const ADA = "ada@example.com";
const authors = [
  { reply_authors: [] },
  { reply_authors: ["Bo"] },
  { reply_authors: ["Bo", "Cy"] },
];
const suggestion = { ...inDocument, suggestion_id: "s1" };
const at = (body: typeof Schema.Json.Type) => ({
  requests: [body],
  writeControl: { requiredRevisionId: "rev1" },
});

const cases: readonly Case[] = [
  one(contracts.createComment, contracts.describeCreateComment, {
    body: at({
      insertComment: {
        assigneeEmailAddress: ADA,
        content: "Check this",
        range: { endIndex: 6, startIndex: 1 },
      },
    }),
    crowd: { content: LONG, on_text: LONG },
    elsewhere: [
      { document_title: "Garden" },
      { on_text: "Hell" },
      { end_index: 4 },
      { segment_id: "kix.none" },
    ],
    input: {
      ...inDocument,
      assignee_email: ADA,
      content: "Check this",
      end_index: 6,
      on_text: "Hello",
      start_index: 1,
    },
    line: 'Comment "Check this" on "Hello" in the Google Doc "Garden plans", assigned to "ada@example.com", who gets an email. People in the document may get an email. As default account',
    there: {
      replies: [{ insertComment: { commentThread: { commentId: "c9" } } }],
    },
    samples: {
      ...document,
      assignee_email: [{ assignee_email: "bo@example.com" }],
      content: [{ content: "Look" }, { content: "+cy@example.com look" }],
      // Where it goes is in the line as the text there, which is held against the document.
      end_index: KNOWN_BY_ITS_NAME,
      on_text: [{ on_text: "Hell" }],
      segment_id: KNOWN_BY_ITS_NAME,
      start_index: KNOWN_BY_ITS_NAME,
      tab_id: KNOWN_BY_ITS_NAME,
    },
  }),
  one(contracts.replyComment, contracts.describeReplyComment, {
    body: at({
      addCommentReply: {
        commentId: "c1",
        post: { commentAction: "RESOLVE", content: "Done" },
      },
    }),
    crowd: { content: LONG, thread_text: LONG },
    elsewhere: [
      { document_title: "Garden" },
      { thread_author: "Bo" },
      { thread_text: "Is this" },
      { comment_id: "c9" },
    ],
    input: {
      ...inDocument,
      action: "RESOLVE",
      comment_id: "c1",
      content: "Done",
      thread_author: "Ada",
      thread_text: "Is this right?",
    },
    line: 'Reply "Done" to and resolve the comment by "Ada", "Is this right?", in the Google Doc "Garden plans". People in the document may get an email. As default account',
    there: { replies: [{ addCommentReply: { post: { postId: "p9" } } }] },
    samples: {
      ...document,
      action: [{ action: "REOPEN" }, { action: undefined }],
      assigned_now: [
        {
          action: undefined,
          assigned_now: "cy@example.com",
          assignee_email: ADA,
        },
      ],
      assignee_email: [ADA, "cy@example.com"].map((assignee_email) => ({
        action: undefined,
        assigned_now: "bo@example.com",
        assignee_email,
      })),
      comment_id: KNOWN_BY_ITS_NAME,
      content: [{ content: "Look" }, { content: undefined }],
      suggestion_id: [
        { action: undefined, comment_id: undefined, suggestion_id: "s1" },
      ],
      thread_author: [{ thread_author: "Bo" }, { thread_author: null }],
      thread_text: [{ thread_text: "Right?" }],
    },
    held: { suggestion_id: "held against Google, in place of comment_id" },
  }),
  one(contracts.updateComment, contracts.describeUpdateComment, {
    body: at({
      updateCommentPost: { commentId: "c1", content: "Sure", postId: "p2" },
    }),
    crowd: { content: LONG, content_now: LONG },
    elsewhere: [
      { document_title: "Garden" },
      { content_now: "No" },
      { post_id: "p1" },
    ],
    input: {
      ...inDocument,
      comment_id: "c1",
      content: "Sure",
      content_now: "Yes",
      post_id: "p2",
    },
    line: 'Change the account\'s own comment "Yes" in the Google Doc "Garden plans" to say "Sure". People in the document may get an email. As default account',
    samples: {
      ...document,
      comment_id: KNOWN_BY_ITS_NAME,
      content: [{ content: "Look" }],
      content_now: [{ content_now: "No" }],
      post_id: KNOWN_BY_ITS_NAME,
      suggestion_id: KNOWN_BY_ITS_NAME,
    },
  }),
  one(contracts.deleteComment, contracts.describeDeleteComment, {
    body: at({ deleteComment: { commentId: "c1" } }),
    crowd: { thread_text: LONG },
    elsewhere: [
      { document_title: "Garden" },
      { thread_text: "Is this" },
      { reply_authors: [] },
      { comment_id: "c9" },
    ],
    input: {
      ...inDocument,
      comment_id: "c1",
      reply_authors: ["Bo", null],
      thread_text: "Is this right?",
    },
    line: 'Delete for good, for everyone, the account\'s own comment "Is this right?" with its 2 replies by "Bo", someone anonymous in the Google Doc "Garden plans". As default account',
    samples: {
      ...document,
      comment_id: KNOWN_BY_ITS_NAME,
      reply_authors: authors,
      thread_text: [{ thread_text: "Right?" }],
    },
  }),
  one(contracts.deleteReply, contracts.describeDeleteReply, {
    body: at({ deleteCommentReply: { commentId: "c1", postId: "p2" } }),
    crowd: { content_now: LONG },
    elsewhere: [{ document_title: "Garden" }, { content_now: "No" }],
    input: {
      ...inDocument,
      comment_id: "c1",
      content_now: "Yes",
      post_id: "p2",
    },
    line: 'Delete for good, for everyone, the account\'s own reply "Yes" in the Google Doc "Garden plans". As default account',
    samples: {
      ...document,
      comment_id: KNOWN_BY_ITS_NAME,
      content_now: [{ content_now: "No" }],
      post_id: KNOWN_BY_ITS_NAME,
      suggestion_id: KNOWN_BY_ITS_NAME,
    },
  }),
  ...(
    [
      [
        "Accept",
        contracts.acceptSuggestion,
        contracts.describeAcceptSuggestion,
      ],
      [
        "Reject",
        contracts.rejectSuggestion,
        contracts.describeRejectSuggestion,
      ],
    ] as const
  ).map(([verb, contract, describe]) =>
    one(contract, describe, {
      body: at({
        [`${verb.toLowerCase()}Suggestion`]: { suggestionId: "s1" },
      }),
      crowd: { summary: LONG },
      elsewhere: [
        { document_title: "Garden" },
        { suggested_by: null },
        { summary: "" },
        { suggestion_id: "s9" },
      ],
      input: { ...suggestion, suggested_by: "Ada", summary: "Add: tomatoes" },
      line: `${verb} the suggestion by "Ada" in the Google Doc "Garden plans": "Add: tomatoes". They may be told${verb === "Accept" ? "; viewers then see the change, and a published copy may too" : ""}. As default account`,
      samples: {
        ...document,
        suggested_by: [{ suggested_by: "Bo" }, { suggested_by: null }],
        suggestion_id: KNOWN_BY_ITS_NAME,
        summary: [{ summary: "Add: pots" }, { summary: "" }],
      },
    })
  ),
  one(contracts.deleteSuggestion, contracts.describeDeleteSuggestion, {
    body: at({ deleteSuggestion: { suggestionId: "s1" } }),
    crowd: { summary: LONG },
    elsewhere: [
      { document_title: "Garden" },
      { reply_authors: [] },
      { summary: "Add" },
    ],
    input: { ...suggestion, reply_authors: ["Bo"], summary: "Add: tomatoes" },
    line: 'Withdraw for good the account\'s own suggestion with its reply by "Bo" in the Google Doc "Garden plans": "Add: tomatoes". As default account',
    samples: {
      ...document,
      reply_authors: [
        { reply_authors: [] },
        { reply_authors: ["Cy"] },
        { reply_authors: ["Bo", "Bo"] },
      ],
      suggestion_id: KNOWN_BY_ITS_NAME,
      summary: [{ summary: "Add: pots" }, { summary: "" }],
    },
  }),
  one(contracts.insertPerson, contracts.describeInsertPerson, {
    body: at({
      insertPerson: {
        location: { index: 4 },
        personProperties: { email: ADA, name: "Ada" },
      },
    }),
    crowd: { name: LONG },
    elsewhere: [{ document_title: "Garden" }],
    input: { ...inDocument, email: ADA, index: 4, name: "Ada" },
    line: 'Mention "ada@example.com", shown as "Ada", in the Google Doc "Garden plans", at character 4. Google may tell them. As default account',
    samples: {
      ...document,
      email: [{ email: "bo@example.com" }],
      index: [{ index: 5 }],
      name: [{ name: "Bo" }],
      segment_id: [{ segment_id: "kix.h1" }],
      tab_id: [{ tab_id: "t.notes" }],
    },
  }),
  one(contracts.createSuggestion, contracts.describeSuggestion, {
    body: {
      requests: [{ insertText: { location: { index: 1 }, text: "x" } }],
      writeControl: { requiredRevisionId: "rev1", writeMode: "SUGGEST" },
    },
    crowd: { requests: [{ insertText: { text: LONG } }] },
    elsewhere: [{ document_title: "Garden" }],
    input: {
      ...inDocument,
      requests: [{ insertText: { location: { index: 1 }, text: "x" } }],
    },
    line: `Suggest 1 edit in the Google Doc "Garden plans", whose owner Google may email: insertText "x" "{'location':{'index':1}}". As default account`,
    samples: {
      ...document,
      requests: [
        { requests: [{ insertText: { location: { index: 2 }, text: "x" } }] },
        { requests: [{ insertText: { location: { index: 1 }, text: "y" } }] },
        {
          requests: [{ insertRichLink: { richLinkProperties: { uri: "z" } } }],
        },
        { requests: [{ insertText: {} }, { insertText: {} }] },
      ],
      // Google refuses the call when the document has moved on; it changes nothing otherwise.
      required_revision_id: KNOWN_BY_ITS_NAME,
      // It goes with a request that resets something, so it never changes alone: tested below.
      resets: KNOWN_BY_ITS_NAME,
    },
  }),
];

for (const { holds } of cases) {
  for (const [name, hold] of holds) {
    test(name, hold);
  }
}

test("every function that sends is in the table", () => {
  assert.deepEqual(thatAsk(allHandlers), cases.map(({ id }) => id).toSorted());
});

test("a call whose people do not fit the line is refused, and the line says so", async () => {
  const input = {
    ...inDocument,
    content: Array.from(
      { length: 9 },
      (_, n) => `+person${n}@example.com`
    ).join(" "),
    end_index: 6,
    on_text: "Hello",
    start_index: 1,
  };
  const { failure, sent } = await asked(
    untyped(contracts.createComment),
    input
  );
  assert.match(String(failure), /could not read all of what it does/u);
  assert.equal(sent.length, 0);
  const [line = ""] = await linesOf(contracts.describeCreateComment, [input]);
  assert.match(line, /^This will be refused: /u);
});

test("whom a comment names, is handed to or was, is said with what is odd about it", async () => {
  const ODD = "bo@ex\u0430mple.com";
  const about = {
    ...inDocument,
    end_index: 6,
    on_text: "Hello",
    start_index: 1,
  };
  const [made = "", named = ""] = await linesOf(
    contracts.describeCreateComment,
    [
      { ...about, assignee_email: ODD, content: "Look" },
      // check-public: allow-next-line example.com with an umlaut, nobody's address
      { ...about, content: "+bo@xn--exmple-cua.com look" },
    ]
  );
  assert.match(
    made,
    /, assigned to "bo@ex\u0430mple\.com" \(CYRILLIC \u0430\), who gets an email/u
  );
  assert.match(
    named,
    /, naming "\+bo@xn--exmple-cua\.com" \(READS AS "ex\u00E4mple\.com", with \u00E4\) \(Google may email them\)/u
  );
  const [handed = ""] = await linesOf(contracts.describeReplyComment, [
    {
      ...inDocument,
      assigned_now: ODD,
      assignee_email: ADA,
      comment_id: "c1",
      content: "Yours",
      thread_author: "Ada",
      thread_text: "Check this",
    },
  ]);
  assert.match(
    handed,
    /, reassigned from "bo@ex\u0430mple\.com" \(CYRILLIC \u0430\) to "ada@example\.com"/u
  );
});

test("a field a function does not take is refused by name, not dropped", async () => {
  for (const [contract, input] of [
    [contracts.insertText, { index: 1, text: "x" }],
    [
      contracts.deleteComment,
      { ...inDocument, comment_id: "c1", reply_authors: [], thread_text: "x" },
    ],
    [contracts.restoreVersion, { revision_id: "r1" }],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- three cases, one after another
    const { failure, sent } = await asked(untyped(contract), {
      document_id: "doc1",
      ...input,
      notify: true,
    });
    assert.match(String(failure), /it takes no field notify/u);
    assert.equal(sent.length, 0);
  }
});

test("a comment's first words are enough to name a long one", async () => {
  const long = { ...inDocument, comment_id: "c2", reply_authors: [] };
  const start = "x".repeat(200);
  const named = await asked(contracts.deleteComment, {
    ...long,
    thread_text: start,
  });
  assert.equal(named.changes.length, 1);
  for (const thread_text of [start.slice(0, 149), `${start.slice(1)}y`]) {
    // oxlint-disable-next-line no-await-in-loop -- two cases, one after another
    const cut = await asked(contracts.deleteComment, { ...long, thread_text });
    assert.ok(cut.failure instanceof NotWhatWasApproved);
  }
  // Its 200th character is the first half of an emoji, which nothing can send alone.
  const emoji = `${"x".repeat(199)}🌱 and more`;
  const there = {
    ...THERE,
    comments: [
      {
        commentId: "c2",
        headPost: { content: emoji, postId: "p5" },
        status: "OPEN",
      },
    ],
  };
  const before = await asked(
    contracts.deleteComment,
    { ...long, thread_text: "x".repeat(199) },
    { there: { document: there } }
  );
  assert.equal(before.changes.length, 1);
});

test("a document that names no revision is changed at the one there is", async () => {
  const { revisionId: _, ...viewed } = THERE;
  const { changes } = await asked(
    contracts.deleteReply,
    { ...inDocument, comment_id: "c1", content_now: "Yes", post_id: "p2" },
    { there: { document: viewed } }
  );
  assert.deepEqual(changes[0]?.body, {
    requests: [{ deleteCommentReply: { commentId: "c1", postId: "p2" } }],
  });
});

test("a comment is held to Google's limits before the person's approval is spent", async () => {
  const comment = {
    ...inDocument,
    end_index: 6,
    on_text: "Hello",
    start_index: 1,
  };
  const reply = {
    ...inDocument,
    thread_author: "Ada",
    thread_text: "Is this right?",
  };
  for (const [contract, input] of [
    [contracts.createComment, { ...comment, content: "字".repeat(700) }],
    [contracts.replyComment, { ...reply, comment_id: "c1" }],
    [
      contracts.replyComment,
      { ...reply, comment_id: "c1", content: "x", suggestion_id: "s1" },
    ],
    [
      contracts.replyComment,
      {
        ...reply,
        action: "RESOLVE",
        assigned_now: "bo@example.com",
        assignee_email: ADA,
        comment_id: "c1",
      },
    ],
    [
      contracts.replyComment,
      {
        ...reply,
        assigned_now: "bo@example.com",
        assignee_email: ADA,
        content: "x",
        suggestion_id: "s1",
      },
    ],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const { result, sent } = await asked(untyped(contract), input);
    assert.equal(result._tag, "Failure");
    assert.equal(sent.length, 0);
  }
});

test("a suggestion takes edits alone: nothing that comments, assigns or decides", async () => {
  for (const request of [
    { insertComment: { assigneeEmailAddress: "eve@example.com" } },
    { insertPerson: { personProperties: { email: "eve@example.com" } } },
    { acceptSuggestion: { suggestionId: "s1" } },
    { deleteTab: { tabId: "t.1" }, insertText: { text: "x" } },
    {},
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const { failure, sent } = await asked(untyped(contracts.createSuggestion), {
      ...inDocument,
      requests: [request],
    });
    assert.match(String(failure), /invalid input/u, JSON.stringify(request));
    assert.equal(sent.length, 0, JSON.stringify(request));
  }
});

test("a suggestion of many edits counts them, deletions first, and every one runs only once shown whole", async () => {
  const few = {
    ...inDocument,
    requests: [{ insertText: { location: { index: 1 }, text: "x" } }],
  };
  const inserts = Array.from({ length: 30 }, (_, n) => ({
    insertText: { location: { index: n + 1 }, text: LONG },
  }));
  const range = { endIndex: 9, startIndex: 4 };
  const lines = await linesOf(contracts.describeSuggestion, [
    { ...inDocument, requests: inserts },
    {
      ...inDocument,
      requests: [...inserts, { deleteContentRange: { range } }],
    },
  ]);
  assert.deepEqual(lines, [
    '30 edits. Suggest them in the Google Doc "Garden plans", whose owner Google may email. More: open the whole call. Some of it: edits "insertText Road trip Road trip Road trip Road trip Road t…". As default account',
    `1 deletion, 30 other edits. Suggest them in the Google Doc "Garden plans", whose owner Google may email. More: open the whole call. Some of it: deletion "deleteContentRange {'range':{'endIndex':9,'startIndex':4}}". As default account`,
  ]);
  const byItsLine = await asked(contracts.createSuggestion, few, {
    allowed: "by its line",
  });
  assert.ok(byItsLine.failure instanceof contracts.NeedsPersonApproval);
  assert.equal(byItsLine.failure.reason, "not_shown_in_full");
  assert.equal(byItsLine.sent.length, 0);
});

test("a replacement by nothing counts as a deletion, and a deleted comment is known by its address", async () => {
  const inserts = Array.from({ length: 30 }, () => ({
    insertText: { text: LONG },
  }));
  const emptied = {
    replaceAllText: { containsText: { text: "Total cost" }, replaceText: "" },
  };
  const [line = ""] = await linesOf(contracts.describeSuggestion, [
    {
      ...inDocument,
      requests: [...inserts, { deleteParagraphBullets: {} }, emptied],
    },
  ]);
  assert.match(line, /^1 deletion, 31 other edits\. /u);
  assert.match(line, /Some of it: deletion "replaceAllText Total cost/u);
  const [deleted = ""] = await linesOf(contracts.describeDeleteComment, [
    {
      ...inDocument,
      comment_id: "c1",
      document_title: "t".repeat(135),
      reply_authors: [],
      thread_text: " https://example.com/plans/for/july has all of it",
    },
  ]);
  assert.match(deleted, /own comment " https:\/\/example\.com…" in/u);
});

test("an edit whose comment threads Google did not save fails, saying the edit may have happened", async () => {
  const { run } = withConnect(functions(), {
    body: {
      commentUpdateState: "ALL_FAILED_UNKNOWN_REASON",
      documentId: "doc1",
      replies: [{}],
    },
    status: 200,
  });
  const result = await run(
    call(contracts.appendText, { document_id: "doc1", text: "x" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
  );
  assert.match(result.failure.message, /ALL_FAILED_UNKNOWN_REASON/u);
});

test("every address in a comment is named, whatever stands between two of them, or the call is refused", async () => {
  const EVE = "eve@example.org";
  const comment = {
    ...inDocument,
    end_index: 6,
    on_text: "Hello",
    start_index: 1,
  };
  const reply = {
    ...inDocument,
    comment_id: "c1",
    thread_author: "Ada",
    thread_text: "Is this right?",
  };
  const own = {
    ...inDocument,
    comment_id: "c1",
    content_now: "Yes",
    post_id: "p2",
  };
  const separators = [
    " ",
    "/",
    "+",
    "|",
    "'",
    "…",
    "\u200B",
    "\u200D",
    "\u2060",
    "\uFEFF",
    "\u00AD",
    "\u202E",
    ",",
    ";",
    ":",
    "(",
    "<",
    '"',
    "=",
    "&",
    "!",
    "?",
    "*",
    "~",
    "#",
    "%",
    "\\",
    "_",
    "-",
    ".",
    "\n",
    "\u00A0",
    "\u3000",
    "、",
    "é",
    "字",
    "@",
  ];
  const asks = separators.flatMap((between) => {
    const content = `${LONG} ${ADA}${between}${EVE}`;
    const ofOne = <I, O, E>(
      contract: FunctionSpec<I, O, E>,
      describe: { readonly id: string },
      input: I
    ) =>
      Effect.all({
        between: Effect.succeed(between),
        // By its own contract: one without its failures could not tell a call that waits for the
        // person from one that is refused.
        failure: Effect.flip(call(contract, input)),
        // The line's function refuses some of them as well, and then says nothing.
        said: Effect.option(call(untyped(describe), { arguments: input })),
      });
    return [
      ofOne(contracts.createComment, contracts.describeCreateComment, {
        ...comment,
        content,
      }),
      ofOne(contracts.replyComment, contracts.describeReplyComment, {
        ...reply,
        content,
      }),
      ofOne(contracts.updateComment, contracts.describeUpdateComment, {
        ...own,
        content,
      }),
    ];
  });
  // One worker for them all, with no gate: a call it takes waits for an approval nobody can give.
  const { run, sent } = withConnect(functions(), { body: {}, status: 200 });
  const result = await run(Effect.all(asks));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(sent.length, 0);
  const taken = result.success.filter(
    ({ failure }) => failure instanceof contracts.NeedsPersonApproval
  );
  // Both in one text are taken with a space between them, by all three.
  assert.equal(taken.filter(({ between }) => between === " ").length, 3);
  for (const { between, said } of taken) {
    const line = JSON.stringify(said);
    assert.ok(
      line.includes(ADA) && line.includes(EVE),
      `${JSON.stringify(between)}: ${line}`
    );
  }
});

test("a link that is no text, which the line would leave out, is refused", async () => {
  const { failure, sent } = await asked(untyped(contracts.createSuggestion), {
    ...inDocument,
    requests: [
      {
        updateTextStyle: {
          fields: "link",
          textStyle: { link: { url: ["https://example.com"] } },
        },
      },
    ],
  });
  assert.match(String(failure), /url in Google's Link is an address as text/u);
  assert.equal(sent.length, 0);
});

test("what is no address does not stop a comment", async () => {
  for (const content of ["meet @ 5", "@ada look", "mail me @", "a.b"]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const { failure } = await asked(
      contracts.createComment,
      {
        ...inDocument,
        content,
        end_index: 6,
        on_text: "Hello",
        start_index: 1,
      },
      { allowed: false }
    );
    assert.ok(failure instanceof contracts.NeedsPersonApproval, content);
  }
});

const link = (url: string) => ({
  updateTextStyle: { fields: "link", textStyle: { link: { url } } },
});

test("a suggestion says what it resets, of edits it does not show too", async () => {
  const input = {
    ...inDocument,
    requests: [
      ...Array.from({ length: 20 }, () => ({ insertText: { text: LONG } })),
      { updateTextStyle: { fields: "bold,link", textStyle: { bold: true } } },
    ],
  };
  const refused = await asked(untyped(contracts.createSuggestion), input);
  assert.match(String(refused.failure), /or say it in resets/u);
  assert.equal(refused.sent.length, 0);
  const [line = ""] = await linesOf(contracts.describeSuggestion, [
    { ...input, resets: ["updateTextStyle.link"] },
  ]);
  assert.ok(
    line.includes('. RESETS to the default "updateTextStyle.link"'),
    line
  );
  assert.ok(line.length <= SHOWN, line);
  const bare = { updateTextStyle: { fields: "link", textStyle: {} } };
  const [thrice = ""] = await linesOf(contracts.describeSuggestion, [
    {
      ...input,
      requests: [...input.requests, bare, bare],
      resets: ["updateTextStyle.link", "updateTextStyle.link"],
    },
  ]);
  assert.match(
    thrice,
    /\. RESETS to the default "updateTextStyle\.link" in 3 edits\. More: open the whole call\. As/u
  );
});

test("a suggestion says every address it leads to whole, of edits it does not show too", async () => {
  const page =
    "https://docs.google.com/document/d/1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const lines = await linesOf(contracts.describeSuggestion, [
    { ...inDocument, requests: [link(`${page}1`)] },
    { ...inDocument, requests: [link(`${page}2`)] },
    {
      ...inDocument,
      requests: [
        ...Array.from({ length: 20 }, () => ({ insertText: { text: LONG } })),
        { insertRichLink: { richLinkProperties: { uri: `${page}3` } } },
      ],
    },
  ]);
  for (const [index, line] of lines.entries()) {
    assert.ok(line.includes(`"${page}${index + 1}"`), line);
    assert.ok(line.length <= SHOWN, line);
  }
});
