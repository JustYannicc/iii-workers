import assert from "node:assert/strict";

import { Schema } from "effect";
import { call, memoryState } from "iii-effect";
import { test } from "vitest";

import { BALANCE_SCOPE } from "../src/balance-store.ts";
import { balanceExplain, balanceRun } from "../src/contracts.ts";
import { FILES, list, noFileName } from "./balance-fixtures.ts";
import { FIXTURE_NOW } from "./fixtures.ts";
import { harness, tagOf } from "./harness.ts";

const inBalanceScope = Schema.is(
  Schema.Struct({ scope: Schema.Literal(BALANCE_SCOPE) })
);

const secondIndex = "bbbbbb2222222222";
const tick = () => call(balanceRun, { trigger: ["manual"] });

test("a private proxy error body never reaches the balancing failure or wide event", async () => {
  const stub = harness({
    "auth-files": {
      status: 500,
      body: {
        error: `Cannot read /data/auths/${FILES[0]} for member@example.com`,
      },
    },
  });
  const result = await stub.run(tick());
  assert.ok(result._tag === "Failure");
  noFileName(JSON.stringify(result.failure));
  assert.match(result.failure.message, /UnexpectedAnswer \(HTTP 500\)/u);
  const events = await stub.eventsOf(balanceRun.id);
  noFileName(JSON.stringify(events));
  // The wide event names the failure by its tag alone; the status is on the failure itself.
  assert.match(JSON.stringify(events), /"failure":"BalanceFailed"/u);
});

test("a state read failure keeps its private text out of the balancing failure and wide event", async () => {
  const state = memoryState();
  const stub = harness(
    { "auth-files": { body: list() } },
    {
      state: (id, payload) => {
        if (id === "state::get" && inBalanceScope(payload)) {
          throw new Error("Cannot open state for member@example.com");
        }
        return state(id, payload);
      },
    }
  );
  const result = await stub.run(tick());
  assert.ok(result._tag === "Failure");
  const events = await stub.eventsOf(balanceRun.id);
  noFileName(JSON.stringify([result.failure, ...events]));
  assert.match(result.failure.message, /read what was applied: state_failed$/u);
  assert.match(JSON.stringify(events), /"failure":"BalanceFailed"/u);
});

test("each successful run replaces its vendor results, including with an empty snapshot", async () => {
  const state = memoryState();
  state("state::set", {
    scope: BALANCE_SCOPE,
    key: "latest/main/claude",
    value: {
      accounts: [],
      even: false,
      kind: "claude",
      mode: "off",
      trigger: ["manual"],
      workedOutAt: new Date(FIXTURE_NOW).toISOString(),
    },
  });
  let files = list().files.map((entry) =>
    entry.auth_index === secondIndex ? { ...entry, provider: "codex" } : entry
  );
  const stub = harness(
    {},
    {
      respond: () => ({ body: { files } }),
      state,
    }
  );
  const latest = async () => {
    const result = await stub.run(call(balanceExplain, {}));
    assert.ok(result._tag === "Success");
    return result.success.vendors.map(({ kind }) => kind);
  };
  assert.deepEqual(await latest(), ["claude"]);
  assert.equal(await tagOf(stub.run(tick())), "Success");
  assert.deepEqual(await latest(), ["claude", "codex"]);

  files = files.filter(({ provider }) => provider === "codex");
  assert.equal(await tagOf(stub.run(tick())), "Success");
  assert.deepEqual(await latest(), ["codex"]);

  files = [];
  assert.equal(await tagOf(stub.run(tick())), "Success");
  assert.deepEqual(await latest(), []);
});

const checkRuleFailure = async (code: string, expected: RegExp) => {
  const stub = harness(
    { "auth-files": { body: list() } },
    {
      balance: { rule: "fixture::shares" },
      ruleFailure: {
        code,
        message: `Private: ${FILES[0]} member@example.com`,
      },
    }
  );
  const result = await stub.run(tick());
  assert.ok(result._tag === "Failure");
  noFileName(JSON.stringify(result.failure));
  assert.match(result.failure.message, expected);
  noFileName(JSON.stringify(await stub.eventsOf(balanceRun.id)));
};

test("replacement rule errors report an allow-listed code without private text", async () => {
  await checkRuleFailure("TIMEOUT", /ask rule: TIMEOUT$/u);
});

test("a replacement rule that ran and could not write its answer is told apart from one that crashed", async () => {
  await checkRuleFailure("answer_unwritten", /ask rule: answer_unwritten$/u);
  await checkRuleFailure("invocation_failed", /ask rule: invocation_failed$/u);
});

test("replacement rule errors discard codes outside the allowlist", async () => {
  await checkRuleFailure("member@example.com", /ask rule: rule_failed$/u);
});
