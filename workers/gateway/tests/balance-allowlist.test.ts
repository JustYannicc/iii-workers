import assert from "node:assert/strict";
import { test } from "node:test";

import { call, memoryState } from "iii-effect";

import { balanceExplain, balanceRun } from "../src/balance-contract.ts";
import { list } from "./balance-fixtures.ts";
import { harness } from "./harness.ts";

await test("a rule outside the process allowlist falls back to the built-in and explains why", async () => {
  const stub = harness(
    { "auth-files": { body: list() } },
    {
      balance: { rule: "fixture::unapproved-rule" },
      balanceRules: [],
      state: memoryState(),
      ruleFailure: {
        code: "FORBIDDEN",
        message: "The custom rule must stay uncalled.",
      },
    }
  );
  const run = await stub.run(call(balanceRun, { trigger: ["manual"] }));
  assert.ok(run._tag === "Success");
  assert.match(run.success.issue ?? "", /GATEWAY_BALANCE_RULES/u);
  const explain = await stub.run(call(balanceExplain, {}));
  assert.ok(explain._tag === "Success");
  assert.equal(explain.success.issue, run.success.issue);
  assert.deepEqual(
    explain.success.vendors[0]?.accounts.map(({ weight }) => weight),
    [86, 14]
  );
});
