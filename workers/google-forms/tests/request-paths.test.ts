// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in. A change reads the form first, so
// it shows both requests.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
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
import { allowed, ANYONE, ANYONE_NOW, runs } from "./approvals.ts";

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
    // Never published, so what changes it runs.
    publishSettings: {},
    replies: [{ createItem: { itemId: "item_2", questionId: ["0c2d"] } }],
    revisionId: "r1",
  },
  status: 200,
};

const there = { answer: () => google };

// One function's call and the requests it sends, in order.
type Case = readonly [
  name: string,
  calling: () => Promise<{ readonly sent: readonly Sent[] }>,
  expected: readonly string[],
];

const cases: readonly Case[] = [
  [
    "getting a form",
    async () => await runs(getForm, base, there),
    ["GET /v1/forms/1FAIpQL_form-A"],
  ],
  [
    "a batch update",
    async () =>
      await runs(
        batchUpdate,
        {
          ...base,
          requests: [
            {
              moveItem: {
                newLocation: { index: 0 },
                originalLocation: { index: 0 },
              },
            },
          ],
        },
        there
      ),
    [
      "GET /v1/forms/1FAIpQL_form-A",
      "POST /v1/forms/1FAIpQL_form-A:batchUpdate",
    ],
  ],
  [
    "setting publish settings",
    async () =>
      await allowed(
        setPublishSettings,
        {
          ...base,
          may_answer_now: ANYONE_NOW,
          published: true,
          title_now: "Q3 plan/draft",
        },
        { ...there, permissions: ANYONE }
      ),
    [
      "GET /v1/forms/1FAIpQL_form-A",
      "POST /v1/forms/1FAIpQL_form-A:setPublishSettings",
    ],
  ],
  [
    "a pre-filled link",
    async () =>
      await runs(
        prefilledLink,
        { ...base, answers: { "0a1b": "a.b+c@example.com" } },
        there
      ),
    ["GET /v1/forms/1FAIpQL_form-A"],
  ],
  [
    "filling in the description",
    async () =>
      await runs(updateForm, { ...base, description: "Q3 plan/draft" }, there),
    [
      "GET /v1/forms/1FAIpQL_form-A",
      "POST /v1/forms/1FAIpQL_form-A:batchUpdate",
    ],
  ],
  [
    "changing settings",
    async () => await runs(setSettings, { ...base, is_quiz: true }, there),
    [
      "GET /v1/forms/1FAIpQL_form-A",
      "POST /v1/forms/1FAIpQL_form-A:batchUpdate",
    ],
  ],
  [
    "a question at the end",
    async () =>
      await runs(
        createQuestion,
        { ...base, title: "Coming?", type: "short_answer" },
        there
      ),
    [
      "GET /v1/forms/1FAIpQL_form-A",
      "POST /v1/forms/1FAIpQL_form-A:batchUpdate",
    ],
  ],
  [
    "a question at an index",
    async () =>
      await runs(
        createQuestion,
        {
          ...base,
          index: 0,
          title: "Coming?",
          type: "short_answer",
        },
        there
      ),
    [
      "GET /v1/forms/1FAIpQL_form-A",
      "POST /v1/forms/1FAIpQL_form-A:batchUpdate",
    ],
  ],
  [
    "moving an item",
    async () =>
      await runs(moveItem, { ...base, index: 0, item_id: "item_1" }, there),
    [
      "GET /v1/forms/1FAIpQL_form-A",
      "POST /v1/forms/1FAIpQL_form-A:batchUpdate",
    ],
  ],
  [
    "deleting an item",
    async () =>
      await allowed(
        deleteItem,
        {
          ...base,
          index_now: 0,
          item_id: "item_1",
          item_kind: "question",
          item_title_now: null,
          published_now: false,
          title_now: "Q3 plan/draft",
        },
        there
      ),
    [
      "GET /v1/forms/1FAIpQL_form-A",
      "POST /v1/forms/1FAIpQL_form-A:batchUpdate",
    ],
  ],
  [
    "listing responses",
    async () =>
      await runs(listResponses, { account: "work", form_id: FORM }, there),
    ["GET /v1/forms/1FAIpQL_form-A/responses"],
  ],
  [
    "listing responses' next page after a time",
    async () =>
      await runs(
        listResponses,
        {
          account: "work",
          form_id: FORM,
          limit: 10,
          page_token: "a b/c+d",
          submitted_after: "2026-12-01T09:00:00Z",
        },
        there
      ),
    [
      "GET /v1/forms/1FAIpQL_form-A/responses?filter=timestamp+%3E+2026-12-01T09%3A00%3A00Z&pageSize=10&pageToken=a+b%2Fc%2Bd",
    ],
  ],
  [
    "getting a response",
    async () =>
      await runs(
        getResponse,
        { account: "work", form_id: FORM, id: "ACYDBN_resp-1" },
        there
      ),
    ["GET /v1/forms/1FAIpQL_form-A/responses/ACYDBN_resp-1"],
  ],
  [
    "creating a watch",
    async () =>
      await runs(
        createWatch,
        {
          account: "work",
          event_type: "responses",
          form_id: FORM,
          topic: "projects/my-project/topics/form-events",
          watch_id: "watch-1",
        },
        there
      ),
    ["POST /v1/forms/1FAIpQL_form-A/watches"],
  ],
  [
    "listing watches",
    async () =>
      await runs(listWatches, { account: "work", form_id: FORM }, there),
    ["GET /v1/forms/1FAIpQL_form-A/watches"],
  ],
  [
    "renewing a watch",
    async () =>
      await runs(
        renewWatch,
        { account: "work", form_id: FORM, watch_id: "watch-1" },
        there
      ),
    ["POST /v1/forms/1FAIpQL_form-A/watches/watch-1:renew"],
  ],
  [
    "deleting a watch",
    async () =>
      await runs(
        deleteWatch,
        { account: "work", form_id: FORM, watch_id: "watch-1" },
        there
      ),
    ["DELETE /v1/forms/1FAIpQL_form-A/watches/watch-1"],
  ],
];

for (const [name, calling, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { sent } = await calling();
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
