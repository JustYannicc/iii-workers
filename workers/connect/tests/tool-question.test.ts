// Reading a service's question: the whole of it or nothing, since a person must never answer a form
// that was shown to them in part.
import assert from "node:assert/strict";

import { test } from "vitest";

import type { Json } from "../src/json-pointer.ts";
import {
  answerTo,
  formOf,
  requestDigest,
  requestText,
} from "../src/tool-question.ts";

const POLICY = { allows: ["YES"], refuses: ["NO"] };
const FIELD = {
  enum: ["YES", "NO"],
  enumNames: ["Allow", "Don't allow"],
  title: "Allow this?",
  type: "string",
};
const asks = (
  field: Json = FIELD,
  changed: Readonly<Record<string, Json>> = {},
  schema: Readonly<Record<string, Json>> = {}
) => ({
  inputRequests: {
    choice: {
      method: "elicitation/create",
      params: {
        message: "What would be done",
        mode: "form",
        requestedSchema: {
          properties: { picked: field },
          required: ["picked"],
          type: "object",
          ...schema,
        },
      },
    },
  },
  requestState: "opaque",
  resultType: "input_required",
  ...changed,
});

test("a form with one choice is read whole, and answered as the service takes it", () => {
  const form = formOf(asks(), POLICY);
  assert.ok(form !== undefined);
  assert.deepEqual(form, {
    choices: [
      { allows: true, label: "Allow", value: "YES" },
      { allows: false, label: "Don't allow", value: "NO" },
    ],
    field: "picked",
    key: "choice",
    preview: "What would be done",
    state: "opaque",
    title: "Allow this?",
  });
  assert.deepEqual(answerTo(form, "YES"), {
    inputResponses: {
      choice: { action: "accept", content: { picked: "YES" } },
    },
    requestState: "opaque",
  });
});

test("the person can allow this call once or stop it", () => {
  const form = formOf(
    asks({ ...FIELD, enum: ["YES", "ALWAYS"], enumNames: ["Once", "Always"] }),
    POLICY
  );
  assert.deepEqual(form?.choices, [
    { allows: true, label: "Once", value: "YES" },
    { allows: false, label: "Don't allow", value: "connect:no" },
  ]);
  assert.equal(formOf(asks(), { refuses: ["NO"] }), undefined);
  assert.equal(formOf(asks(), { ...POLICY, refuses: ["YES"] }), undefined);
});

test("hidden characters in the question and choices are written out", () => {
  const input = asks({
    ...FIELD,
    title: "Send\u202E?",
    enumNames: ["Go\u200B", "Don’t\u00A0send"],
  });
  input.inputRequests.choice.params.message = "To\u2066 Pat\u2069";
  const form = formOf(input, POLICY);
  assert.equal(form?.title, String.raw`Send\u202e?`);
  assert.equal(form?.preview, String.raw`To\u2066 Pat\u2069`);
  assert.deepEqual(
    form?.choices.map(({ label }) => label),
    [String.raw`Go\u200b`, String.raw`Don’t\u00a0send`]
  );
});

test("choices written as one list of values with titles are read too", () => {
  const { choices } =
    formOf(
      asks({
        oneOf: [
          { const: "YES", title: "Allow" },
          { const: "NO", title: "Don't allow" },
        ],
        title: "Allow this?",
        type: "string",
      }),
      POLICY
    ) ?? {};
  assert.deepEqual(
    choices?.map(({ label }) => label),
    ["Allow", "Don't allow"]
  );
});

test("what a form says beside its message is shown with it", () => {
  const { preview } =
    formOf(
      asks({
        description: "Also deletes the folder.",
        oneOf: [
          { const: "YES", description: "For good.", title: "Allow" },
          { const: "NO", title: "Don't allow" },
        ],
        title: "Allow this?",
        type: "string",
      }),
      POLICY
    ) ?? {};
  assert.equal(
    preview,
    "What would be done\n\nAlso deletes the folder.\n\nAllow: For good."
  );
});

test.for([
  ["no one-call choice", asks({ ...FIELD, enum: ["ALWAYS", "NO"] })],
  ["two equal labels", asks({ ...FIELD, enumNames: ["Allow", "Allow"] })],
  [
    "two labels that read alike",
    asks({ ...FIELD, enumNames: ["Allow", " Allow "] }),
  ],
  [
    "a label too long once visible",
    asks({ ...FIELD, enumNames: ["\u202E".repeat(17), "No"] }),
  ],
  ["the wrong root type", asks(FIELD, {}, { type: "array" })],
  ["no required answer", asks(FIELD, {}, { required: [] })],
  ["another required field", asks(FIELD, {}, { required: ["other"] })],
  ["two required answers", asks(FIELD, {}, { required: ["picked", "other"] })],
  [
    "two fields",
    asks(FIELD, {}, { properties: { picked: FIELD, optional: FIELD } }),
  ],
  [
    "a long field name",
    asks(
      FIELD,
      {},
      { properties: { ["a".repeat(101)]: FIELD }, required: ["a".repeat(101)] }
    ),
  ],
  [
    "a long form name",
    asks(FIELD, {
      inputRequests: { ["a".repeat(101)]: asks().inputRequests.choice },
    }),
  ],
  ["no state", asks(FIELD, { requestState: "" })],
  ["two forms", asks(FIELD, { inputRequests: { one: {}, two: {} } })],
  ["no form at all", asks(FIELD, { inputRequests: {} })],
  ["a field to type in", asks({ title: "Your name", type: "string" })],
  [
    "two lists of choices",
    asks({ ...FIELD, oneOf: [{ const: "YES", title: "Allow" }] }),
  ],
  ["a number", asks({ ...FIELD, type: "number" })],
  ["fewer names than choices", asks({ ...FIELD, enumNames: ["Allow"] })],
  ["a choice that is no text", asks({ ...FIELD, enum: ["YES", 2] })],
  ["one value twice", asks({ ...FIELD, enum: ["YES", "YES"] })],
  ["a value with a space", asks({ ...FIELD, enum: ["YES", "NO WAY"] })],
  [
    "a label too long to show",
    asks({ ...FIELD, enumNames: ["a".repeat(101), "No"] }),
  ],
  ["a title too long to show", asks({ ...FIELD, title: "a".repeat(501) })],
] as const)("a question with %s is none", ([, result]) => {
  assert.equal(formOf(result, POLICY), undefined);
});

test("what is sent is shown and compared whole", () => {
  assert.equal(
    requestText("send", { b: 2, a: { x: 0, y: 1 } }),
    requestText("send", { a: { y: 1, x: 0 }, b: 2 })
  );
  assert.equal(requestText("send", { id: "a".repeat(256 * 1024) }), undefined);
  assert.equal(
    requestDigest("send", { a: 1, b: 2 }),
    requestDigest("send", { b: 2, a: 1 })
  );
  assert.notEqual(
    requestDigest("send", { a: 1 }),
    requestDigest("trash", { a: 1 })
  );
});
