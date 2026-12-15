import assert from "node:assert/strict";

import { test } from "vitest";

import { addedSettings } from "./settings-pending.ts";
import { settingsProblems } from "./settings-problems.ts";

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
