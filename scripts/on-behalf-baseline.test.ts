import assert from "node:assert/strict";

import { test } from "vitest";

import { repo } from "./gate-fixtures.ts";
import {
  canonical,
  comparedTo,
  parseAccepted,
  parseBaseline,
  parseExits,
  pruned,
  readAccepted,
  regenerated,
} from "./on-behalf-baseline.ts";
import type { Mark } from "./on-behalf-ratchet.ts";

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

test("pruning keeps what is still unmarked, in its own list, and adds nothing", () => {
  assert.deepEqual(pruned(baseline, unmarked), {
    backlog: { shop: ["shop::still"] },
    sendsOrSpends: { shop: { "shop::pay": "pays" } },
  });
});

test("regenerating lists every unmarked write and keeps the reasons of sends and spends", () => {
  assert.deepEqual(regenerated(baseline, unmarked), {
    backlog: {
      shop: ["shop::new", "shop::still"],
      untracked: ["untracked::a"],
    },
    sendsOrSpends: { shop: { "shop::pay": "pays" } },
  });
});

test("the file is read through its schema; empty text is no baseline", () => {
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

test("the file has one order: sendsOrSpends first, workers and ids sorted", () => {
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

test("the exits file is read through its schema; empty text is no exits", () => {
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

test("the accepted ids are whole ids, each with why; empty text is none", () => {
  assert.deepEqual(parseAccepted(""), []);
  assert.deepEqual(parseAccepted('[{"id":"shop::pass-on","why":"x"}]'), [
    { id: "shop::pass-on", why: "x" },
  ]);
  for (const id of ["shop", "shop::", "shop::*", "*", "shop::.+", ""]) {
    assert.throws(() => parseAccepted(JSON.stringify([{ id, why: "x" }])));
  }
  assert.throws(() => parseAccepted('[{"id":"shop::pass-on","why":""}]'));
  assert.throws(() => parseAccepted('[{"id":"shop::pass-on"}]'));
});

// A line here lets a write go unmarked, so adding one is also a change to this test.
test("exactly these ids are accepted", () => {
  assert.deepEqual(
    readAccepted().map(({ id }) => id),
    ["connect::call-tool"]
  );
});

test("a write joins only on a base that accepted it, and its line goes with it", ({
  onTestFinished,
}) => {
  const shop = repo();
  onTestFinished(shop.remove);
  const list = "scripts/on-behalf/shop.json";
  const lines = "scripts/on-behalf-accepted.json";
  const accepts = '[{"id":"shop::pass-on","why":"only its caller knows"}]';
  const listed = '{"sendsOrSpends":{"shop::pass-on":"any call"}}';
  const plain: Mark = {
    event: false,
    onBehalf: undefined,
    readOnly: false,
    refuses: false,
  };
  const passOn = new Map([["shop::pass-on", plain]]);
  const nothing = new Map<string, Mark>();
  const problems = (base: string, marks: ReadonlyMap<string, Mark>) =>
    comparedTo(shop.root, base, marks)?.problems;

  const before = shop.commit({ "scripts/on-behalf/other.json": "{}" });
  const accepted = shop.commit({ [lines]: accepts });
  assert.deepEqual(problems(before, nothing), []);
  const joined = shop.commit({ [list]: listed });
  assert.deepEqual(problems(accepted, passOn), []);
  // The same tree in one change, line and write together: it would accept itself.
  assert.match(
    problems(before, passOn)?.join("\n") ?? "",
    /^shop::pass-on was added to scripts\/on-behalf\/shop\.json \(sendsOrSpends\)[^\n]*$/u
  );
  // Marked since: it left the list, and its line has to go too.
  const sends = new Map([
    ["shop::pass-on", { ...plain, onBehalf: "sends" as const }],
  ]);
  shop.commit({ [list]: null });
  assert.match(
    problems(joined, sends)?.join("\n") ?? "",
    /^scripts\/on-behalf-accepted\.json accepts shop::pass-on, [^\n]*$/u
  );
  // Deleted: the same.
  assert.match(
    problems(joined, nothing)?.join("\n") ?? "",
    /^scripts\/on-behalf-accepted\.json accepts shop::pass-on, /u
  );
  shop.commit({ [lines]: "[]" });
  assert.deepEqual(problems(joined, sends), []);
});
