// The functions on a test worker with a stand-in for connect: what they ask connect to send, and
// what they make of Google Forms' answers. No engine, no connect, no Google.
import assert from "node:assert/strict";

import { refusedWith, withConnect } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  batchUpdate,
  createForm,
  getForm,
  NeedsAnotherRoute,
  prefilledLink,
  QuestionNotFound,
  ServiceRefused,
  setPublishSettings,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { google } from "./harness.ts";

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
      questionGroupItem: {
        grid: {},
        questions: [{ questionId: "g1" }, { questionId: "g2" }],
      },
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

test("a form is read with its publish state and its items by kind", async () => {
  const { run, sent } = withConnect(functions, { body: FORM, status: 200 });
  const result = await run(call(getForm, { account: "work", id: "f1" }));
  assert.deepEqual(sent, [
    {
      account: "work",
      method: "GET",
      path: "/v1/forms/f1",
      service: "google-forms",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    description: "Tell us when you can come.",
    document_title: "Party form",
    edit_link: "https://docs.google.com/forms/d/f1/edit",
    email_collection: null,
    embed_link: "https://docs.google.com/forms/d/e/f1-r/viewform?embedded=true",
    id: "f1",
    is_quiz: false,
    items: [
      { id: "a1", kind: "question", question_ids: ["q1"], title: "Your name" },
      { id: "a2", kind: "page_break", question_ids: [], title: "Details" },
      { id: "a3", kind: "text", question_ids: [], title: null },
      {
        id: "a4",
        kind: "question_group",
        question_ids: ["g1", "g2"],
        title: "Rate",
      },
    ],
    linked_sheet_id: "sheet1",
    publish_state: { accepting_responses: false, published: true },
    responder_link: "https://docs.google.com/forms/d/e/f1-r/viewform",
    revision_id: "00000042",
    title: "Summer party",
  });
});

test("a legacy form has no publish state, and a never-published one is unpublished", async () => {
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

test("publishing sends both fields under the publishState mask, and the state comes back", async () => {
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
    service: "google-forms",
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

test("unpublishing never asks Google to accept answers, which it would refuse", async () => {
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

test("a legacy form is Google's refusal, by its status, never Google's words", async () => {
  const { run } = withConnect(functions, google);
  const result = await run(
    call(setPublishSettings, { account: "d", id: "d-legacy", published: true })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), { code: "other", status: 400 });
  assert.ok(!result.failure.message.includes("Legacy forms"));
});

test("an id that would change the address is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions, google);
  const read = await run(call(getForm, { id: "../x" }));
  const publish = await run(
    call(setPublishSettings, { id: "f1:delete", published: false })
  );
  assert.equal(read._tag, "Failure");
  assert.equal(publish._tag, "Failure");
  assert.equal(sent.length, 0);
});

test("a form is made with its title and Drive name only, and a draft asks Google not to publish it", async () => {
  const { run, sent } = withConnect(functions, google);
  const made = await run(
    call(createForm, {
      account: "e",
      document_title: "Party (2026)",
      title: "Summer party",
    })
  );
  const draft = await run(
    call(createForm, { account: "e", published: false, title: "Draft" })
  );
  assert.deepEqual(
    sent.map((each) => [each.method, each.path, each.query, each.body]),
    [
      [
        "POST",
        "/v1/forms",
        // A value left undefined is not sent.
        {},
        { info: { documentTitle: "Party (2026)", title: "Summer party" } },
      ],
      [
        "POST",
        "/v1/forms",
        { unpublished: "true" },
        { info: { title: "Draft" } },
      ],
    ]
  );
  assert.ok(made._tag === "Success" && draft._tag === "Success");
  assert.equal(made.success.title, "Summer party");
  assert.equal(made.success.document_title, "Party (2026)");
  assert.deepEqual(made.success.publish_state, {
    accepting_responses: true,
    published: true,
  });
  assert.deepEqual(draft.success.publish_state, {
    accepting_responses: false,
    published: false,
  });
  assert.equal(
    made.success.edit_link,
    `https://docs.google.com/forms/d/${made.success.id}/edit`
  );
});

test("a batch of Google's requests is passed on with its revision, and the new form comes back when asked", async () => {
  const { run, sent } = withConnect(functions, google);
  const requests = [
    {
      createItem: {
        item: {
          questionItem: { question: { textQuestion: {} } },
          title: "Any allergies?",
        },
        location: { index: 0 },
      },
    },
    { deleteItem: { location: { index: 3 } } },
  ];
  const result = await run(
    call(batchUpdate, {
      account: "f",
      id: "f-party",
      include_form: true,
      required_revision_id: "00000001",
      requests,
    })
  );
  assert.deepEqual(sent[0]?.body, {
    includeFormInResponse: true,
    requests,
    writeControl: { requiredRevisionId: "00000001" },
  });
  assert.equal(sent[0]?.path, "/v1/forms/f-party:batchUpdate");
  assert.ok(result._tag === "Success");
  assert.equal(result.success.revision_id, "00000002");
  assert.equal(result.success.replies.length, 2);
  assert.ok("createItem" in (result.success.replies[0] ?? {}));
  assert.deepEqual(
    result.success.form?.items.map((item) => item.title),
    ["Any allergies?", "Which day suits you?", "About you"]
  );
  // The new question's id comes back in the reply, and on the item, as answers will name it.
  const [created] = result.success.replies;
  assert.deepEqual(created?.createItem, {
    itemId: result.success.form?.items[0]?.id,
    questionId: result.success.form?.items[0]?.question_ids,
  });
  // The same revision again is stale now: Google's refusal, passed on.
  const stale = await run(
    call(batchUpdate, {
      account: "f",
      id: "f-party",
      required_revision_id: "00000001",
      requests,
    })
  );
  assert.ok(
    stale._tag === "Failure" && stale.failure instanceof ServiceRefused
  );
});

test("a pre-filled link names each question by its id read as a hex number, a checkbox once per value", async () => {
  const { run } = withConnect(functions, google);
  const link = await run(
    call(prefilledLink, {
      account: "p",
      answers: { "0a1b2c01": "Friday", "0a1b2c02": ["2", "3"] },
      id: "p-party",
    })
  );
  assert.ok(link._tag === "Success");
  const url = new URL(link.success.link);
  assert.equal(url.pathname, "/forms/d/e/p-party-r/viewform");
  assert.equal(url.searchParams.get("usp"), "pp_url");
  assert.deepEqual(url.searchParams.getAll(`entry.169552897`), ["Friday"]);
  assert.deepEqual(url.searchParams.getAll(`entry.169552898`), ["2", "3"]);
  const unknown = await run(
    call(prefilledLink, {
      account: "p",
      answers: { ffff0000: "x" },
      id: "p-party",
    })
  );
  assert.ok(
    unknown._tag === "Failure" && unknown.failure instanceof QuestionNotFound
  );
});

test("a question id that is not hexadecimal falls back to the browser route", async () => {
  const { run } = withConnect(functions, { body: FORM, status: 200 });
  const link = await run(
    call(prefilledLink, { answers: { q1: "Ada" }, id: "f1" })
  );
  assert.ok(
    link._tag === "Failure" && link.failure instanceof NeedsAnotherRoute
  );
});
