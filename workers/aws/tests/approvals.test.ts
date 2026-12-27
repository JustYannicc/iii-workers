// Running a script administers (`onBehalf: "administers"`), so it is refused for every caller,
// whatever a person allowed; its describe line still says in words where, as whom and what would
// run; and the approvals an earlier version prepared are dropped by the scheduled check.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { checkAccounts } from "../src/check-contract.ts";
import { SCOPE } from "../src/choices.ts";
import {
  describeRunScript,
  listAccounts,
  NotOffered,
  runScript,
} from "../src/contracts.ts";
import type { Approval } from "../src/contracts.ts";
import { agentCall, standIn, WORK_ID } from "./stand-in.ts";

type StandIn = ReturnType<typeof standIn>;

const signed = (world: StandIn) =>
  world.sent.filter((each) => each.sign !== undefined);

const approval: Approval = {
  account: "work",
  account_name: "shop-prod",
  arguments: { code: "print(1)" },
  aws_account_id: "111122223333",
  expires: "2026-12-13T12:30:00.000Z",
  production: true,
  quote: "4f1c2a9e-1111-4222-8333-444455556666",
  region: "us-east-1",
  role: "ReadOnly",
};

test("the describe line says where, as whom, in which Region and what would run", async () => {
  const world = standIn();
  const described = await world.run(
    call(describeRunScript, { arguments: approval })
  );
  assert.ok(described._tag === "Success");
  assert.equal(
    described.success.summary,
    'In AWS account shop-prod (111122223333, marked as PRODUCTION) as role ReadOnly, Region us-east-1, through the sign-in work: run "print(1)". Its output returns to the caller.'
  );
  const other = await world.run(
    call(describeRunScript, {
      arguments: { ...approval, arguments: { code: "print(1)", timeout: 30 } },
    })
  );
  assert.ok(other._tag === "Success");
  assert.match(
    other.success.summary,
    /: run "print\(1\)", with the arguments timeout\. Its output returns to the caller\.$/u
  );
  assert.equal(signed(world).length, 0);
});

test("a script never runs: refused for an agent even on a person's allow, the receipt left, nothing signed", async () => {
  const world = standIn();
  world.allow(approval, runScript.id);
  const result = await world.run(agentCall(runScript, approval));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotOffered);
  assert.match(result.failure.message, /never run for an agent/u);
  assert.equal(world.gate.size, 1, "the person's allow is not spent");
  assert.equal(signed(world).length, 0);
});

test("a script is refused the same way for a direct call and another worker's call", async () => {
  const world = standIn({}, { worker: "another-worker" });
  world.allow(approval, runScript.id);
  const [direct, stamped] = await Promise.all([
    world.run(call(runScript, approval)),
    world.run(agentCall(runScript, approval)),
  ]);
  for (const result of [direct, stamped]) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered,
      JSON.stringify(result)
    );
  }
  assert.equal(signed(world).length, 0);
});

test("the scheduled check drops the approvals an earlier version prepared, and keeps the rest", async () => {
  const world = standIn();
  const key = `approval/${approval.quote}`;
  const stored = (at: string) =>
    world.state("state::get", { key: at, scope: SCOPE });
  const gone = { value: null };
  world.state("state::set", {
    key,
    scope: SCOPE,
    value: JSON.stringify({
      approval,
      function: runScript.id,
      identity: "x",
      used: false,
    }),
  });
  // The sign-in's saved choices, which the check keeps.
  await world.run(call(listAccounts, {}));
  assert.notDeepEqual(stored(key), gone);
  const result = await world.run(call(checkAccounts, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(stored(key), gone);
  assert.notDeepEqual(stored(`account/${WORK_ID}`), gone);
});
