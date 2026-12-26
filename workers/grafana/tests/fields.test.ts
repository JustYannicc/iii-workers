// Every field a call that asks can give is in the line the person reads: each contract's input is
// gone through field by field, so a new field fails here until the line says it.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { changes } from "./changes.ts";
import { untyped } from "./gate.ts";
import { answering, ok } from "./harness.ts";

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
  assert.equal(asking.length, 8);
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

test("a misspelt name inside a matcher of a silence is refused by that name", async () => {
  const { run, sent } = answering(() => ok({}));
  const result = await run(
    call(untyped(contracts.createSilence), {
      comment: "Upgrade",
      matchers: [{ is_regx: true, name: "alertname", value: "Disk.*" }],
      minutes: 30,
    })
  );
  assert.ok(result._tag === "Failure");
  assert.match(
    JSON.stringify(result.failure),
    /it takes no field is_regx, only/u
  );
  assert.equal(sent.length, 0);
});

test("a call is said to be refused whatever the person says exactly when its function refuses it", async () => {
  const problems = await Promise.all(
    changes.map(async (one) => await one.toldOtherwise())
  );
  assert.deepEqual(problems.flat(), []);
});
