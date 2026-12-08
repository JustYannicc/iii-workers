// Reading a form's answers: what is asked of Google, how its answers keyed by question become a
// list, and that the wide event never carries an answer or an address.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { call, waitFor } from "iii-effect";

import { getResponse, listResponses } from "../src/contracts.ts";
import { forms, watched } from "./harness.ts";

// A FormResponse as Google documents it: answers keyed by question id, a quiz grade, a file.
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms.responses#FormResponse
const RESPONSE = {
  answers: {
    q1: {
      grade: { correct: true, score: 2 },
      questionId: "q1",
      textAnswers: { answers: [{ value: "Red" }, { value: "Blue" }] },
    },
    q9: {
      fileUploadAnswers: {
        answers: [
          { fileId: "d1", fileName: "cv.pdf", mimeType: "application/pdf" },
        ],
      },
      questionId: "q9",
    },
  },
  createTime: "2026-12-01T09:00:00Z",
  formId: "f1",
  lastSubmittedTime: "2026-12-01T09:05:00Z",
  respondentEmail: "ada@example.com",
  responseId: "r1",
  totalScore: 2,
};

await test("one response's answers become a list by question, with text, files and grades", async () => {
  const { run, sent } = forms({ body: RESPONSE, status: 200 });
  const result = await run(call(getResponse, { form_id: "f1", id: "r1" }));
  assert.equal(sent[0]?.path, "/v1/forms/f1/responses/r1");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    answers: [
      {
        correct: true,
        files: [],
        question_id: "q1",
        score: 2,
        text: ["Red", "Blue"],
      },
      {
        correct: null,
        files: [
          { file_id: "d1", file_name: "cv.pdf", mime_type: "application/pdf" },
        ],
        question_id: "q9",
        score: null,
        text: [],
      },
    ],
    created_at: "2026-12-01T09:00:00Z",
    id: "r1",
    respondent_email: "ada@example.com",
    submitted_at: "2026-12-01T09:05:00Z",
    total_score: 2,
  });
});

await test("listing asks for the answers after a time, a page at a time", async () => {
  const { run, sent } = forms();
  const base = { account: "r", form_id: "r-party" };
  const first = await run(call(listResponses, { ...base, limit: 1 }));
  assert.ok(first._tag === "Success");
  assert.deepEqual(
    first.success.responses.map((each) => each.id),
    ["ACYDBNa1"]
  );
  const token = first.success.next_page_token;
  assert.equal(typeof token, "string");
  const second = await run(
    call(listResponses, { ...base, limit: 1, page_token: token ?? "" })
  );
  const newer = await run(
    call(listResponses, { ...base, submitted_after: "2026-12-01T12:00:00Z" })
  );
  const none = await run(
    call(listResponses, { account: "r", form_id: "r-draft" })
  );
  assert.deepEqual(
    sent.map((each) => each.query),
    [
      { pageSize: "1" },
      { pageSize: "1", pageToken: token },
      { filter: "timestamp > 2026-12-01T12:00:00Z" },
      {},
    ]
  );
  assert.ok(
    second._tag === "Success" &&
      newer._tag === "Success" &&
      none._tag === "Success"
  );
  assert.deepEqual(
    second.success.responses.map((each) => each.id),
    ["ACYDBNb2"]
  );
  assert.equal(second.success.next_page_token, null);
  assert.deepEqual(
    newer.success.responses.map((each) => each.id),
    ["ACYDBNb2"]
  );
  assert.deepEqual(none.success, { next_page_token: null, responses: [] });
});

await test("a graded answer Google leaves empty is wrong and worth 0; one without a grade was not graded", async () => {
  const { run } = forms({
    body: {
      answers: {
        q1: {
          grade: {},
          questionId: "q1",
          textAnswers: { answers: [{ value: "Green" }] },
        },
        q2: { questionId: "q2", textAnswers: { answers: [{ value: "x" }] } },
      },
      createTime: "2026-12-01T09:00:00Z",
      lastSubmittedTime: "2026-12-01T09:00:00Z",
      responseId: "r2",
    },
    status: 200,
  });
  const result = await run(call(getResponse, { form_id: "f1", id: "r2" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.answers.map((each) => [
      each.question_id,
      each.correct,
      each.score,
    ]),
    [
      ["q1", false, 0],
      ["q2", null, null],
    ]
  );
});

await test("a time that is not UTC, or an id that would change the address, is refused before anything is sent", async () => {
  const { run, sent } = forms();
  const results = [
    await run(
      call(listResponses, { form_id: "f1", submitted_after: "yesterday" })
    ),
    await run(call(getResponse, { form_id: "f1", id: "../x" })),
  ];
  assert.deepEqual(
    results.map((each) => each._tag),
    ["Failure", "Failure"]
  );
  assert.equal(sent.length, 0);
});

const isList = (event: object) => "google-forms" in event;

await test("the wide event counts the answers and names the form, never what anyone answered", async () => {
  const { events, run } = watched(() => ({
    body: { responses: [RESPONSE] },
    status: 200,
  }));
  await run(call(listResponses, { form_id: "f1" }));
  await Effect.runPromise(
    waitFor("the list's wide event", () => events.some(isList), {
      seen: () => events,
    })
  );
  const written = JSON.stringify(events.find(isList));
  assert.match(written, /"responses":1/u);
  for (const secret of ["ada@example.com", "Red", "cv.pdf"]) {
    assert.equal(written.includes(secret), false, secret);
  }
});
