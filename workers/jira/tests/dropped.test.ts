// A new list takes the place of the one an issue or a filter has: what the new one leaves out stands
// in the line, is held to Jira's own answer, and a call that does not say it asks nobody.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { NotWhatWasApproved } from "atlassian";
import type { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { BY_HAND } from "../src/by-hand.ts";
import { transitionIssue, updateIssue } from "../src/contracts.ts";
import { joined } from "./examples.ts";
import { make, THERE } from "./jira-answers.ts";
import { taking } from "./taking.ts";

const API = "/rest/api/3";
const ISSUE = `${API}/issue/PROJ-1`;
const TITLE = "Fix the roof";
const issue = { issue: TITLE };
const by = { issueIdOrKey: "PROJ-1" };
const ADA = {
  accountId: "5b10ac8d82e05b22cc7d4ef5",
  displayName: "Ada Lovelace",
};
const BENTLEY = {
  accountId: "5b10a2844c20165700ed9b1f07",
  displayName: "Bentley Cook",
};

/** The issue as Jira has it, with a few of its fields holding several values. */
const HELD = {
  ...THERE,
  [`${API}/field`]: [
    { id: "customfield_10023", name: "Colour" },
    { id: "customfield_10040", name: "Reviewers" },
  ],
  [ISSUE]: {
    fields: {
      components: [
        { id: "1", name: "Tiles" },
        { id: "2", name: "Gutter" },
      ],
      customfield_10023: [
        { id: "501", value: "Red" },
        { id: "502", value: "Green" },
      ],
      customfield_10040: [ADA, BENTLEY],
      fixVersions: [{ id: "7", name: "2.0" }],
      labels: ["roof", "wet"],
      priority: { name: "High" },
      status: { name: "To Do" },
      summary: TITLE,
    },
    key: "PROJ-1",
  },
};

type Contract = FunctionSpec<Given, unknown, unknown>;
interface Case {
  readonly name: string;
  readonly contract: Contract;
  readonly lineOf: (given: Given) => string;
  readonly call: Given;
  readonly names: Schema.JsonObject;
  readonly dropped: readonly string[];
}
const generated = (key: string) => ({
  contract:
    functions.contracts.find(({ id }) => id === `jira::${key}`) ??
    assert.fail(key),
  lineOf: (given: Given) =>
    functions.lineOf(`jira::${key}`, given) ?? assert.fail(key),
  name: key,
});
const REVIEWERS = "Reviewers (id 10040): Bentley Cook (id …9b1f07)";
const moving = { status: "Done", transition: "Finish" };
const CASES: readonly Case[] = [
  {
    ...generated("api::edit-issue"),
    call: {
      ...by,
      body: { fields: { components: [{ name: "Tiles" }], labels: [] } },
    },
    dropped: ["components: Gutter", "labels: roof", "labels: wet"],
    names: issue,
  },
  {
    ...generated("api::edit-issue"),
    call: {
      ...by,
      body: { fields: { customfield_10040: [{ accountId: ADA.accountId }] } },
    },
    dropped: [REVIEWERS],
    names: { ...issue, fields: ["Reviewers"], people: ["Ada Lovelace"] },
  },
  {
    ...generated("api::edit-issue"),
    call: {
      ...by,
      body: {
        update: {
          customfield_10023: [{ set: [{ value: "Red" }] }],
          labels: [{ set: ["roof"] }, { add: "wet" }],
        },
      },
    },
    dropped: ["Colour (id 10023): Green"],
    names: { ...issue, fields: ["Colour"] },
  },
  {
    // Emptied by null, as Jira takes it too.
    ...generated("api::edit-issue"),
    call: { ...by, body: { fields: { fixVersions: null } } },
    dropped: ["fixVersions: 2.0"],
    names: issue,
  },
  {
    ...generated("api::do-transition"),
    call: {
      ...by,
      body: {
        fields: { fixVersions: [{ name: "3.0" }] },
        transition: { id: "21" },
      },
    },
    dropped: ["fixVersions: 2.0"],
    names: { ...issue, ...moving },
  },
  {
    call: {
      fields: { components: [{ name: "Gutter" }] },
      key: "PROJ-1",
      labels: ["wet", "urgent"],
    },
    contract: taking(updateIssue),
    dropped: ["labels: roof", "components: Tiles"],
    lineOf: BY_HAND["issues::update"].asked.shown,
    name: "issues::update",
    names: issue,
  },
  {
    call: { fields: { labels: ["roof"] }, key: "PROJ-1", to: "Done" },
    contract: taking(transitionIssue),
    dropped: ["labels: wet"],
    lineOf: BY_HAND["issues::transition"].asked.shown,
    name: "issues::transition",
    names: { ...issue, ...moving },
  },
  {
    ...generated("api::set-columns"),
    call: { body: { columns: ["summary"] }, id: 10_001 },
    dropped: ["Key", "Points (id 10024)"],
    names: { filter: "All of it" },
  },
];
const COLUMNS = {
  [`${API}/filter/10001/columns`]: [
    { label: "Key", value: "issuekey" },
    { label: "Summary", value: "summary" },
    { label: "Points", value: "customfield_10024" },
  ],
};
const there = { ...HELD, ...COLUMNS };
const saying = (one: Case, dropped: readonly string[]) =>
  joined(one.call, { names: joined(one.names, { dropped }) });

test("what a new list takes away stands in the line, and is all of it", async () => {
  const made = await make(
    CASES.map((one) => ({
      allowed: true,
      contract: one.contract,
      input: saying(one, one.dropped),
      there,
    }))
  );
  for (const [at, one] of CASES.entries()) {
    const line = one.lineOf(saying(one, one.dropped));
    const says = one.dropped.map((each) => JSON.stringify(each)).join(", ");
    assert.ok(line.includes(`, TAKING AWAY ${says}`), `${one.name}: ${line}`);
    assert.equal(
      made[at]?.result._tag,
      "Success",
      `${one.name}: ${JSON.stringify(made[at]?.result)}`
    );
  }
});

test("a list that is not all of what goes stops the change once approved", async () => {
  const tries = CASES.flatMap((one) =>
    [[], [...one.dropped.slice(1), "labels: other"]].map((dropped) => ({
      allowed: true,
      contract: one.contract,
      input: saying(one, dropped),
      there,
    }))
  );
  for (const { result, sent } of await make(tries)) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasApproved,
      JSON.stringify(result)
    );
    assert.equal(result.failure.what, "names.dropped");
    assert.ok(
      sent.every((one) => one.startsWith("GET ")),
      sent.join(", ")
    );
  }
});

test("a call that replaces a list and does not say what goes asks nobody", () => {
  for (const { call, lineOf, name, names } of CASES) {
    assert.match(
      lineOf(joined(call, { names })),
      /^This will be refused: names\.dropped has to say which .*an empty list when nothing goes/u,
      name
    );
  }
});

test("adding or removing single values, and one value in place of another, need no list of what goes", async () => {
  const { contract, lineOf } = generated("api::edit-issue");
  const inputs = [
    { update: { labels: [{ add: "new" }, { remove: "wet" }] } },
    { fields: { duedate: null, priority: { name: "Low" } } },
  ].map((body) => ({ ...by, body, names: issue }));
  for (const input of inputs) {
    assert.match(lineOf(input), /^Change PROJ-1/u);
    assert.doesNotMatch(lineOf(input), /TAKING AWAY/u);
  }
  const made = await make(
    inputs.map((input) => ({ allowed: true, contract, input, there }))
  );
  for (const { result } of made) {
    assert.equal(result._tag, "Success", JSON.stringify(result));
  }
  assert.match(
    lineOf({
      ...by,
      body: { update: { labels: [{ add: "new" }] } },
      names: joined(issue, { dropped: ["labels: wet"] }),
    }),
    /refused: names\.dropped names something this call does not touch/u
  );
});

const holding = (fields: Schema.JsonObject) => ({
  ...there,
  [ISSUE]: { fields: joined({ summary: TITLE }, fields), key: "PROJ-1" },
});

test("a field Jira says nothing of, or a value it does not name, is not replaced", async () => {
  const { contract } = generated("api::edit-issue");
  const input = {
    ...by,
    body: { fields: { components: [] } },
    names: { ...issue, dropped: [] },
  };
  const made = await make(
    [
      holding({}),
      holding({ components: [{ id: "1" }] }),
      holding({ components: null }),
    ].map((each) => ({ allowed: true, contract, input, there: each }))
  );
  const [silent, nameless, none] = made;
  for (const each of [silent, nameless]) {
    assert.ok(
      each?.result._tag === "Failure" &&
        each.result.failure instanceof NotWhatWasApproved
    );
    assert.equal(each.result.failure.reason, "unreadable");
  }
  assert.equal(none?.result._tag, "Success", JSON.stringify(none?.result));
});

test("a filter that had no columns of its own loses none", async () => {
  const { contract } = generated("api::set-columns");
  const { [`${API}/filter/10001/columns`]: _none, ...without } = there;
  const [made] = await make([
    {
      allowed: true,
      contract,
      input: {
        body: { columns: ["summary"] },
        id: 10_001,
        names: { dropped: [], filter: "All of it" },
      },
      there: without,
    },
  ]);
  assert.equal(made?.result._tag, "Success", JSON.stringify(made?.result));
});
