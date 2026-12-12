import assert from "node:assert/strict";
import { test } from "node:test";

import {
  canonical,
  parseBaseline,
  parseExits,
  pruned,
  regenerated,
} from "./on-behalf-baseline.ts";

const baseline = {
  backlog: { gone: ["gone::a"], shop: ["shop::marked", "shop::still"] },
  sendsOrSpends: {
    shop: { "shop::pay": "pays", "shop::paid": "pays" },
    tidy: { "tidy::send": "sends" },
  },
};
const unmarked = {
  shop: ["shop::new", "shop::pay", "shop::still"],
  untracked: ["untracked::a"],
};

await test("pruning keeps what is still unmarked, in its own list, and adds nothing", () => {
  assert.deepEqual(pruned(baseline, unmarked), {
    backlog: { shop: ["shop::still"] },
    sendsOrSpends: { shop: { "shop::pay": "pays" } },
  });
});

await test("regenerating lists every unmarked write and keeps the reasons of sends and spends", () => {
  assert.deepEqual(regenerated(baseline, unmarked), {
    backlog: {
      shop: ["shop::new", "shop::still"],
      untracked: ["untracked::a"],
    },
    sendsOrSpends: { shop: { "shop::pay": "pays" } },
  });
});

await test("the file is read through its schema; empty text is no baseline", () => {
  assert.deepEqual(parseBaseline(""), { backlog: {}, sendsOrSpends: {} });
  assert.deepEqual(parseBaseline(JSON.stringify(baseline)), baseline);
  assert.throws(() => parseBaseline('{"shop":["shop::a"]}'));
  assert.throws(
    () =>
      parseBaseline(
        JSON.stringify({
          backlog: { shop: ["shop::pay"] },
          sendsOrSpends: { shop: { "shop::pay": "pays" } },
        })
      ),
    /shop::pay under both sendsOrSpends and backlog/u
  );
});

await test("the file has one order: sendsOrSpends first, workers and ids sorted", () => {
  const ordered = canonical({
    backlog: { shop: ["shop::b", "shop::a"], art: ["art::x"] },
    sendsOrSpends: { zoo: { "zoo::b": "x", "zoo::a": "y" }, art: {} },
  });
  assert.deepEqual(Object.keys(ordered), ["sendsOrSpends", "backlog"]);
  assert.deepEqual(Object.keys(ordered.sendsOrSpends), ["art", "zoo"]);
  assert.deepEqual(Object.keys(ordered.sendsOrSpends.zoo ?? {}), [
    "zoo::a",
    "zoo::b",
  ]);
  assert.deepEqual(ordered.backlog, {
    art: ["art::x"],
    shop: ["shop::a", "shop::b"],
  });
});

await test("the exits file is read through its schema; empty text is no exits", () => {
  assert.deepEqual(parseExits(""), []);
  assert.deepEqual(
    parseExits('[{"id":"shop::a","to":"nobody_else","why":"own list"}]'),
    [{ id: "shop::a", to: "nobody_else", why: "own list" }]
  );
  assert.throws(() => parseExits('[{"id":"shop::a","to":"","why":"x"}]'));
  // "to" names where it went, one of five.
  assert.throws(() =>
    parseExits('[{"id":"shop::a","to":"somewhere","why":"x"}]')
  );
  assert.deepEqual(
    parseExits('[{"id":"shop::a","to":"renamed:shop::b","why":"x"}]').length,
    1
  );
  assert.throws(() => parseExits('{"shop::a":"x"}'));
});
