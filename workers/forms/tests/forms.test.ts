// The functions on a test worker with a stand-in for connect: what they ask connect to send, and
// what they make of Google Forms' answers. No engine, no connect, no Google.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";
import type { Answer, Sent } from "signalbox-connect/testing";

import fake from "../live/fake.ts";
import {
  getForm,
  ServiceRefused,
  setPublishSettings,
} from "../src/contracts.ts";
import { functions } from "../src/forms.ts";

// Google Forms as the fake plays it; each test names its own account, so its own forms.
const google = (sent: Sent): Answer =>
  fake.answer({ ...sent, account: sent.account ?? "work" }) ?? {
    body: { error: { message: "no route" } },
    status: 404,
  };

// A forms.get answer as Google documents it.
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#Form
const FORM = {
  formId: "f1",
  info: {
    description: "Tell us when you can come.",
    documentTitle: "Party form",
    title: "Summer party",
  },
  items: [
    {
      itemId: "a1",
      questionItem: {
        question: { questionId: "q1", required: true, textQuestion: {} },
      },
      title: "Your name",
    },
    { itemId: "a2", pageBreakItem: {}, title: "Details" },
    { itemId: "a3", textItem: {} },
    {
      itemId: "a4",
      questionGroupItem: { grid: {}, questions: [] },
      title: "Rate",
    },
  ],
  linkedSheetId: "sheet1",
  publishSettings: {
    publishState: { isAcceptingResponses: false, isPublished: true },
  },
  responderUri: "https://docs.google.com/forms/d/e/f1-r/viewform",
  revisionId: "00000042",
  settings: { quizSettings: {} },
};

await test("a form is read with its publish state and its items by kind", async () => {
  const { run, sent } = withConnect(functions, { body: FORM, status: 200 });
  const result = await run(call(getForm, { account: "work", id: "f1" }));
  assert.deepEqual(sent, [
    { account: "work", method: "GET", path: "/v1/forms/f1", service: "forms" },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    description: "Tell us when you can come.",
    document_title: "Party form",
    edit_link: "https://docs.google.com/forms/d/f1/edit",
    id: "f1",
    items: [
      { id: "a1", kind: "question", title: "Your name" },
      { id: "a2", kind: "page_break", title: "Details" },
      { id: "a3", kind: "text", title: null },
      { id: "a4", kind: "question_group", title: "Rate" },
    ],
    linked_sheet_id: "sheet1",
    publish_state: { accepting_responses: false, published: true },
    responder_link: "https://docs.google.com/forms/d/e/f1-r/viewform",
    revision_id: "00000042",
    title: "Summer party",
  });
});

await test("a legacy form has no publish state, and a never-published one is unpublished", async () => {
  const { run } = withConnect(functions, google);
  const legacy = await run(call(getForm, { account: "a", id: "a-legacy" }));
  const draft = await run(call(getForm, { account: "a", id: "a-draft" }));
  assert.ok(legacy._tag === "Success" && draft._tag === "Success");
  assert.equal(legacy.success.publish_state, null);
  assert.deepEqual(draft.success.publish_state, {
    accepting_responses: false,
    published: false,
  });
});

await test("publishing sends both fields under the publishState mask, and the state comes back", async () => {
  const { run, sent } = withConnect(functions, google);
  const result = await run(
    call(setPublishSettings, { account: "b", id: "b-draft", published: true })
  );
  assert.deepEqual(sent[0], {
    account: "b",
    body: {
      publishSettings: {
        publishState: { isAcceptingResponses: true, isPublished: true },
      },
      updateMask: "publishState",
    },
    method: "POST",
    path: "/v1/forms/b-draft:setPublishSettings",
    service: "forms",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    accepting_responses: true,
    id: "b-draft",
    published: true,
  });
  const closed = await run(
    call(setPublishSettings, {
      accepting_responses: false,
      account: "b",
      id: "b-draft",
      published: true,
    })
  );
  assert.ok(closed._tag === "Success");
  assert.equal(closed.success.accepting_responses, false);
});

await test("unpublishing never asks Google to accept answers, which it would refuse", async () => {
  const { run, sent } = withConnect(functions, google);
  const result = await run(
    call(setPublishSettings, {
      accepting_responses: true,
      account: "c",
      id: "c-party",
      published: false,
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    accepting_responses: false,
    id: "c-party",
    published: false,
  });
  assert.deepEqual(sent[0]?.body, {
    publishSettings: {
      publishState: { isAcceptingResponses: false, isPublished: false },
    },
    updateMask: "publishState",
  });
});

await test("a legacy form is Google's refusal, with its reason", async () => {
  const { run } = withConnect(functions, google);
  const result = await run(
    call(setPublishSettings, { account: "d", id: "d-legacy", published: true })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.match(result.failure.message, /Legacy forms aren't supported/u);
});

await test("an id that would change the address is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions, google);
  const read = await run(call(getForm, { id: "../x" }));
  const publish = await run(
    call(setPublishSettings, { id: "f1:delete", published: false })
  );
  assert.equal(read._tag, "Failure");
  assert.equal(publish._tag, "Failure");
  assert.equal(sent.length, 0);
});
