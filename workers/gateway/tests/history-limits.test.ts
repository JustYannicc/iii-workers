import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { historyStatus, historySync } from "../src/contracts.ts";
import { FIXTURE_NOW as now } from "./fixtures.ts";
import { event, historyHarness } from "./history-fixtures.ts";

const hour = 3_600_000;

test("a Manager Plus response over historyMaxPageBytes fails before it is stored", async (context) => {
  const stub = historyHarness(context, {
    rows: [event(1, now - hour)],
    maxPageBytes: 64,
  });
  const result = await stub.run(call(historySync, { reconcile: false }));
  assert.equal(result._tag, "Failure");
  if (result._tag === "Failure") {
    assert.match(result.failure.message, /historyMaxPageBytes/u);
  }
  assert.equal(stub.requests.length, 1);
  const status = await stub.run(call(historyStatus, {}));
  assert.equal(status._tag, "Success");
  if (status._tag === "Success") {
    assert.equal(status.success.rows, 0);
  }
});

test("one history sync stops at historyMaxPagesPerSync and leaves its cursor to resume", async (context) => {
  const stub = historyHarness(context, {
    rows: [event(1, now - hour), event(2, now - hour)],
    pageSize: 1,
    maxPagesPerSync: 1,
  });
  const result = await stub.run(call(historySync, { reconcile: false }));
  assert.equal(result._tag, "Failure");
  if (result._tag === "Failure") {
    assert.match(result.failure.message, /historyMaxPagesPerSync/u);
  }
  assert.equal(stub.requests.length, 1);
  const status = await stub.run(call(historyStatus, {}));
  assert.equal(status._tag, "Success");
  if (status._tag === "Success") {
    assert.equal(status.success.rows, 1);
  }
});

test("the Models page can still read history when agents are denied", async (context) => {
  const stub = historyHarness(context, {
    rows: [event(1, now - hour)],
    caller: "browser:models",
  });
  const result = await stub.run(
    call(historySync, { reconcile: false }).pipe(
      Effect.andThen(call(historyStatus, {}))
    )
  );
  assert.equal(result._tag, "Success");
  if (result._tag === "Success") {
    assert.equal(result.success.rows, 1);
  }
});
