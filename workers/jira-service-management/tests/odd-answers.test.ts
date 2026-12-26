// What Atlassian answers a change in another form than it documents: the change has gone out by then, so
// the answer comes back as it came, and nothing reads as failed.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { valueAt } from "atlassian";
import { Schema } from "effect";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { make, THERE } from "./desk-answers.ts";
import { examples } from "./examples.ts";

/** A create and an update, each with an answer as documented and a field of it that holds a text. */
const CASES = {
  create: {
    answer: { id: "89", label: "Laptop" },
    change: "POST /jsm/assets/workspace/ws-1/v1/object/create",
    field: "label",
    key: "assets::object-create",
  },
  update: {
    answer: { id: "88", label: "Laptop" },
    field: "label",
    key: "assets::object-update",
  },
} as const;
type Key = (typeof CASES)[keyof typeof CASES]["key"];
const callOf = (key: Key): Given => examples[key].call;

const readJson = Schema.decodeUnknownSync(Schema.Json);
/** The answers to each of these calls, once the person approved it, and what was sent for each. */
const answered = async (
  asked: readonly { readonly answer: Schema.Json; readonly key: Key }[]
) => {
  const all = await make(
    asked.map(({ answer, key }) => ({
      allowed: true,
      contract:
        functions.contracts.find(
          ({ id }) => id === `jira-service-management::${key}`
        ) ?? assert.fail(key),
      input: callOf(key),
      made: answer,
      there: THERE,
    }))
  );
  return all.map(({ result, sent }, at) => {
    assert.ok(
      result._tag === "Success",
      `${asked[at]?.key}: ${String(result)}`
    );
    return { came: readJson(result.success), sent };
  });
};

test("a create answers what came back, whatever its form, and the change goes out once", async () => {
  const { answer, change, field, key } = CASES.create;
  const forms = [answer, { ...answer, [field]: 5 }, [answer], "done"];
  const all = await answered(forms.map((form) => ({ answer: form, key })));
  assert.deepEqual(
    all.map(({ came }) => came),
    forms
  );
  for (const { sent } of all) {
    assert.deepEqual(
      sent.filter((one) => one === change),
      [change]
    );
  }
});

test("an update has what it replaced beside such an answer", async () => {
  const { answer, field, key } = CASES.update;
  const forms = [answer, { ...answer, [field]: 5 }, [answer], "done"];
  const all = await answered(forms.map((form) => ({ answer: form, key })));
  const came = all.map((each) => each.came);
  const said = (part: string): (Schema.Json | undefined)[] =>
    came.map((each) => valueAt(each, part));
  assert.deepEqual(said("answer"), forms);
  const [before, ...others] = said("before");
  assert.ok(before !== undefined && before !== null);
  assert.deepEqual(
    others,
    others.map(() => before)
  );
});

test("a credential in such an answer is withheld all the same", async () => {
  const avatar = { mediaJwtToken: "media-jwt-1", url16: 5 };
  const odd = { avatar, id: 89, label: { text: "Laptop" } };
  const { key } = CASES.create;
  const all = await answered([
    { answer: odd, key },
    { answer: [odd], key },
  ]);
  const withheld = {
    ...odd,
    avatar: { ...avatar, mediaJwtToken: "[withheld]" },
  };
  assert.deepEqual(
    all.map(({ came }) => came),
    [withheld, [withheld]]
  );
});
