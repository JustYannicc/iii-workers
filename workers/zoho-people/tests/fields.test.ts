// Every field a call that asks can give is in the line the person reads: each contract's input is
// gone through field by field, so a new field fails here until the line says it.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { changes } from "./changes.ts";
import { linesOf, linesOfAny } from "./gate.ts";

const Asking = Schema.Struct({
  approvalDescribe: Schema.String,
  id: Schema.String,
  refuses: Schema.optionalKey(Schema.Undefined),
});
const asking = Object.values(contracts).filter(Schema.is(Asking));

test("every function that asks the person is gone through here", () => {
  assert.deepEqual(
    changes.map(({ id }) => id).toSorted(),
    asking.map(({ id }) => id).toSorted()
  );
  assert.equal(asking.length, 24);
});

for (const one of changes) {
  test(`${one.id}: every field it takes changes the line`, async () => {
    const seen = new Map<string, string>();
    for (const [sample, line] of await one.samples()) {
      assert.doesNotMatch(line, /refused/u, sample);
      assert.equal(seen.get(line), undefined, `${sample} is not in: ${line}`);
      seen.set(line, sample);
    }
  });

  test(`${one.id}: a long text is cut where it shows, or the call is refused`, async () => {
    for (const [sample, line] of await one.samples("Road trip ".repeat(20))) {
      assert.ok(line.length <= 256, `${sample}: ${line.length}`);
      assert.ok(
        !line.includes("Road") || /\((?:200 characters|of 200)\)/u.test(line),
        line
      );
    }
  });
}

/** Changes that name what they are about, and nothing to change. */
const NOTHING = [
  {
    describe: contracts.describeUpdateFor,
    input: {
      approval_now: "notsubmitted",
      date_now: "2026-03-05",
      employee: "grace@example.com",
      id: "469505000000267001",
      job_name_now: "Vacation",
    },
  },
];

test("the line says that a call changes nothing, whether or not the engine's own field is beside it", async () => {
  for (const { describe, input } of NOTHING) {
    // oxlint-disable-next-line no-await-in-loop -- one function after the other.
    const lines = await linesOfAny(describe, [
      input,
      { ...input, _caller_worker_id: "c-1" },
    ]);
    assert.equal(lines.length, 2);
    for (const line of lines) {
      assert.match(line, /^This will be refused: it changes nothing/u);
    }
  }
});

test("whose something is, by their mail address, is said with what is odd about it", async () => {
  const none = "no call has an address";
  const problems = await Promise.all(
    changes.map(async (one) => await one.unmarked())
  );
  const found = problems.flat();
  // That one names a day's log beside the timesheet, so what is odd has no room and the call is refused.
  const FULL = "zoho-people::timesheets::decide: a call with another letter";
  assert.deepEqual(
    found.filter(
      (problem) => !(problem.endsWith(none) || problem.startsWith(FULL))
    ),
    []
  );
  const [decided = ""] = await linesOf(contracts.describeDecideTimesheet, [
    {
      decision: "approved",
      employee: "grace@ex\u0430mple.com",
      from: "2026-03-05",
      id: "900000000000000009",
      name: "Week 10",
      to: "2026-03-06",
    },
  ]);
  assert.match(decided, / of "grace@ex\u0430mple\.com" \(CYRILLIC \u0430\), /u);
  // Those that name somebody by an address, and not only by name.
  assert.ok(changes.length - found.length >= 8, `${found.length}`);
});

/** Of a timesheet that goes for good, whether the person can be shown it, by how long the address of its owner is. */
const isShownFor = async (host: string) => {
  const call = {
    from: "2026-03-05",
    hours_now: 3,
    id: "900000000000000009",
    name: "Week 10",
    status_now: "pending" as const,
    to: "2026-03-06",
  };
  const lines = await linesOf(
    contracts.describeDeleteTimesheet,
    Array.from({ length: 150 }, (_, length) => ({
      ...call,
      employee: `${"a".repeat(length + 1)}@${host}`,
    }))
  );
  return lines.map((line) => !line.includes("be refused"));
};

test("a letter such as \u00FC refuses nothing a plain one would not", async () => {
  const known = await isShownFor("example.com");
  assert.ok(known.includes(true) && known.includes(false));
  assert.deepEqual(await isShownFor("ex\u00E4mple.com"), known);
  // check-public: allow-next-line example.com with an umlaut, nobody's host
  assert.deepEqual(await isShownFor("xn--exmple-cua.com"), known);
});

test("a call is said to be refused whatever the person says exactly when its function refuses it", async () => {
  const problems = await Promise.all(
    changes.map(async (one) => await one.toldOtherwise())
  );
  assert.deepEqual(problems.flat(), []);
});
