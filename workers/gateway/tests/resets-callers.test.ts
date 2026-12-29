// Only a person at the console page may read or use resets, and only on a personal gateway.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { call, CallFailed } from "iii-effect";
import { test } from "vitest";
import { parse } from "yaml";

import { isRecord, matches, ruleOf } from "../../../scripts/worker-shape.ts";
import {
  resetsAllow,
  resetsList,
  resetsUsed,
  resetUse,
  resetUseWhenEmpty,
} from "../src/contracts.ts";
import { managedFunctions, personalFunctions } from "../src/served.ts";
import { CLAUDE, world } from "./resets-fixtures.ts";

test.each([
  "harness",
  "mcp-apps",
  "cron",
  "queue",
  "watch",
  "iii-cli:call",
  null,
])(
  "%s can neither read nor use a reset, even with a good offer",
  async (caller) => {
    const page = world();
    const input = await page.press(CLAUDE);
    const other = world({ caller, state: page.state });
    for (const attempt of [
      await other.use(input),
      await other.run(call(resetsList, {})),
    ]) {
      assert.ok(
        attempt._tag === "Failure" && attempt.failure instanceof CallFailed
      );
      assert.equal(attempt.failure.code, "denied");
    }
    assert.deepEqual(other.seen, []);
  }
);

test("both functions say they are the page's own, and the policy file denies them to agents first", async () => {
  const policy: unknown = parse(
    await readFile(
      path.resolve(import.meta.dirname, "../iii-permissions.yaml"),
      "utf-8"
    )
  );
  assert.ok(isRecord(policy) && Array.isArray(policy.rules));
  const rules = policy.rules.map(ruleOf);
  for (const spec of [resetsList, resetUse, resetsUsed, resetsAllow]) {
    assert.equal(spec.callers, "app");
    assert.deepEqual(spec.visibility, ["app"]);
    const first = rules.find(
      (rule) => rule !== undefined && matches(rule.pattern, spec.id)
    );
    assert.equal(first?.deny, true, spec.id);
  }
  assert.equal(resetUse.onBehalf, "nobody_else");
  // An observer sees the answer, which can hold an address.
  assert.equal(resetsList.observable, false);
});

const ids = (served: readonly { readonly spec: { readonly id: string } }[]) =>
  served.map(({ spec }) => spec.id);

test("a managed gateway does not have the functions at all", () => {
  const managed = managedFunctions();
  assert.ok(ids(managed).length > 0);
  assert.deepEqual(
    ids(managed).filter((id) => id.startsWith("gateway::resets::")),
    []
  );
  assert.deepEqual(
    ids(personalFunctions()).filter((id) => id.startsWith("gateway::resets::")),
    [
      resetsList.id,
      resetUse.id,
      resetUseWhenEmpty.id,
      resetsUsed.id,
      resetsAllow.id,
    ]
  );
});
