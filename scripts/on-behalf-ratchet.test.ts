import assert from "node:assert/strict";

import { test } from "vitest";

import {
  addedExits,
  baselineProblems,
  exitsSince,
  goneWorkers,
  grownSince,
  listedIn,
  mayJoin,
  removedExits,
  sendsOrSpendsCount,
  staleAccepted,
} from "./on-behalf-ratchet.ts";
import type { Exit, Mark } from "./on-behalf-ratchet.ts";

test("the baseline admits the writes it lists, in either list, and only shrinks", () => {
  const baseline = {
    backlog: { shop: ["shop::a"] },
    sendsOrSpends: { shop: { "shop::send": "sends an email" } },
  };
  assert.deepEqual(listedIn(baseline, "shop"), ["shop::send", "shop::a"]);
  assert.deepEqual(listedIn(baseline, "other"), []);
  assert.equal(sendsOrSpendsCount(baseline), 1);
  assert.deepEqual(baselineProblems(["shop::a"], ["shop::a"]), []);
  assert.match(
    baselineProblems(["shop::a", "shop::new"], ["shop::a"])[0] ?? "",
    /shop::new changes something but does not say in whose name\. Fix: onBehalf/u
  );
  assert.match(
    baselineProblems([], ["shop::a"])[0] ?? "",
    /shop::a is listed in scripts\/on-behalf\/shop\.json but is marked now, or gone\. Fix: node scripts\/on-behalf-baseline\.ts/u
  );
  assert.deepEqual(
    goneWorkers(
      { backlog: { shop: [] }, sendsOrSpends: { gone: { "gone::a": "pays" } } },
      ["shop"]
    ),
    [
      "scripts/on-behalf/gone.json lists writes of gone, which is no worker. Fix: node scripts/on-behalf-baseline.ts, which removes it",
    ]
  );
});

test("the baseline may shrink and a backlog entry may move to sendsOrSpends, nothing else", () => {
  const base = {
    backlog: { shop: ["shop::a", "shop::b"] },
    sendsOrSpends: { shop: { "shop::send": "sends" } },
  };
  assert.deepEqual(
    grownSince(
      base,
      {
        backlog: { shop: ["shop::a"] },
        sendsOrSpends: { shop: { "shop::b": "pays", "shop::send": "sends" } },
      },
      []
    ),
    []
  );
  assert.deepEqual(
    grownSince(
      base,
      {
        backlog: { shop: ["shop::a", "shop::b", "shop::new"] },
        sendsOrSpends: { other: { "other::pay": "pays" }, shop: {} },
      },
      []
    ),
    [
      "other::pay was added to scripts/on-behalf/other.json (sendsOrSpends). Fix: mark it in its contract (onBehalf) instead; the list only shrinks",
      "shop::new was added to scripts/on-behalf/shop.json (backlog). Fix: mark it in its contract (onBehalf) instead; the list only shrinks",
    ]
  );
  // A send moved back into the backlog hides it: that is growth too.
  assert.match(
    grownSince(
      base,
      {
        backlog: { shop: ["shop::a", "shop::b", "shop::send"] },
        sendsOrSpends: {},
      },
      []
    )[0] ?? "",
    /shop::send was added .*\(backlog\), out of sendsOrSpends/u
  );
});

const door = { id: "shop::pass-on", why: "only its caller knows" };

test("only an id accepted before the change, and still, may join sendsOrSpends", () => {
  assert.deepEqual(mayJoin([door], [door]), ["shop::pass-on"]);
  // Accepted by the change itself, or no more.
  assert.deepEqual(mayJoin([], [door]), []);
  assert.deepEqual(mayJoin([door], []), []);
});

test("an accepted id lets in itself under sendsOrSpends, and nothing else", () => {
  const before = { backlog: { shop: ["shop::a"] }, sendsOrSpends: {} };
  const grown = (sendsOrSpends: Record<string, string>, backlog: string[]) =>
    grownSince(
      before,
      { backlog: { shop: backlog }, sendsOrSpends: { shop: sendsOrSpends } },
      ["shop::pass-on"]
    );
  assert.deepEqual(grown({ "shop::pass-on": "anything" }, ["shop::a"]), []);
  // Its neighbours, whose ids begin or end as it does, stay out.
  for (const id of ["shop::pass-on::all", "shop::pass", "shop::sends"]) {
    assert.deepEqual(grown({ [id]: "sends", "shop::pass-on": "any" }, []), [
      `${id} was added to scripts/on-behalf/shop.json (sendsOrSpends). Fix: mark it in its contract (onBehalf) instead; the list only shrinks`,
    ]);
  }
  // The backlog never grows, not even by an accepted id.
  assert.match(
    grown({}, ["shop::a", "shop::pass-on"])[0] ?? "",
    /shop::pass-on was added .*\(backlog\)/u
  );
});

test("an accepted id that left the list, or is there without being on it, loses its line", () => {
  const listed = {
    backlog: {},
    sendsOrSpends: { shop: { "shop::pass-on": "any" } },
  };
  const nothing = { backlog: {}, sendsOrSpends: {} };
  const there = new Map([["shop::pass-on", {}]]);
  const stale = [
    "scripts/on-behalf-accepted.json accepts shop::pass-on, which scripts/on-behalf/shop.json does not list under sendsOrSpends. Fix: remove its line from scripts/on-behalf-accepted.json",
  ];
  // On the list, on its way there, or waiting for its function.
  assert.deepEqual(staleAccepted([door], listed, listed, there), []);
  assert.deepEqual(staleAccepted([door], nothing, listed, there), []);
  assert.deepEqual(staleAccepted([door], nothing, nothing, new Map()), []);
  // Deleted, marked in the change, and marked from the start.
  assert.deepEqual(staleAccepted([door], listed, nothing, new Map()), stale);
  assert.deepEqual(staleAccepted([door], listed, nothing, there), stale);
  assert.deepEqual(staleAccepted([door], nothing, nothing, there), stale);
  assert.deepEqual(staleAccepted([], listed, nothing, there), []);
});

const marked = (
  onBehalf: Mark["onBehalf"],
  more: Partial<Mark> = {}
): Mark => ({
  event: false,
  onBehalf,
  readOnly: false,
  refuses: false,
  ...more,
});

const base = {
  backlog: { shop: ["shop::tidy", "shop::read", "shop::event", "shop::old"] },
  sendsOrSpends: {
    shop: {
      "shop::comment": "a comment others read",
      "shop::pay": "pays",
      "shop::renamed": "posts",
      "shop::unlock": "opens a door",
    },
  },
};
const empty = { backlog: {}, sendsOrSpends: {} };
// shop::renamed is now shop::posts::create; shop::old is deleted.
const marks = new Map<string, Mark>([
  ["shop::comment", marked("nobody_else")],
  ["shop::pay", marked("spends", { refuses: true })],
  ["shop::unlock", marked("acts_physically")],
  ["shop::tidy", marked("nobody_else")],
  ["shop::read", marked(undefined, { readOnly: true })],
  ["shop::event", marked(undefined, { event: true })],
  ["shop::posts::create", marked("sends")],
]);
const none = { base: [], head: [] };
const added = (head: Exit[]) => ({ base: [], head });

test("a write leaves the baseline by saying that it deletes for good, without a line", () => {
  const { problems } = exitsSince(
    { backlog: { shop: ["shop::wipe"] }, sendsOrSpends: {} },
    empty,
    new Map([["shop::wipe", marked("deletes_for_good")]]),
    none
  );
  assert.deepEqual(problems, []);
});

test("a write leaves the baseline by saying it sends, spends or acts; every other exit fails, from either list", () => {
  const { left, problems } = exitsSince(base, empty, marks, none);
  assert.deepEqual(
    problems
      .map((problem) => problem.split(" ")[0] ?? "")
      .toSorted((a, b) => a.localeCompare(b)),
    [
      "shop::comment",
      "shop::event",
      "shop::old",
      "shop::read",
      "shop::renamed",
      "shop::tidy",
    ]
  );
  assert.match(
    problems.find((problem) => problem.startsWith("shop::renamed")) ?? "",
    /left scripts\/on-behalf\/shop\.json \(sendsOrSpends\) gone: renamed or deleted, without saying it sends, spends or acts and without a line added for it in this change/u
  );
  // Every write that left is printed with how; a refusing spend says so.
  assert.equal(left.length, 8);
  assert.ok(
    left.includes('shop::pay (sendsOrSpends): marked "spends", refuses')
  );
  assert.deepEqual(exitsSince(base, base, marks, none), {
    left: [],
    problems: [],
  });
});

test('a line this change adds lets a write leave when its "to" says what the code says', () => {
  const { left, problems } = exitsSince(
    base,
    empty,
    marks,
    added([
      { id: "shop::comment", to: "nobody_else", why: "x" },
      { id: "shop::tidy", to: "nobody_else", why: "own list" },
      { id: "shop::read", to: "readOnly", why: "reads" },
      { id: "shop::event", to: "private", why: "an event now" },
      {
        id: "shop::renamed",
        to: "renamed:shop::posts::create",
        why: "renamed",
      },
      { id: "shop::old", to: "deleted", why: "gone" },
    ])
  );
  assert.deepEqual(problems, []);
  assert.ok(
    left.includes(
      'shop::tidy (backlog): marked "nobody_else"; declared: to nobody_else, own list'
    )
  );
});

test('a declared "to" that is not what the code says fails', () => {
  for (const [id, to] of [
    ["shop::read", "nobody_else"],
    ["shop::tidy", "readOnly"],
    ["shop::event", "nobody_else"],
    ["shop::renamed", "renamed:shop::nowhere"],
    ["shop::old", "nobody_else"],
  ] as const) {
    const { problems } = exitsSince(
      base,
      empty,
      marks,
      added([{ id, to, why: "x" }])
    );
    assert.ok(
      problems.some((problem) =>
        problem.startsWith(
          `${id} is declared to have gone to ${to}, but its code says`
        )
      ),
      `${id} → ${to}`
    );
  }
});

test("only a line this change adds counts: one declared earlier, or ahead of its exit, does not", () => {
  const line = {
    id: "shop::comment",
    to: "nobody_else",
    why: "declared ahead",
  };
  // Declared in an earlier change, while nothing left: it fails there.
  const early = exitsSince(base, base, marks, added([line]));
  assert.match(
    early.problems[0] ?? "",
    /scripts\/on-behalf\/shop\.json gains an exits line for shop::comment, which did not leave its list in this change/u
  );
  // The later change that makes the exit, the line already in its base, is not let through by it.
  const later = exitsSince(base, empty, marks, { base: [line], head: [line] });
  assert.ok(
    later.problems.some((problem) => problem.startsWith("shop::comment left"))
  );
  // A write that says it acts needs no line; one added for it fails.
  assert.match(
    exitsSince(
      base,
      empty,
      marks,
      added([{ id: "shop::unlock", to: "nobody_else", why: "x" }])
    ).problems.find((problem) => problem.startsWith("shop::unlock")) ?? "",
    /needs no line/u
  );
});

test("the exits file only grows: a removed or changed line fails, an added one passes", () => {
  const before: Exit[] = [
    { id: "shop::tidy", to: "nobody_else", why: "own list" },
  ];
  assert.deepEqual(removedExits(before, before), []);
  assert.deepEqual(
    removedExits(before, [
      ...before,
      { id: "shop::read", to: "readOnly", why: "reads" },
    ]),
    []
  );
  assert.match(
    removedExits(before, [])[0] ?? "",
    /scripts\/on-behalf\/shop\.json no longer has the exits line for shop::tidy \(to nobody_else\)\. Fix: put it back/u
  );
  assert.match(
    removedExits(before, [
      { id: "shop::tidy", to: "nobody_else", why: "changed" },
    ])[0] ?? "",
    /scripts\/on-behalf\/shop\.json changed the exits line for shop::tidy/u
  );
  assert.deepEqual(
    addedExits(before, [...before, { id: "shop::x", to: "deleted", why: "y" }]),
    [{ id: "shop::x", to: "deleted", why: "y" }]
  );
});

test("an edited exits line is reported once, as changed, not also as a line gained", () => {
  const was: Exit = { id: "shop::tidy", to: "nobody_else", why: "own list" };
  const edited: Exit = { ...was, why: "reworded" };
  const since = exitsSince(base, base, marks, { base: [was], head: [edited] });
  assert.deepEqual(
    since.problems.filter((problem) => problem.includes("shop::tidy")),
    []
  );
  assert.deepEqual(
    removedExits([was], [edited]).map((problem) =>
      problem.slice(0, problem.indexOf(" (to"))
    ),
    ["scripts/on-behalf/shop.json changed the exits line for shop::tidy"]
  );
});
