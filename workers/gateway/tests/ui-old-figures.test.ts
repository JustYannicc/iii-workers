// Which failures of a read leave the last figures on the Models page. A failure nobody listed clears.
import assert from "node:assert/strict";

import { CallFailed } from "iii-effect/contract";
import { test } from "vitest";

import { BalanceFailed } from "../src/balance-contract.ts";
import {
  InstanceUnreachable,
  KeyUnavailable,
  ManagementRefused,
  UnexpectedAnswer,
  UnknownInstance,
} from "../src/failures.ts";
import { HistoryReadFailure } from "../src/history-contract.ts";
import { accountsAway, balanceAway, noAnswer } from "../ui/src/old-figures.ts";

const instance = "main";
const failed = (code: string) =>
  new CallFailed({ code, functionId: "gateway::any", message: code });
const answered = (status: number) =>
  new UnexpectedAnswer({ instance, path: "auth-files", reason: "", status });
const balance = (reason: string) =>
  new BalanceFailed({ instance, reason, step: "read" });

for (const code of ["TIMEOUT", "interrupted", "function_not_found"]) {
  test(`${code} leaves the last figures of every read`, () => {
    assert.ok(noAnswer(failed(code)));
    assert.ok(accountsAway(failed(code)));
    assert.ok(balanceAway(failed(code)));
  });
}

for (const code of [
  "invocation_failed",
  "invocation_stopped",
  "denied",
  "held",
  "FORBIDDEN",
  "rules_unavailable",
  "undecodable_failure",
  "a_code_of_tomorrow",
]) {
  test(`${code} clears every read`, () => {
    assert.equal(noAnswer(failed(code)), false);
    assert.equal(accountsAway(failed(code)), false);
    assert.equal(balanceAway(failed(code)), false);
  });
}

test("the account list stays only while the proxy is away or broken", () => {
  assert.ok(accountsAway(new InstanceUnreachable({ instance, reason: "" })));
  assert.ok(accountsAway(answered(500)));
  assert.ok(accountsAway(answered(503)));
  for (const failure of [
    answered(499),
    answered(404),
    new KeyUnavailable({ code: "gone", instance }),
    new ManagementRefused({
      instance,
      reason: "",
      remembered: false,
      status: 503,
    }),
    new UnknownInstance({ instance, known: [] }),
  ]) {
    assert.equal(accountsAway(failure), false, failure.message);
  }
});

test("the shares stay only while the proxy or the balancer's own store is away", () => {
  assert.ok(balanceAway(balance("state_failed")));
  assert.ok(balanceAway(balance("InstanceUnreachable")));
  for (const reason of ["UnexpectedAnswer", "KeyUnavailable", "denied", ""]) {
    assert.equal(balanceAway(balance(reason)), false, reason);
  }
});

test("a failed history read is never told apart by its words", () => {
  for (const message of ["TIMEOUT", "interrupted", "InstanceUnreachable"]) {
    assert.equal(noAnswer(new HistoryReadFailure({ message })), false);
  }
});
