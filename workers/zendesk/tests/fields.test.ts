// Every field a call that asks can give is in the line the person reads: each contract's input is
// gone through field by field, so a new field fails here until the line says it.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { changes } from "./changes.ts";
import { linesOfAny } from "./gate.ts";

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
  assert.equal(asking.length, 11);
});

for (const one of changes) {
  test(`${one.id}: every field it takes changes the line`, async () => {
    const seen = new Map<string, string>();
    for (const [sample, line] of await one.samples()) {
      assert.doesNotMatch(line, /refused/u, `${sample}: ${line}`);
      assert.equal(seen.get(line), undefined, `${sample} is not in: ${line}`);
      seen.set(line, sample);
    }
  });

  test(`${one.id}: a long text is cut where it shows, or the call is refused`, async () => {
    for (const [sample, line] of await one.samples("Road trip ".repeat(20))) {
      assert.ok(line.length <= 256, `${sample}: ${line.length}`);
      assert.ok(
        !line.includes("Road") || line.includes("(200 characters)"),
        line
      );
    }
  });
}

type Inputs = Parameters<typeof linesOfAny>[1];
/** Changes that name what they are about, and nothing to change. */
const NOTHING = [
  {
    linesOf: async (inputs: Inputs) =>
      await linesOfAny(contracts.describeUpdateTicket, inputs),
    input: { id: 7, requester_now: "ada@example.com", subject_now: "Jam" },
  },
  {
    linesOf: async (inputs: Inputs) =>
      await linesOfAny(contracts.describeUpdateApiToken, inputs),
    input: { description_now: "Support", id: 4 },
  },
];

test("the line says that a call changes nothing, whether or not the engine's own field is beside it", async () => {
  for (const { input, linesOf } of NOTHING) {
    // oxlint-disable-next-line no-await-in-loop -- one function after the other.
    const lines = await linesOf([
      input,
      { ...input, _caller_worker_id: "c-1" },
    ]);
    assert.equal(lines.length, 2);
    for (const line of lines) {
      assert.match(line, /^This will be refused: it changes nothing/u);
    }
  }
});

test("a call is said to be refused whatever the person says exactly when its function refuses it", async () => {
  const problems = await Promise.all(
    changes.map(async (one) => await one.toldOtherwise())
  );
  assert.deepEqual(problems.flat(), []);
});
