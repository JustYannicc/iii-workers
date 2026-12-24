// The choices of a custom field and project templates, which several projects share: the line says
// every choice old and new and which projects it is for, or the call does not go out.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { NotWhatWasApproved } from "atlassian";
import type { Schema } from "effect";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { joined } from "./examples.ts";
import { make, THERE } from "./jira-answers.ts";

const API = "/rest/api/3";
const CONTEXTS = `${API}/field/customfield_10023/context`;
const COVERED = `${CONTEXTS}/projectmapping`;
const OPTIONS = `${CONTEXTS}/700/option`;
const TEMPLATE = `${API}/project-template/live-template`;
type There = Readonly<Record<string, Schema.Json>>;

const lineOf = (key: string, given: Given) =>
  functions.lineOf(`jira::${key}`, given) ?? assert.fail(key);
const isRefused = (line: string, why: RegExp) => {
  assert.match(line, /^This will be refused: /u);
  assert.match(line, why);
};
const run = async (
  key: string,
  tries: readonly { readonly input: Given; readonly there?: There }[]
) => {
  const contract =
    functions.contracts.find(({ id }) => id === `jira::${key}`) ??
    assert.fail(key);
  const made = await make(
    tries.map(({ input, there = {} }) => ({
      allowed: true,
      contract,
      input,
      there: { ...THERE, ...there },
    }))
  );
  return made.map(({ bodies, result, sent }) => ({
    bodies,
    changes: sent.filter((one) => !one.startsWith("GET ")),
    result,
    sent,
  }));
};
/** Why a call was stopped before anything was changed. */
const stopped = ({
  changes,
  result,
}: Awaited<ReturnType<typeof run>>[number]) => {
  assert.deepEqual(changes, []);
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  return result.failure;
};

const UPDATE = "api::update-custom-field-option";
const MOVE = "api::reorder-custom-field-options";
const ADD = "api::create-custom-field-option";
const place = { contextId: 700, fieldId: "customfield_10023" };
const renaming = (projects: readonly string[]) => ({
  ...place,
  body: { options: [{ id: "501", value: "Crimson" }] },
  names: { field: "Colour", options: ["Red"], projects },
});
const BOTH = ["Website", "App"];

test("a choice's new name says that every issue shows it, and where", () => {
  assert.equal(
    lineOf(UPDATE, renaming(BOTH)),
    'Change choices of the field "Colour" (id customfield_10023) in the projects "Website", "App". A new name shows on EVERY issue that has the choice: "Red" (id 501) to "Crimson". As default account'
  );
  assert.match(
    lineOf(UPDATE, renaming(["ALL PROJECTS"])),
    / in ALL PROJECTS\. A new name/u
  );
  assert.match(lineOf(UPDATE, renaming([])), / in the projects NONE\./u);
});

test("a global context is ALL PROJECTS, and nobody gets past it by naming one", async () => {
  const there = {
    [CONTEXTS]: {
      isLast: true,
      values: [{ id: "700", isGlobalContext: true }],
    },
  };
  const [all, one, missing] = await run(UPDATE, [
    { input: renaming(["ALL PROJECTS"]), there },
    { input: renaming(BOTH), there },
    { input: renaming(["Website"]) },
  ]);
  assert.ok(all?.result._tag === "Success", JSON.stringify(all));
  assert.deepEqual(all.result.success, {
    answer: {},
    before: { options: [{ disabled: false, id: "501", value: "Red" }] },
  });
  assert.deepEqual(all.bodies, [
    { options: [{ id: "501", value: "Crimson" }] },
  ]);
  for (const each of [one, missing]) {
    assert.ok(each);
    const failure = stopped(each);
    assert.ok(failure instanceof NotWhatWasApproved);
    assert.equal(failure.what, "names.projects");
    assert.equal(failure.reason, "reads_otherwise");
  }
});

test("projects on a second page are read too, and a list that stops early is not all of them", async () => {
  const first = {
    isLast: false,
    values: [{ contextId: "700", projectId: "10000" }],
  };
  const second = {
    isLast: true,
    values: [{ contextId: "700", projectId: "10001" }],
  };
  const [whole, short, cutOff, many] = await run(UPDATE, [
    {
      input: renaming(BOTH),
      there: {
        [`${COVERED}?startAt=0`]: first,
        [`${COVERED}?startAt=1`]: second,
      },
    },
    {
      input: renaming(["Website"]),
      there: {
        [`${COVERED}?startAt=0`]: first,
        [`${COVERED}?startAt=1`]: second,
      },
    },
    {
      input: renaming(["Website"]),
      there: {
        [`${COVERED}?startAt=0`]: first,
        [`${COVERED}?startAt=1`]: { isLast: false, values: [] },
      },
    },
    {
      input: renaming(["Website"]),
      there: {
        [COVERED]: {
          isLast: true,
          values: Array.from({ length: 31 }, () => first.values).flat(),
        },
      },
    },
  ]);
  assert.ok(whole && short && cutOff && many);
  assert.equal(whole.result._tag, "Success", JSON.stringify(whole.result));
  for (const [each, reason] of [
    [short, "reads_otherwise"],
    [cutOff, "unreadable"],
    [many, "unreadable"],
  ] as const) {
    const failure = stopped(each);
    assert.ok(failure instanceof NotWhatWasApproved);
    assert.deepEqual(
      { reason: failure.reason, what: failure.what },
      { reason, what: "names.projects" }
    );
  }
});

test("a choice that is not in the context, or not said whole, is not changed", async () => {
  const [gone, half] = await run(UPDATE, [
    {
      input: renaming(BOTH),
      there: { [OPTIONS]: { isLast: true, values: [] } },
    },
    {
      input: renaming(BOTH),
      there: {
        [OPTIONS]: { isLast: true, values: [{ id: "501", value: "Red" }] },
      },
    },
  ]);
  assert.ok(gone && half);
  const failure = stopped(gone);
  assert.ok(failure instanceof NotWhatWasApproved);
  assert.equal(failure.what, "names.options");
  stopped(half);
});

const shown = (
  key: string,
  body: Schema.JsonObject,
  names: readonly string[]
) =>
  lineOf(key, {
    ...place,
    body,
    names: { field: "Colour", options: names, projects: BOTH },
  });

test("every choice shows with what happens to it; one that says nothing or too much is refused", () => {
  assert.match(
    shown(
      UPDATE,
      {
        options: [
          { disabled: false, id: "501" },
          { disabled: true, id: "502", value: "Lime" },
        ],
      },
      ["Red", "Green"]
    ),
    /"Red" \(id 501\) switched on; "Green" \(id 502\) to "Lime", SWITCHED OFF/u
  );
  assert.match(
    shown(
      ADD,
      {
        options: [
          { value: "Blue" },
          { optionId: "501", value: "Dark" },
          { optionId: "502", value: "Pale" },
        ],
      },
      ["Red", "Green"]
    ),
    /"Blue"; "Dark" under "Red" \(id 501\); "Pale" under "Green" \(id 502\)/u
  );
  const UNSAID = /body\.options holds something no line can show/u;
  for (const option of [
    { id: "501" },
    { id: "501", value: "" },
    { id: "501", note: "unseen", value: "Crimson" },
    { disabled: null, id: "501", value: "Crimson" },
  ]) {
    isRefused(
      shown(UPDATE, { options: [option] }, ["Red"]),
      /holds|does not fit/u
    );
  }
  isRefused(shown(ADD, { options: [{ value: "" }] }, []), UNSAID);
  isRefused(shown(ADD, { options: [] }, []), /has to hold a choice/u);
});

const page = (isLast: boolean, ...ids: readonly string[]) => ({
  isLast,
  values: ids.map((id) => ({
    disabled: false,
    id,
    value: id === "501" ? "Red" : "B",
  })),
});

test("choices are moved to one place, and the order before comes back whole", async () => {
  const order = (body: Schema.JsonObject, names: readonly string[]) =>
    shown(MOVE, joined({ customFieldOptionIds: ["501"] }, body), names);
  assert.match(
    order({ after: "502" }, ["Red", "Green"]),
    /^Move the choices "Red" \(id 501\) right after "Green" \(id 502\) in the field/u
  );
  assert.match(
    order({ position: "Last" }, ["Red"]),
    /\(id 501\) to be last in/u
  );
  isRefused(order({}, ["Red"]), /one of the two/u);
  isRefused(
    order({ after: "502", position: "First" }, ["Red", "Green"]),
    /one of the two/u
  );
  const input = {
    ...place,
    body: { customFieldOptionIds: ["501"], position: "Last" },
    names: { field: "Colour", options: ["Red"], projects: BOTH },
  };
  const [moved, cutOff] = await run(MOVE, [
    {
      input,
      there: {
        [`${OPTIONS}?startAt=0`]: page(false, "501", "502"),
        [`${OPTIONS}?startAt=2`]: page(true, "503"),
      },
    },
    {
      input,
      there: {
        [`${OPTIONS}?startAt=0`]: page(false, "501"),
        [`${OPTIONS}?startAt=1`]: page(false),
      },
    },
  ]);
  assert.ok(moved?.result._tag === "Success", JSON.stringify(moved));
  assert.match(
    JSON.stringify(moved.result.success),
    /"before":\{"customFieldOptionIds":\["501","502","503"\]\}/u
  );
  assert.ok(cutOff);
  stopped(cutOff);
});

test("a template is deleted only when Jira says what it is called and what it is made from", async () => {
  const input = {
    names: { project: "Website", template: "Roofs" },
    templateKey: "t-1",
  };
  const [deleted, nameless, unmade] = await run("api::remove-template", [
    { input },
    {
      input,
      there: { [TEMPLATE]: { liveTemplateProjectIdReference: 10_000 } },
    },
    { input, there: { [TEMPLATE]: { name: "Roofs" } } },
  ]);
  assert.equal(deleted?.result._tag, "Success");
  assert.deepEqual(deleted?.changes, [
    `DELETE ${API}/project-template/remove-template`,
  ]);
  for (const [each, what] of [
    [nameless, "names.template"],
    [unmade, "names.project"],
  ] as const) {
    assert.ok(each);
    const failure = stopped(each);
    assert.ok(failure instanceof NotWhatWasApproved);
    assert.deepEqual(
      { reason: failure.reason, what: failure.what },
      { reason: "unreadable", what }
    );
  }
});
