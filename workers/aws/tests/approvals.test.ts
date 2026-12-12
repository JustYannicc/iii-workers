// What runs only on a person's word: a script runs once, on approval-gate's receipt
// of a person allowing exactly that call, and are refused before AWS is asked in every other case.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";
import type { JsonObject } from "effect/Schema";
import { call } from "iii-effect";

import { SCOPE } from "../src/choices.ts";
import {
  Approval,
  ChooseTarget,
  CredentialInArguments,
  McpError,
  NotAsApproved,
  NeedsPersonApproval,
  prepareScript,
  QuoteGone,
  refreshAccounts,
  runScript,
  describeRunScript,
  ServiceUnavailable,
  setProduction,
  HiddenCharacters,
  NotShownWhole,
} from "../src/contracts.ts";
import {
  AGENT_SESSION,
  agentCall,
  asCalled,
  rpc,
  standIn,
} from "./stand-in.ts";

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

/** A person allowed the call in approval-gate; then the agent's call runs. */
const allowedRun = async (
  world: StandIn,
  approval: Approval,
  functionId = runScript.id
) => {
  world.allow(approval, functionId);
  return await world.run(agentCall(runScript, approval));
};

await test("prepare says in words exactly what would run, marked production, and signs nothing; the gate shows the same line", async () => {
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

await test("a script runs on a person's recorded allow, once, as exactly the approved account and role", async () => {
  const world = standIn();
  const approval = await prepared(world);
  const ran = await allowedRun(world, approval);
  assert.ok(ran._tag === "Success");
  assert.deepEqual(ran.success.text, ["ran"]);
  assert.deepEqual(signed(world).at(-1)?.sign, {
    account_id: "111122223333",
    origin: "mcp",
    role: "ReadOnly",
    wait_seconds: 60,
  });
  // The approved Region goes with the call as the default for the script's AWS operations.
  const sent = signed(world).at(-1);
  assert.ok(sent !== undefined);
  assert.equal(rpc(sent).params?._meta?.AWS_REGION, "us-east-1");
  // The receipt was taken; another allow of the same approval still finds it used.
  const spent = await world.run(agentCall(runScript, approval));
  assert.ok(
    spent._tag === "Failure" && spent.failure instanceof NeedsPersonApproval
  );
  const again = await allowedRun(world, approval);
  assert.ok(again._tag === "Failure" && again.failure instanceof QuoteGone);
});

await test("an allow for another call, another function or another session, and a direct call: all refused, nothing signed", async () => {
  const world = standIn();
  const approval = await prepared(world);
  // A person allowed other arguments, another function, another session: none is this call.
  world.allow({ ...approval, quote: "another" }, runScript.id);
  world.allow(approval, "aws::script::prepare");
  world.allow(approval, runScript.id, "someone-else");
  const refused = await world.run(agentCall(runScript, approval));
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof NeedsPersonApproval
  );
  world.allow(approval, runScript.id);
  const direct = await world.run(call(runScript, approval));
  assert.ok(
    direct._tag === "Failure" && direct.failure instanceof NeedsPersonApproval
  );
  assert.equal(signed(world).length, 0);
  // The approval itself was not used: the person's allow still runs it.
  const ran = await world.run(agentCall(runScript, approval));
  assert.ok(ran._tag === "Success");
});

await test("an approval changed after it was offered is refused, naming what changed", async () => {
  const world = standIn();
  const approval = await prepared(world);
  const edited = { ...approval, arguments: { code: "print(2)" } };
  world.allow(edited, runScript.id);
  const result = await world.run(agentCall(runScript, edited));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotAsApproved
  );
  assert.deepEqual(result.failure.changed, ["arguments"]);
  assert.equal(signed(world).length, 0);
});

await test("a mark changed, a role taken away or an account renamed since the approval: refused before signing", async () => {
  const world = standIn();
  const marked = await prepared(world);
  await world.run(
    call(setProduction, { aws_account_id: "111122223333", production: false })
  );
  const mark = await allowedRun(world, marked);
  assert.ok(mark._tag === "Failure" && mark.failure instanceof NotAsApproved);
  assert.deepEqual(mark.failure.changed, ["production"]);

  const roleGone = await prepared(world, {
    aws_account: "Sandbox",
    role: "Admin",
  });
  world.fake.accounts = [
    { id: "123456789012", name: "Sandbox", roles: ["ReadOnly"] },
    { id: "111122223333", name: "shop-prod", roles: ["ReadOnly"] },
  ];
  const role = await allowedRun(world, roleGone);
  assert.ok(role._tag === "Failure" && role.failure instanceof ChooseTarget);
  assert.match(role.failure.message, /no longer assigned/u);
  assert.equal(signed(world).length, 0);
});

await test("an approved account is matched by id only, never by a name that looks like one", async () => {
  const world = standIn({
    accounts: [
      { id: "111122223333", name: "444455556666", roles: ["ReadOnly"] },
    ],
  });
  const approval = await prepared(world, { aws_account: "444455556666" });
  // The approval names the account the name led to; the id is what runs.
  assert.equal(approval.aws_account_id, "111122223333");
  const forged = { ...approval, aws_account_id: "444455556666" };
  world.allow(forged, runScript.id);
  const result = await world.run(agentCall(runScript, forged));
  assert.ok(result._tag === "Failure");
  assert.equal(signed(world).length, 0);
});

await test("credentials in arguments are refused when preparing", async () => {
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

await test("a script's answer withholds secrets and a presigned link's signature", async () => {
  const world = standIn({
    tools: {
      aws___run_script: () => ({
        result: {
          content: [
            {
              text: 'SecretAccessKey: "abcdefghijklmnopqrstuvwxyz0123456789ABCD"',
              type: "text",
            },
            {
              text: "https://b.s3.amazonaws.com/k?X-Amz-Signature=deadbeef&X-Amz-Security-Token=IQo",
              type: "text",
            },
          ],
          structuredContent: {
            Credentials: {
              AccessKeyId: "ASIAABCDEFGHIJKLMNOP",
              SecretAccessKey: "s",
            },
            fields: {
              policy: "p",
              "x-amz-credential":
                "ASIAABCDEFGHIJKLMNOP/20260101/us-east-1/s3/aws4_request",
              "x-amz-security-token": "IQo",
              "X-Amz-Signature": "deadbeef",
            },
          },
        },
      }),
    },
  });
  const ran = await allowedRun(world, await prepared(world));
  assert.ok(ran._tag === "Success");
  assert.deepEqual(ran.success.text, [
    'SecretAccessKey: "[withheld]"',
    "https://b.s3.amazonaws.com/k?X-Amz-Signature=[withheld]&X-Amz-Security-Token=[withheld]",
  ]);
  assert.deepEqual(ran.success.structured, {
    Credentials: {
      AccessKeyId: "ASIAABCDEFGHIJKLMNOP",
      SecretAccessKey: "[withheld]",
    },
    fields: {
      policy: "p",
      "x-amz-credential": "[withheld]",
      "x-amz-security-token": "[withheld]",
      "X-Amz-Signature": "[withheld]",
    },
  });
});

await test("a script the engine or connect gave up on says it may have run; one refused before it went out says not", async () => {
  const cases = [
    { fails: { toolCallFails: "FORBIDDEN" }, mayHaveRun: false },
    { fails: { toolCallFails: "TIMEOUT" }, mayHaveRun: true },
    { fails: { toolCallFails: "invocation_failed" }, mayHaveRun: true },
    { fails: { unavailableAt: "tools/call" }, mayHaveRun: true },
    { fails: { unavailableAt: "initialize" }, mayHaveRun: false },
  ];
  for (const { fails, mayHaveRun } of cases) {
    const world = standIn(fails);
    // oxlint-disable-next-line no-await-in-loop -- each case is its own world, one after another
    const result = await allowedRun(world, await prepared(world));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof ServiceUnavailable
    );
    assert.equal(
      /may have run/u.test(result.failure.message),
      mayHaveRun,
      JSON.stringify(fails)
    );
  }
});

await test("a protocol error from AWS's MCP server is McpError, with secrets withheld", async () => {
  const world = standIn({
    tools: {
      aws___run_script: () => ({
        error: {
          code: -32_000,
          message: "failed: aws_session_token=abcdefghijklmnopqrstuvwxyz",
        },
      }),
    },
  });
  const result = await allowedRun(world, await prepared(world));
  assert.ok(result._tag === "Failure" && result.failure instanceof McpError);
  assert.match(result.failure.message, /aws_session_token=\[withheld\]/u);
});

await test("a passing refusal after the person's allow spends the allow but not the approval", async () => {
  const world = standIn();
  const approval = await prepared(world);
  world.fake.unknown = true;
  const unready = await allowedRun(world, approval);
  assert.ok(unready._tag === "Failure");
  world.fake.unknown = false;
  // The person allows the same approval again; it was never used.
  const ran = await allowedRun(world, approval);
  assert.ok(ran._tag === "Success");
});

await test("another sign-in connected under the same name cannot use an approval made for the first", async () => {
  const world = standIn();
  const approval = await prepared(world);
  world.fake.connectedAt = "2026-03-01T00:00:00.000Z";
  const result = await allowedRun(world, approval);
  assert.ok(result._tag === "Failure");
  assert.equal(signed(world).length, 0);
});

/** Rewrite the kept approval in iii's state, as something with state::set could. */
const rewriteKept = (
  world: StandIn,
  quote: string,
  change: (approval: Approval) => Approval
) => {
  const key = `approval/${quote}`;
  const kept = Schema.decodeUnknownSync(
    Schema.Struct({ value: Schema.String })
  )(world.state("state::get", { key, scope: SCOPE }));
  const record = Schema.decodeUnknownSync(
    Schema.Struct({
      approval: Approval,
      function: Schema.String,
      identity: Schema.String,
      used: Schema.Boolean,
    })
  )(JSON.parse(kept.value));
  const approval = change(record.approval);
  world.state("state::set", {
    key,
    scope: SCOPE,
    value: JSON.stringify({ ...record, approval }),
  });
  return approval;
};

await test("an approval past its time is refused", async () => {
  const world = standIn();
  const approval = await prepared(world);
  const lapsed = rewriteKept(world, approval.quote, (each) => ({
    ...each,
    expires: "2000-01-01T00:00:00.000Z",
  }));
  const result = await allowedRun(world, lapsed);
  assert.ok(result._tag === "Failure" && result.failure instanceof QuoteGone);
  assert.match(result.failure.message, /past its time/u);
});

await test("a call from a worker other than the harness is refused, even with the session stamp", async () => {
  const world = standIn({}, { worker: "another-worker" });
  const approval = await prepared(world);
  const result = await allowedRun(world, approval);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NeedsPersonApproval
  );
  assert.equal(signed(world).length, 0);
});

await test("an account renamed since the approval is refused, naming the name", async () => {
  const world = standIn();
  const approval = await prepared(world);
  world.fake.accounts = [
    { id: "123456789012", name: "Sandbox", roles: ["ReadOnly", "Admin"] },
    { id: "111122223333", name: "shop-production", roles: ["ReadOnly"] },
  ];
  await world.run(call(refreshAccounts, {}));
  const result = await allowedRun(world, approval);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotAsApproved
  );
  assert.deepEqual(result.failure.changed, ["account_name"]);
});

// approval-gate's ways of letting a call through, each its own test, on person-approval's gate
// stand-in: only a person's allow leaves a receipt.
const refusedWhenLetThroughBy =
  (mode: "hold" | "allow_rule" | "grant" | "full" | undefined) => async () => {
    const world = standIn();
    const approval = await prepared(world);
    if (mode !== undefined) {
      world.gate.decide(mode, AGENT_SESSION, runScript.id, asCalled(approval));
    }
    const result = await world.run(agentCall(runScript, approval));
    assert.ok(
      result._tag === "Failure" &&
        result.failure instanceof NeedsPersonApproval &&
        result.failure.reason === "not_allowed"
    );
    assert.equal(signed(world).length, 0);
  };

await test(
  "a script held, waiting for a person, is refused, nothing signed",
  refusedWhenLetThroughBy("hold")
);

await test(
  "a script the gate recorded no decision for is refused, nothing signed",
  refusedWhenLetThroughBy(undefined)
);

await test("with no approval-gate keeping receipts on the engine, a script is refused, nothing signed", async () => {
  const world = standIn({}, { gate: false });
  const approval = await prepared(world);
  const result = await world.run(agentCall(runScript, approval));
  assert.ok(
    result._tag === "Failure" &&
      result.failure instanceof NeedsPersonApproval &&
      (result.failure.reason === "no_gate" ||
        result.failure.reason === "gate_without_receipts")
  );
  assert.equal(signed(world).length, 0);
});

await test(
  "a script a standing allow rule let through is refused, nothing signed",
  refusedWhenLetThroughBy("allow_rule")
);

await test(
  "a script an approve-always grant let through is refused, nothing signed",
  refusedWhenLetThroughBy("grant")
);

await test(
  "a script a permissive mode let through is refused, nothing signed",
  refusedWhenLetThroughBy("full")
);

await test("a script the gate let through on a person's allow runs", async () => {
  const world = standIn();
  const approval = await prepared(world);
  world.gate.allow(runScript, approval, AGENT_SESSION);
  const result = await world.run(agentCall(runScript, approval));
  assert.ok(result._tag === "Success");
});

await test("arguments approval-gate would not show whole are refused when preparing: a long string, a hidden name", async () => {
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

await test("a script with a character the person cannot see, or one that reorders text, is refused when preparing", async () => {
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

await test("a stored approval whose script the person could not see whole is refused at run, even on their allow", async () => {
  const world = standIn();
  const approval = await prepared(world);
  const long = rewriteKept(world, approval.quote, (each) => ({
    ...each,
    arguments: { code: "x".repeat(300) },
  }));
  const tooLong = await allowedRun(world, long);
  assert.ok(
    tooLong._tag === "Failure" &&
      tooLong.failure instanceof NeedsPersonApproval &&
      tooLong.failure.reason === "not_shown_in_full"
  );
  const hidden = rewriteKept(world, approval.quote, (each) => ({
    ...each,
    arguments: { code: "print(1)\u202E" },
  }));
  const reordered = await allowedRun(world, hidden);
  assert.ok(
    reordered._tag === "Failure" &&
      reordered.failure instanceof HiddenCharacters
  );
  assert.equal(signed(world).length, 0);
});

await test("a 5xx to a script says it may have run; a 4xx does not", async () => {
  for (const [status, mayHaveRun] of [
    [502, true],
    [403, false],
  ] as const) {
    const world = standIn({ toolCallStatus: status });
    // oxlint-disable-next-line no-await-in-loop -- each case its own world, in order
    const result = await allowedRun(world, await prepared(world));
    assert.ok(result._tag === "Failure");
    assert.equal(/may have run/u.test(result.failure.message), mayHaveRun);
  }
});

await test("an answer not in AWS's shape fails without quoting it", async () => {
  const world = standIn({
    tools: {
      aws___run_script: () => ({
        result: { content: "the script's private output" },
      }),
    },
  });
  const result = await allowedRun(world, await prepared(world));
  assert.ok(result._tag === "Failure");
  assert.doesNotMatch(result.failure.message, /private output/u);
  assert.match(result.failure.message, /not in the shape AWS documents/u);
});

await test("a reason connect gives that quotes a credential reaches nobody with it", async () => {
  const world = standIn({
    unavailableAt: "tools/call",
    unavailableReason:
      "upstream said aws_session_token=IQoJb3JpZ2luX2VjEXAMPLETOKENVALUE",
  });
  const result = await allowedRun(world, await prepared(world));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceUnavailable
  );
  assert.doesNotMatch(result.failure.message, /EXAMPLETOKENVALUE/u);
  assert.match(result.failure.message, /\[withheld\]/u);
});

await test("a script names its Region: one that is not an AWS Region is refused before anything is prepared", async () => {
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

await test("the line names the script and every other argument, and says where the output goes", async () => {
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
