// A script is prepared as an approval that says in words what would run; running it administers
// (`onBehalf: "administers"`), so it is refused for every caller, whatever a person allowed.
import assert from "node:assert/strict";

import type { JsonObject } from "effect/Schema";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  CredentialInArguments,
  NotOffered,
  prepareScript,
  runScript,
  describeRunScript,
  HiddenCharacters,
  NotShownWhole,
} from "../src/contracts.ts";
import { agentCall, standIn } from "./stand-in.ts";

type StandIn = ReturnType<typeof standIn>;

const signed = (world: StandIn) =>
  world.sent.filter((each) => each.sign !== undefined);

const prepared = async (
  world: StandIn,
  over: Partial<{
    aws_account: string;
    role: string;
    arguments: JsonObject;
  }> = {}
) => {
  const result = await world.run(
    call(prepareScript, {
      arguments: { code: "print(1)" },
      aws_account: "shop-prod",
      region: "us-east-1",
      role: "ReadOnly",
      ...over,
    })
  );
  assert.ok(result._tag === "Success");
  return result.success.approval;
};

test("prepare says in words exactly what would run, marked production, and signs nothing; the gate shows the same line", async () => {
  const world = standIn();
  const result = await world.run(
    call(prepareScript, {
      arguments: { code: "print(1)" },
      aws_account: "shop-prod",
      region: "us-east-1",
      role: "ReadOnly",
    })
  );
  assert.ok(result._tag === "Success");
  const { approval, summary } = result.success;
  assert.equal(approval.aws_account_id, "111122223333");
  assert.equal(approval.production, true);
  assert.equal(
    summary,
    "In AWS account shop-prod (111122223333, marked as PRODUCTION) as role ReadOnly, Region us-east-1, through the sign-in work: run print(1). Its output returns to the caller."
  );
  // approval-gate's describe call for the held run says the same.
  const described = await world.run(
    call(describeRunScript, { arguments: approval })
  );
  assert.ok(described._tag === "Success");
  assert.equal(described.success.summary, summary);
  assert.equal(signed(world).length, 0);
});

test("credentials in arguments are refused when preparing", async () => {
  const world = standIn();
  const keyId = ["AKIA", "ABCDEFGHIJKLMNOP"].join("");
  const result = await world.run(
    call(prepareScript, {
      arguments: { code: `key = '${keyId}'` },
      aws_account: "Sandbox",
      region: "us-east-1",
      role: "ReadOnly",
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof CredentialInArguments
  );
});

test("arguments approval-gate would not show whole are refused when preparing: a long string, a hidden name", async () => {
  const world = standIn();
  for (const args of [
    { code: "x".repeat(257) },
    { code: "print(1)", token: "abc" },
    // The gate exempts this key only at the call's top level; here it is one level down.
    { _caller_worker_id: "x".repeat(300), code: "print(1)" },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one world, cases in order
    const result = await world.run(
      call(prepareScript, {
        arguments: args,
        aws_account: "Sandbox",
        region: "us-east-1",
        role: "ReadOnly",
      })
    );
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotShownWhole
    );
  }
  // 256 characters is shown whole.
  await prepared(world, { arguments: { code: "x".repeat(256) } });
  assert.equal(signed(world).length, 0);
});

test("a script with a character the person cannot see, or one that reorders text, is refused when preparing", async () => {
  const world = standIn();
  for (const [hidden, code] of [
    ["\u202E", "U+202E"],
    ["\u200B", "U+200B"],
    ["\u{E0041}", "U+E0041"],
    ["\uFFF9", "U+FFF9"],
    ["\u{E0080}", "U+E0080"],
    ["\u2800", "U+2800"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one world, cases in order
    const result = await world.run(
      call(prepareScript, {
        arguments: { code: `print(1)${hidden}` },
        aws_account: "Sandbox",
        region: "us-east-1",
        role: "ReadOnly",
      })
    );
    assert.ok(
      result._tag === "Failure" && result.failure instanceof HiddenCharacters
    );
    assert.equal(result.failure.code_point, code);
  }
  assert.equal(signed(world).length, 0);
});

test("a script names its Region: one that is not an AWS Region is refused before anything is prepared", async () => {
  const world = standIn();
  const result = await world.run(
    call(prepareScript, {
      arguments: { code: "print(1)" },
      aws_account: "Sandbox",
      region: "Frankfurt",
      role: "ReadOnly",
    })
  );
  assert.ok(result._tag === "Failure");
  assert.equal(signed(world).length, 0);
});

test("the line names the script and every other argument, and says where the output goes", async () => {
  const world = standIn();
  const result = await world.run(
    call(prepareScript, {
      arguments: { code: "print(1)", timeout: 30 },
      aws_account: "Sandbox",
      region: "us-east-1",
      role: "ReadOnly",
    })
  );
  assert.ok(result._tag === "Success");
  assert.match(
    result.success.summary,
    /: run print\(1\), with the arguments timeout\. Its output returns to the caller\.$/u
  );
});

test("a script never runs: refused for an agent even on a person's allow, the receipt and the approval left, nothing signed", async () => {
  const world = standIn();
  const approval = await prepared(world);
  world.allow(approval, runScript.id);
  const result = await world.run(agentCall(runScript, approval));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotOffered);
  assert.match(result.failure.message, /never run for an agent/u);
  assert.equal(world.gate.size, 1, "the person's allow is not spent");
  assert.equal(signed(world).length, 0);
});

test("a script is refused the same way for a direct call and another worker's call", async () => {
  const world = standIn({}, { worker: "another-worker" });
  const approval = await prepared(world);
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
