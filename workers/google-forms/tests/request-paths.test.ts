// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in. A change that reads the form first
// (to find an item, or to count items) shows both requests.
import assert from "node:assert/strict";

import type { Answer } from "connect/testing";
import { wentTo } from "connect/testing";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  batchUpdate,
  createQuestion,
  createWatch,
  deleteItem,
  deleteWatch,
  getForm,
  getResponse,
  listResponses,
  listWatches,
  moveItem,
  prefilledLink,
  renewWatch,
  setPublishSettings,
  setSettings,
  updateForm,
} from "../src/contracts.ts";
import { forms } from "./harness.ts";

// Ids are letters, digits, _ and - (connect/service's Id), so nothing in them needs encoding.
const FORM = "1FAIpQL_form-A";
const base = { account: "work", id: FORM };

// One answer every request here decodes: a form with one question, as forms.get and a
// batchUpdate's createItem reply have it.
const google: Answer = {
  body: {
    formId: FORM,
    info: { title: "Q3 plan/draft" },
    items: [
      { itemId: "item_1", questionItem: { question: { questionId: "0a1b" } } },
    ],
    replies: [{ createItem: { itemId: "item_2", questionId: ["0c2d"] } }],
    revisionId: "r1",
  },
  status: 200,
};

// One function's call and the requests it sends, in order.
type Case = readonly [
  name: string,
  effect: Effect.Effect<unknown, unknown, IIIWorker>,
  expected: readonly string[],
];

const cases: readonly Case[] = [
  ["getting a form", call(getForm, base), ["GET /v1/forms/1FAIpQL_form-A"]],
  [
    "a batch update",
    call(batchUpdate, {
      ...base,
      requests: [{ deleteItem: { location: { index: 0 } } }],
    }),
    ["POST /v1/forms/1FAIpQL_form-A:batchUpdate"],
  ],
  [
    "setting publish settings",
    call(setPublishSettings, { ...base, published: true }),
    ["POST /v1/forms/1FAIpQL_form-A:setPublishSettings"],
  ],
  [
    "a pre-filled link",
    call(prefilledLink, { ...base, answers: { "0a1b": "a.b+c@example.com" } }),
    ["GET /v1/forms/1FAIpQL_form-A"],
  ],
  [
    "updating the title",
    call(updateForm, { ...base, title: "Q3 plan/draft" }),
    ["POST /v1/forms/1FAIpQL_form-A:batchUpdate"],
  ],
  [
    "changing settings",
    call(setSettings, { ...base, is_quiz: true }),
    ["POST /v1/forms/1FAIpQL_form-A:batchUpdate"],
  ],
  [
    "a question at the end",
    call(createQuestion, { ...base, title: "Coming?", type: "short_answer" }),
    [
      "GET /v1/forms/1FAIpQL_form-A",
      "POST /v1/forms/1FAIpQL_form-A:batchUpdate",
    ],
  ],
  [
    "a question at an index",
    call(createQuestion, {
      ...base,
      index: 0,
      title: "Coming?",
      type: "short_answer",
    }),
    ["POST /v1/forms/1FAIpQL_form-A:batchUpdate"],
  ],
  [
    "moving an item",
    call(moveItem, { ...base, index: 0, item_id: "item_1" }),
    [
      "GET /v1/forms/1FAIpQL_form-A",
      "POST /v1/forms/1FAIpQL_form-A:batchUpdate",
    ],
  ],
  [
    "deleting an item",
    call(deleteItem, { ...base, item_id: "item_1" }),
    [
      "GET /v1/forms/1FAIpQL_form-A",
      "POST /v1/forms/1FAIpQL_form-A:batchUpdate",
    ],
  ],
  [
    "listing responses",
    call(listResponses, { account: "work", form_id: FORM }),
    ["GET /v1/forms/1FAIpQL_form-A/responses"],
  ],
  [
    "listing responses' next page after a time",
    call(listResponses, {
      account: "work",
      form_id: FORM,
      limit: 10,
      page_token: "a b/c+d",
      submitted_after: "2026-12-01T09:00:00Z",
    }),
    [
      "GET /v1/forms/1FAIpQL_form-A/responses?filter=timestamp+%3E+2026-12-01T09%3A00%3A00Z&pageSize=10&pageToken=a+b%2Fc%2Bd",
    ],
  ],
  [
    "getting a response",
    call(getResponse, { account: "work", form_id: FORM, id: "ACYDBN_resp-1" }),
    ["GET /v1/forms/1FAIpQL_form-A/responses/ACYDBN_resp-1"],
  ],
  [
    "creating a watch",
    call(createWatch, {
      account: "work",
      event_type: "responses",
      form_id: FORM,
      topic: "projects/my-project/topics/form-events",
      watch_id: "watch-1",
    }),
    ["POST /v1/forms/1FAIpQL_form-A/watches"],
  ],
  [
    "listing watches",
    call(listWatches, { account: "work", form_id: FORM }),
    ["GET /v1/forms/1FAIpQL_form-A/watches"],
  ],
  [
    "renewing a watch",
    call(renewWatch, { account: "work", form_id: FORM, watch_id: "watch-1" }),
    ["POST /v1/forms/1FAIpQL_form-A/watches/watch-1:renew"],
  ],
  [
    "deleting a watch",
    call(deleteWatch, { account: "work", form_id: FORM, watch_id: "watch-1" }),
    ["DELETE /v1/forms/1FAIpQL_form-A/watches/watch-1"],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = forms(google);
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
