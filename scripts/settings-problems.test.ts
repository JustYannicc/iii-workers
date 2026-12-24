import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { settingsFormat } from "../packages/iii-effect/src/settings-entry.ts";
import { addedSettings } from "./settings-pending.ts";
import { settingsProblems } from "./settings-problems.ts";

/** How many problems a field with this help has. */
const problemsOf = (description: string) =>
  settingsProblems({ properties: { wait: { title: "Wait", description } } })
    .length;

test("every field needs a title and help, including nested list and map members", () => {
  const covered = {
    title: "Servers",
    description: "Choose which servers to use.",
  };
  const problems = settingsProblems({
    properties: {
      name: { title: "Name", description: " " },
      list: {
        ...covered,
        items: { properties: { address: { description: "Server address." } } },
      },
      byName: {
        ...covered,
        additionalProperties: { anyOf: [{ properties: { port: {} } }] },
      },
    },
  });
  assert.deepEqual(
    problems.map((problem) => problem.split(" ")[1]),
    ["name", "list.*.address", "byName.*.port"]
  );
});

test("a field in a tuple or behind a key pattern is checked too", () => {
  const covered = { title: "Pair", description: "Choose a pair." };
  const inside = { properties: { port: {} } };
  const problems = settingsProblems({
    properties: {
      pair: { ...covered, prefixItems: [inside] },
      named: { ...covered, patternProperties: { "^x-": inside } },
    },
  });
  assert.deepEqual(
    problems.map((problem) => problem.split(" ")[1]),
    ["pair.*.port", "named.*.port"]
  );
});

test("a named schema is refused, since the form cannot draw what it points to", () => {
  class Rule extends Schema.Class<Rule>("Rule")({ limit: Schema.Int }) {}
  const covered = { description: "Choose a value.", title: "Value" };
  const problems = settingsProblems(
    settingsFormat(
      Schema.Struct({ rules: Schema.Array(Rule).annotate(covered) }),
      {}
    )
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /^Setting rules\.\* uses a named schema/u);
});

test("exceptions disappear with the missing help and cannot move to another worker", () => {
  const old = { shop: ["limit", "wait"] };
  assert.deepEqual(addedSettings(old, { shop: ["wait"] }), []);
  assert.deepEqual(
    addedSettings(old, { newShop: ["limit"], shop: ["other"] }),
    ["newShop.limit", "shop.other"]
  );
  assert.equal(
    settingsProblems(
      {
        properties: {
          limit: { title: "Limit", description: "How many items to return." },
        },
      },
      ["limit"]
    ).length,
    1
  );
});

test("help is one sentence, so a second one, a semicolon or a missing full stop fails", () => {
  assert.equal(problemsOf("How long to wait, such as 1.5 hours."), 0);
  assert.equal(problemsOf("Fit names such as mail::* or a.b.c."), 0);
  assert.equal(problemsOf("How long to wait. 0 waits for ever."), 1);
  assert.equal(problemsOf('Say "yes." Then wait.'), 1);
  assert.equal(problemsOf("How long to wait; 0 waits for ever."), 1);
  assert.equal(problemsOf("How long to wait"), 1);
});
