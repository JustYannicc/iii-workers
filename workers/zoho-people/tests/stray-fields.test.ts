// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. A write whose route is not built holds to it already.
import assert from "node:assert/strict";

import { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { changes } from "./changes.ts";
import { linesOfAny } from "./gate.ts";
import type { Describe } from "./gate.ts";

const fieldsOf = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Json)
);
const jsonOf = Schema.decodeUnknownSync(Schema.Json);
const STRAY = { not_a_field: "Later" };
const SAID = /it takes no field not_a_field/u;
const REFUSED = /^This will be refused: it takes no field not_a_field/u;

/** A write that asks nobody or whose route is not built, what writes its line, and a call it takes. */
const other = <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: Describe<I> | undefined,
  call: NoInfer<I>
) => ({
  id: contract.id,
  lines: async () =>
    describe === undefined
      ? undefined
      : await linesOfAny(describe, [
          jsonOf(call),
          jsonOf({ ...call, ...STRAY }),
        ]),
  take: (more: Partial<typeof STRAY>) => {
    Schema.decodeUnknownSync(contract.input)({ ...call, ...more });
  },
});
const OTHERS = [
  other(contracts.startBreak, contracts.describeStartBreak, {}),
  other(contracts.endBreak, contracts.describeEndBreak, {}),
  other(contracts.decideRequest, contracts.describeDecideRequest, {
    decision: "approved",
    id: "1",
    kind: "leave",
  }),
  other(contracts.withdrawTimesheet, contracts.describeWithdrawTimesheet, {
    id: "1",
  }),
  other(contracts.cancelLeaveDays, contracts.describeCancelLeaveDays, {
    days: ["2026-03-06"],
    id: "1",
  }),
  other(contracts.changeSetting, contracts.describeChangeSetting, {
    area: "breaks",
    change: "Lunch break from 12:00",
  }),
  // The person's own time, which asks nobody.
  other(contracts.createTimeLog, undefined, {
    date: "2026-03-05",
    hours: 1,
    job_id: "1",
  }),
  other(contracts.updateTimeLog, undefined, { id: "1", work_item: "Plans" }),
  other(contracts.startTimer, undefined, { date: "2026-03-05", job_id: "1" }),
  other(contracts.pauseTimer, undefined, { time_log_id: "1" }),
  other(contracts.resumeTimer, undefined, { time_log_id: "1" }),
  other(contracts.signIn, undefined, { minutes: 5 }),
];

const Write = Schema.Struct({ id: Schema.String, onBehalf: Schema.String });

test("every write is gone through here", () => {
  assert.deepEqual(
    Object.values(contracts)
      .filter(Schema.is(Write))
      .map(({ id }) => id)
      .toSorted(),
    [...changes, ...OTHERS].map(({ id }) => id).toSorted()
  );
});

for (const one of OTHERS) {
  test(`${one.id} refuses a field it does not take, and its line says which`, async () => {
    one.take({});
    assert.throws(() => {
      one.take(STRAY);
    }, SAID);
    const lines = await one.lines();
    if (lines !== undefined) {
      const [taken = "", stray = ""] = lines;
      assert.notEqual(taken, "");
      assert.doesNotMatch(taken, /refused/u);
      assert.match(stray, REFUSED);
    }
  });
}

for (const one of changes) {
  test(`${one.id} refuses a field it does not take, and its line says which`, async () => {
    const lines = await one.linesWith((input) => [
      { ...fieldsOf(input), ...STRAY },
    ]);
    assert.ok(lines.length > 0);
    for (const line of lines) {
      assert.match(line, REFUSED);
    }
  });
}
