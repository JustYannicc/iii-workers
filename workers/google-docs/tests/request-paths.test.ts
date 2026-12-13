// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in. Every read goes through
// documents.get and every edit through documents.batchUpdate, the document's id in the path.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  appendText,
  batchUpdate,
  countDocument,
  findText,
  getDocument,
  getText,
  insertText,
  listComments,
  listSuggestions,
} from "../src/contracts.ts";
import { DOCUMENT, edited, functions } from "./fixture.ts";

// A document id is letters, digits, _ and - (connect/service's Id), so nothing in it needs encoding.
const ID = "1Doc_a-B";

/** Google: documents.get answers the document, batchUpdate the edit. */
const google = (sent: Sent): Answer =>
  sent.method === "GET" ? { body: DOCUMENT, status: 200 } : edited();

/** A case: what it is, the call, and the lines it sends, in order. */
type Case = readonly [
  name: string,
  effect: Effect.Effect<unknown, unknown, IIIWorker>,
  expected: readonly string[],
];

const cases: readonly Case[] = [
  [
    "reading a document",
    call(getDocument, { document_id: ID }),
    ["GET /v1/documents/1Doc_a-B?includeTabsContent=true"],
  ],
  [
    "reading a document's text with suggestions previewed",
    call(getText, {
      document_id: ID,
      suggestions_view_mode: "PREVIEW_SUGGESTIONS_ACCEPTED",
    }),
    [
      "GET /v1/documents/1Doc_a-B?includeTabsContent=true&suggestionsViewMode=PREVIEW_SUGGESTIONS_ACCEPTED",
    ],
  ],
  [
    "finding text",
    call(findText, { document_id: ID, find: "a b+c@d/e" }),
    ["GET /v1/documents/1Doc_a-B?includeTabsContent=true"],
  ],
  [
    "counting a document",
    call(countDocument, { document_id: ID }),
    ["GET /v1/documents/1Doc_a-B?includeTabsContent=true"],
  ],
  [
    "listing comments",
    call(listComments, { document_id: ID }),
    [
      "GET /v1/documents/1Doc_a-B?commentsViewMode=COMMENTS_VIEW_MODE_INCLUDED&includeTabsContent=true&suggestionsViewMode=SUGGESTIONS_INLINE",
    ],
  ],
  [
    "listing suggestions",
    call(listSuggestions, { document_id: ID }),
    [
      "GET /v1/documents/1Doc_a-B?commentsViewMode=COMMENTS_VIEW_MODE_INCLUDED&includeTabsContent=true&suggestionsViewMode=SUGGESTIONS_INLINE",
    ],
  ],
  [
    "a batch update",
    call(batchUpdate, {
      document_id: ID,
      requests: [{ insertText: { location: { index: 1 }, text: "x" } }],
    }),
    ["POST /v1/documents/1Doc_a-B:batchUpdate"],
  ],
  [
    "inserting text as a suggestion",
    call(insertText, {
      document_id: ID,
      index: 1,
      suggest: true,
      text: "Q3 plan/draft",
    }),
    ["POST /v1/documents/1Doc_a-B:batchUpdate"],
  ],
  [
    "appending text",
    call(appendText, { document_id: ID, text: "a.b+c@example.com" }),
    ["POST /v1/documents/1Doc_a-B:batchUpdate"],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(functions(), google);
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
