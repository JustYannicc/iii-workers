import assert from "node:assert/strict";
import { Buffer } from "node:buffer";

import { call } from "iii-effect";
import { test } from "vitest";

import { historySync, usageAccounts } from "../src/contracts.ts";
import { FIXTURE_NOW as now } from "./fixtures.ts";
import {
  event,
  historyHarness,
  historyKey,
  managerRef,
} from "./history-fixtures.ts";

const historyIdSecretName = "TEST_HISTORY_ID_KEY";
const historyIdKey = Buffer.alloc(32, 1).toString("hex");
const historyIdSecretRef = `secret://${historyIdSecretName}`;
const hour = 3_600_000;

test("the allowed secrets-backed history identifier key deduplicates reimports", async (context) => {
  const stub = historyHarness(context, {
    rows: [event(1, now - hour)],
    historyIdSecretName,
    secret: (ref) => {
      if (ref === historyIdSecretRef) {
        return historyIdKey;
      }
      return ref === managerRef ? historyKey : "test-connection-key";
    },
  });
  const first = await stub.run(call(historySync, { reconcile: false }));
  assert.equal(first._tag, "Success");
  if (first._tag === "Success") {
    assert.equal(first.success.rowsAdded, 1);
  }
  const repeated = await stub.run(call(historySync, { reconcile: false }));
  assert.equal(repeated._tag, "Success");
  if (repeated._tag === "Success") {
    assert.equal(repeated.success.rowsAdded, 0);
  }
  assert.equal(stub.resolved(), 4);
  const read = await stub.run(
    call(usageAccounts, {
      from: new Date(now - hour).toISOString(),
      to: new Date(now).toISOString(),
    })
  );
  assert.equal(read._tag, "Success");
  if (read._tag === "Success") {
    assert.equal(read.success.groups[0]?.accountDisplay?.kind, "current");
  }
});

test("a history id secret a destination may receive is refused before anything is resolved", async (context) => {
  const stub = historyHarness(context, {
    rows: [],
    historyIdSecretName,
    historyIdSecretListed: true,
    secret: () => historyIdKey,
  });
  const result = await stub.run(call(historySync, { reconcile: false }));
  assert.equal(result._tag, "Failure");
  if (result._tag === "Failure") {
    assert.equal(result.failure._tag, "HistoryReadFailure");
    assert.match(result.failure.message, /local only/u);
  }
  assert.equal(stub.resolved(), 0);
});

test("the history id secret is never sent as the admin key, even when a list allows it", async (context) => {
  const stub = historyHarness(context, {
    rows: [event(1, now - hour)],
    historyIdSecretName,
    historyIdSecretListed: true,
    adminKey: historyIdSecretRef,
    secret: () => historyIdKey,
  });
  const result = await stub.run(call(historySync, { reconcile: false }));
  assert.equal(result._tag, "Failure");
  if (result._tag === "Failure") {
    assert.equal(result.failure._tag, "DestinationNotAllowed");
  }
  assert.equal(stub.resolved(), 0);
  assert.equal(stub.requests.length, 0);
});
