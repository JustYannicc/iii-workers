// The subtraction audit on small known layouts: what it must find, and what it must not. Teams of
// one, two, three and five members; variables per member per day, or per member per 15 minutes.
import assert from "node:assert/strict";

import { test } from "vitest";

import { audit } from "./differencing/audit.ts";
import type { Figure } from "./differencing/audit.ts";

const teams = {
  t1: ["m1"],
  t2: ["m2", "m3"],
  t3: ["m4", "m5", "m6"],
  t5: ["m7", "m8", "m9", "m10", "m11"],
};
const everyone = Object.values(teams).flat();
const days = ["d1", "d2"];
const daily = Object.fromEntries(
  everyone.flatMap((member) => days.map((day) => [`${member}.${day}`, member]))
);

const sum = (id: string, who: readonly string[], on = days): Figure => ({
  id,
  terms: Object.fromEntries(
    who.flatMap((member) => on.map((day) => [`${member}.${day}`, 1]))
  ),
});

const named = (
  members: Readonly<Record<string, string>>,
  figures: readonly Figure[]
) =>
  audit({ figures, members })
    .map((found) => found.members.join("+"))
    .toSorted();

const run = (figures: readonly Figure[]) => named(daily, figures);

/** Variables that exist: `spec` names who drew in each interval. */
const drew = (spec: Readonly<Record<string, readonly string[]>>) =>
  Object.fromEntries(
    Object.entries(spec).flatMap(([interval, who]) =>
      who.map((member) => [`${member}.${interval}`, member])
    )
  );

const over = (
  id: string,
  members: Readonly<Record<string, string>>,
  intervals: readonly string[],
  who: readonly string[],
  coefficient = 1
): Figure => ({
  id,
  terms: Object.fromEntries(
    intervals.flatMap((interval) =>
      who.flatMap((member) =>
        Object.hasOwn(members, `${member}.${interval}`)
          ? [[`${member}.${interval}`, coefficient] as const]
          : []
      )
    )
  ),
});

test("teams of three or more and the pool total leave nothing under three", () => {
  assert.deepEqual(
    run([sum("t3", teams.t3), sum("t5", teams.t5), sum("pool", everyone)]),
    []
  );
  assert.deepEqual(
    run([
      sum("t3", teams.t3),
      sum("t5", teams.t5),
      ...days.map((day) => sum(`pool.${day}`, everyone, [day])),
      ...days.map((day) => sum(`t3.${day}`, teams.t3, [day])),
      ...days.map((day) => sum(`t5.${day}`, teams.t5, [day])),
    ]),
    []
  );
});

test("an idle member turns a three-member remainder into a pair", () => {
  const idle = { ...daily };
  delete idle["m1.d2"];
  const strip = (figure: Figure): Figure => ({
    ...figure,
    terms: Object.fromEntries(
      Object.entries(figure.terms).filter(([variable]) =>
        Object.hasOwn(idle, variable)
      )
    ),
  });
  assert.deepEqual(
    named(
      idle,
      [
        sum("pool.d2", everyone, ["d2"]),
        sum("t3.d2", teams.t3, ["d2"]),
        sum("t5.d2", teams.t5, ["d2"]),
      ].map(strip)
    ),
    ["m2+m3"]
  );
});

test("a team of one is its member, and a team of two its pair", () => {
  assert.deepEqual(run([sum("t1", teams.t1)]), ["m1"]);
  assert.deepEqual(
    run([sum("t2.30", teams.t2), sum("t2.7", teams.t2, ["d2"])]),
    ["m2+m3"]
  );
});

test("a per-head average is a pool total, and a published pair makes its complement single", () => {
  assert.deepEqual(
    run([sum("t3", teams.t3), sum("t5", teams.t5), sum("perHead", everyone)]),
    []
  );
  assert.deepEqual(
    run([
      sum("t3", teams.t3),
      sum("t5", teams.t5),
      sum("pool", everyone),
      sum("t2", teams.t2),
    ]),
    ["m1", "m2+m3"]
  );
  assert.deepEqual(run([sum("t3", teams.t3)]), []);
});

test("an interval figure minus a certified total over its active members leaves a pair", () => {
  const members = drew({ i: [...teams.t2, ...teams.t3, ...teams.t5] });
  assert.deepEqual(
    named(members, [
      over("pool.i", members, ["i"], everyone),
      over("certified.i", members, ["i"], [...teams.t3, ...teams.t5]),
    ]),
    ["m2+m3"]
  );
});

test("a rolling window across a single-member hour isolates that member, unless that hour is withheld", () => {
  const members = drew({ h2: everyone, h3: ["m9"] });
  const window = (id: string, hours: readonly string[]) =>
    over(id, members, hours, everyone);
  assert.deepEqual(
    named(members, [window("a", ["h1", "h2"]), window("b", ["h2", "h3"])]),
    ["m9"]
  );
  assert.deepEqual(named(members, [window("a", ["h1", "h2"])]), []);
});

test("a capacity drop or a pool figure over a single-member interval is that member", () => {
  const drop = drew({ q0: everyone, q1: ["m1"] });
  assert.deepEqual(
    named(drop, [
      over("pool.q0", drop, ["q0"], everyone),
      over("drop.q1", drop, ["q1"], everyone),
    ]),
    ["m1"]
  );
  const cell = drew({ q0: everyone, q1: ["m7"] });
  assert.deepEqual(named(cell, [over("pool.q1", cell, ["q1"], everyone)]), [
    "m7",
  ]);
});

const five = ["p1", "p2", "p3", "p4", "p5"];
const cumulative = (
  members: Readonly<Record<string, string>>,
  id: string,
  quarters: readonly string[]
) => over(id, members, quarters, five, -1);

test("remaining-capacity readings at every quarter: one active member is exact, two a pair, five nothing", () => {
  const one = drew({ q1: five, q2: ["p1"] });
  assert.deepEqual(
    named(one, [
      cumulative(one, "r1", ["q1"]),
      cumulative(one, "r2", ["q1", "q2"]),
    ]),
    ["p1"]
  );
  const busy = drew({ q1: five, q2: five });
  assert.deepEqual(
    named(busy, [
      cumulative(busy, "r1", ["q1"]),
      cumulative(busy, "r2", ["q1", "q2"]),
    ]),
    []
  );
  const two = drew({ q1: five, q2: ["p1", "p2"] });
  assert.deepEqual(
    named(two, [
      cumulative(two, "r1", ["q1"]),
      cumulative(two, "r2", ["q1", "q2"]),
    ]),
    ["p1+p2"]
  );
});

test("readings that never bracket a single-member quarter pass, until a certified sub-interval is published beside them", () => {
  const members = drew({ q1: five, q2: ["p1"], q3: ["p2", "p3", "p4"] });
  const readings = [
    cumulative(members, "r1", ["q1"]),
    cumulative(members, "r3", ["q1", "q2", "q3"]),
  ];
  assert.deepEqual(named(members, readings), []);
  assert.deepEqual(
    named(members, [...readings, over("certified.q3", members, ["q3"], five)]),
    ["p1"]
  );
});

test("a day total over every quarter beside readings either side of a single-member quarter isolates it", () => {
  const members = drew({ q1: five, q2: ["p1"], q3: ["p2", "p3", "p4"] });
  const day = over("day", members, ["q1", "q2", "q3"], five);
  assert.deepEqual(
    named(members, [
      over("a", members, ["q1"], five),
      over("b", members, ["q3"], five),
      day,
    ]),
    ["p1"]
  );
  assert.deepEqual(named(members, [day]), []);
  const late = drew({ q1: five, q2: ["p1"] });
  const early = over("a", late, ["q1"], five);
  assert.deepEqual(
    named(late, [early, over("dayAll", late, ["q1", "q2"], five)]),
    ["p1"]
  );
  assert.deepEqual(
    named(late, [early, over("dayCertified", late, ["q1"], five)]),
    []
  );
});

const cell = (id: string, variables: readonly string[]): Figure => ({
  id,
  terms: Object.fromEntries(variables.map((variable) => [variable, 1])),
});

// Quarters q1 and q2 of one day; a reading after q1 sums q1, the day total sums both.
const seats = ["a", "b", "c", "d", "e"];

test("a reading after a busy quarter beside the day total isolates whoever drew after it", () => {
  for (const [late, target] of [
    [["a"], "a"],
    [["a", "b"], "a+b"],
  ] as const) {
    const members = drew({ q1: ["a", "b", "c"], q2: late });
    const reading = over("reading", members, ["q1"], seats, -1);
    const day = over("day", members, ["q1", "q2"], seats);
    // A per-head average over a fixed enrolment is the day total scaled.
    const average = over("average", members, ["q1", "q2"], seats, 3);
    assert.deepEqual(named(members, [day]), []);
    assert.deepEqual(named(members, [reading]), []);
    assert.deepEqual(named(members, [reading, day]), [target]);
    assert.deepEqual(named(members, [reading, average]), [target]);
  }
});

test("every ordered pair of active sets in a five-seat pool: only a certified quarter followed by an uncertified one leaks", () => {
  const sets = Array.from({ length: 31 }, (_, index) =>
    seats.filter(
      (_seat, place) => Math.floor((index + 1) / 2 ** place) % 2 === 1
    )
  );
  let leaks = 0;
  for (const first of sets) {
    for (const last of sets) {
      const members = drew({ q1: first, q2: last });
      const union = new Set([...first, ...last]);
      // A reading is published only while every quarter since the reset is certified; the day
      // total whenever the day had three distinct members.
      const figures = [
        ...(first.length >= 3 ? [over("r1", members, ["q1"], seats)] : []),
        ...(first.length >= 3 && last.length >= 3
          ? [over("r2", members, ["q1", "q2"], seats)]
          : []),
        ...(union.size >= 3 ? [over("day", members, ["q1", "q2"], seats)] : []),
      ];
      const found = named(members, figures);
      const expected =
        first.length >= 3 && last.length < 3 ? [last.join("+")] : [];
      assert.deepEqual(
        found,
        expected,
        `${first.join("")} then ${last.join("")}`
      );
      leaks += found.length;
    }
  }
  assert.equal(leaks, 240);
});

test("a provider's cell must match the quarter's certificate: a pool-wide yes does not cover a provider of one", () => {
  // In one quarter a, b and c draw on provider p, d alone on provider q.
  const members = drew({ "q.p": ["a", "b", "c"], "q.q": ["d"] });
  const p = cell("p", ["a.q.p", "b.q.p", "c.q.p"]);
  const q = cell("q", ["d.q.q"]);
  const all = cell("all", Object.keys(members));
  assert.deepEqual(named(members, [q]), ["d"]);
  assert.deepEqual(named(members, [p]), []);
  assert.deepEqual(named(members, [all, p]), ["d"]);
  assert.deepEqual(named(members, [all]), []);
});
