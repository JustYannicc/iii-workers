// The changes others see: nothing is sent without the person's approval of exactly that call,
// nothing is changed when a number names something else than they read, and what goes to GitLab
// once both hold. No engine, no gate, no GitLab.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { changes } from "./changes.ts";

for (const [index, one] of changes.entries()) {
  const name = `${index + 1}. ${one.id}`;

  test(`${name} sends nothing the person said no to, or that no session asked`, async () => {
    const denied = await one.denied();
    assert.deepEqual([denied.failure, denied.paths], ["not_allowed", []]);
    const unasked = await one.unasked();
    assert.deepEqual(
      [unasked.failure, unasked.paths],
      ["not_through_harness", []]
    );
  });

  test(`${name} runs once when approved: ${one.expected.paths.join(", ")}`, async () => {
    const { bodies, failure, paths } = await one.approved();
    assert.deepEqual(paths, one.expected.paths);
    assert.deepEqual(bodies, one.expected.bodies);
    assert.equal(failure, "allow_used");
  });

  // gitlab::api answers with GitLab's status and body instead: api.test.ts.
  if (one.id !== contracts.api.id) {
    test(`${name} hands GitLab's refusal on without its words`, async () => {
      assert.deepEqual(await one.refused(), { code: "other", status: 403 });
    });
  }

  test(`${name} tells the person approving it what it does`, async () => {
    assert.equal(await one.line(), one.expected.line);
  });

  if (one.elsewhere !== undefined) {
    const { elsewhere } = one;
    test(`${name} changes nothing when GitLab has something else than the person read`, async () => {
      const { bodies, failure } = await elsewhere();
      assert.deepEqual(bodies, []);
      assert.match(
        failure,
        /^(?:not_found|other_audience|other_state|reads_otherwise)$/u
      );
    });
  }
}

const Asking = Schema.Struct({
  // The person's own click on a page asks nobody (items-click.test.ts).
  calledBy: Schema.optionalKey(Schema.Undefined),
  id: Schema.String,
  onBehalf: Schema.Literal("sends"),
  refuses: Schema.optionalKey(Schema.Undefined),
});

test("every function that asks is in the table", () => {
  const asking = Object.values(contracts)
    .filter(Schema.is(Asking))
    .map(({ id }) => id);
  assert.deepEqual(
    asking.toSorted(),
    [...new Set(changes.map(({ id }) => id))].toSorted()
  );
  assert.equal(asking.length, 47);
});

test("one send alone asks nobody: the person's own click on a page", () => {
  const Clicked = Schema.Struct({
    calledBy: Schema.String,
    callers: Schema.Literal("app"),
    id: Schema.String,
  });
  assert.deepEqual(
    Object.values(contracts)
      .filter(Schema.is(Clicked))
      .map(({ id }) => id),
    [contracts.changeItem.id]
  );
  assert.deepEqual(
    Object.values(contracts).flatMap((one) =>
      "calledBy" in one && one.calledBy !== undefined ? [one.id] : []
    ),
    [contracts.changeItem.id]
  );
});

test("a call is said to be refused whatever the person says exactly when its function refuses it", async () => {
  const problems = await Promise.all(
    changes.map(async (one) => await one.toldOtherwise())
  );
  assert.deepEqual(problems.flat(), []);
});
