// The functions that ask: nothing is sent without the person's approval of exactly that call,
// nothing is changed when Zoho has something else than they read, and what goes out once both hold.
import assert from "node:assert/strict";

import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { changes } from "./changes.ts";
import { allowed, lineOf, lineOfUntyped, unasked, untyped } from "./gate.ts";
import { ID, world } from "./there.ts";

// The employee's record is read once per account while the worker runs, by whichever call is first.
const isMyRecord = (path: string) =>
  path.startsWith("GET /people/api/forms/employee/getRecords");

for (const one of changes) {
  test(`${one.id} sends nothing the person said no to, or that no session asked`, async () => {
    const denied = await one.denied();
    assert.deepEqual([denied.failure, denied.paths], ["not_allowed", []]);
    const outside = await one.unasked();
    assert.deepEqual(
      [outside.failure, outside.paths],
      ["not_through_harness", []]
    );
  });

  test(`${one.id} does exactly what was approved`, async () => {
    const ran = await one.approved();
    assert.equal(ran.failure, undefined, ran.said);
    assert.deepEqual(
      ran.paths.filter((path) => !isMyRecord(path)),
      one.expected.paths.filter((path) => !isMyRecord(path))
    );
    assert.equal(ran.changes.length, 1);
    assert.deepEqual(one.sentBy(ran), one.expected.sent);
    assert.deepEqual(ran.answer, one.expected.answer);
  });

  test(`${one.id} tells the person approving it what it does`, async () => {
    assert.equal(await one.line(), one.expected.line);
  });

  for (const [at, elsewhere] of one.elsewhere.entries()) {
    test(`${one.id} changes nothing when Zoho has it otherwise (${at + 1})`, async () => {
      const ran = await elsewhere();
      assert.deepEqual(ran.changes, []);
      assert.match(ran.failure ?? "", /^(?:reads_otherwise|somebody_elses)$/u);
      // What Zoho has instead is not said: a failure ends up in traces.
      assert.doesNotMatch(ran.said, /Grace|grace|Sick/u);
    });
  }
}

const leave = {
  from: "2026-03-05",
  id: ID,
  to: "2026-03-06",
  type_name: "Vacation",
};

test("a colleague's request is cancelled only when the person read whose it is", async () => {
  const theirs = world({ mine: false });
  const has: typeof theirs = (sent) =>
    sent.method === "GET" ? theirs(sent) : world()(sent);
  const named = await allowed(
    contracts.cancelLeave,
    { ...leave, employee_name: "Grace Hopper" },
    has
  );
  assert.equal(named.changes.length, 1);
  const wrong = await allowed(
    contracts.cancelLeave,
    { ...leave, employee_name: "Linus Pauling" },
    has
  );
  assert.deepEqual([wrong.failure, wrong.changes], ["reads_otherwise", []]);
});

test("a field the function does not take is refused by its name, and the person is told so", async () => {
  const input = { ...leave, notify: "team@example.com" };
  const refused = await unasked(untyped(contracts.cancelLeave), input, world());
  assert.match(refused.said, /it takes no field notify/u);
  assert.deepEqual(refused.paths, []);
  const line = await lineOfUntyped(contracts.describeCancelLeave, input);
  assert.match(line, /^This will be refused: it takes no field notify/u);
});

test("the person's own time functions refuse a field they do not take", async () => {
  const refused = await unasked(
    untyped(contracts.startTimer),
    { date: "2026-03-05", job_id: "1", user: "grace@example.com" },
    world()
  );
  assert.match(refused.said, /it takes no field user/u);
  assert.deepEqual(refused.paths, []);
});

test("what the person could not read whole is refused before anyone is asked", async () => {
  const input = { ...leave, type_name: "V".repeat(240) };
  const refused = await unasked(untyped(contracts.cancelLeave), input, world());
  assert.match(refused.said, /256 characters/u);
  assert.deepEqual(refused.paths, []);
  const line = await lineOf(contracts.describeCancelLeave, input);
  assert.match(line, /^This will be refused/u);
});
