// Typed changes to a form against the fake of Google Forms: what Google is sent, and what the form
// looks like after.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  createQuestion,
  deleteItem,
  getForm,
  ItemNotFound,
  moveItem,
  setSettings,
  updateForm,
} from "../src/contracts.ts";
import { allowed, runs } from "./approvals.ts";
import { forms } from "./harness.ts";

const batches = (sent: readonly { path: string; body?: unknown }[]) =>
  sent
    .filter((each) => each.path.endsWith(":batchUpdate"))
    .map((each) => each.body);

test("the title and description change with a mask of what was given; settings likewise", async () => {
  const { run, sent } = forms();
  const base = { account: "i1", id: "i1-draft" };
  const info = await run(
    call(updateForm, { ...base, description: "Bring a friend." })
  );
  const settings = await run(
    call(setSettings, { ...base, email_collection: "verified", is_quiz: true })
  );
  assert.ok(info._tag === "Success" && settings._tag === "Success");
  assert.deepEqual(info.success.before, { description: "" });
  assert.deepEqual(settings.success.before, {
    email_collection: "none",
    is_quiz: false,
  });
  assert.deepEqual(batches(sent), [
    {
      requests: [
        {
          updateFormInfo: {
            info: { description: "Bring a friend." },
            updateMask: "description",
          },
        },
      ],
      writeControl: { requiredRevisionId: "00000001" },
    },
    {
      requests: [
        {
          updateSettings: {
            settings: {
              emailCollectionType: "VERIFIED",
              quizSettings: { isQuiz: true },
            },
            updateMask: "quizSettings.isQuiz,emailCollectionType",
          },
        },
      ],
      writeControl: { requiredRevisionId: "00000002" },
    },
  ]);
  const form = await run(call(getForm, base));
  assert.ok(form._tag === "Success");
  assert.equal(form.success.description, "Bring a friend.");
  assert.equal(form.success.is_quiz, true);
  assert.equal(form.success.email_collection, "verified");
  const nothing = await run(call(updateForm, base));
  assert.equal(nothing._tag, "Failure");
});

test("a question goes at the end unless told, in Google's shape for its type, and answers its ids", async () => {
  const { run, sent } = forms();
  const base = { account: "i2", id: "i2-draft" };
  const made = await run(
    call(createQuestion, {
      ...base,
      options: ["Yes", "No"],
      required: true,
      title: "Coming?",
      type: "multiple_choice",
    })
  );
  const scale = await run(
    call(createQuestion, {
      ...base,
      index: 0,
      scale: { high: 5, high_label: "Very", low: 1 },
      title: "How excited?",
      type: "linear_scale",
    })
  );
  assert.ok(made._tag === "Success" && scale._tag === "Success");
  assert.deepEqual(
    batches(sent).map((body) => body),
    [
      {
        requests: [
          {
            createItem: {
              item: {
                questionItem: {
                  question: {
                    choiceQuestion: {
                      options: [{ value: "Yes" }, { value: "No" }],
                      type: "RADIO",
                    },
                    required: true,
                  },
                },
                title: "Coming?",
              },
              location: { index: 3 },
            },
          },
        ],
        // Counted at this revision, so a question added meanwhile is not passed over.
        writeControl: { requiredRevisionId: "00000001" },
      },
      {
        requests: [
          {
            createItem: {
              item: {
                questionItem: {
                  question: {
                    required: false,
                    scaleQuestion: { high: 5, highLabel: "Very", low: 1 },
                  },
                },
                title: "How excited?",
              },
              location: { index: 0 },
            },
          },
        ],
        writeControl: { requiredRevisionId: "00000002" },
      },
    ]
  );
  const form = await run(call(getForm, base));
  assert.ok(form._tag === "Success");
  const { items } = form.success;
  assert.equal(items[0]?.id, scale.success.item_id);
  assert.deepEqual(items.at(-1)?.question_ids, [made.success.question_id]);
  const repeated = await run(
    call(createQuestion, {
      ...base,
      options: ["Yes", "Yes"],
      title: "x",
      type: "dropdown",
    })
  );
  assert.equal(repeated._tag, "Failure");
  const wrong = await run(
    call(createQuestion, {
      ...base,
      title: "x",
      type: "short_answer",
      options: ["a"],
    })
  );
  assert.equal(wrong._tag, "Failure");
});

const batchOf = (changes: readonly { body?: unknown }[]) =>
  changes.map((each) => each.body);

test("an item is moved or deleted by its id, at the revision its position was read at", async () => {
  const base = { account: "i3", id: "i3-draft" };
  const moved = await runs(moveItem, {
    ...base,
    index: 0,
    item_id: "3c4d5e6f",
  });
  const item = {
    ...base,
    index_now: 2,
    item_id: "2b3c4d5e",
    item_kind: "page_break",
    item_title_now: "About you",
    published_now: false,
    title_now: "Draft survey",
  } as const;
  const deleted = await allowed(deleteItem, item);
  assert.deepEqual(moved.success?.before, { index: 2 });
  assert.deepEqual(batchOf([...moved.changes, ...deleted.changes]), [
    {
      requests: [
        {
          moveItem: {
            newLocation: { index: 0 },
            originalLocation: { index: 2 },
          },
        },
      ],
      writeControl: { requiredRevisionId: "00000001" },
    },
    {
      requests: [{ deleteItem: { location: { index: 2 } } }],
      writeControl: { requiredRevisionId: "00000002" },
    },
  ]);
  const { success: form } = await runs(getForm, base);
  assert.deepEqual(
    form?.items.map((each) => each.id),
    ["3c4d5e6f", "1a2b3c4d"]
  );
  const missing = await allowed(deleteItem, { ...item, item_id: "nothere1" });
  assert.ok(missing.failure instanceof ItemNotFound);
});
