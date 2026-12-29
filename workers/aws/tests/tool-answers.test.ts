// What AWS's MCP server answers a tool call, as every tool call of the worker reads it (here
// aws___get_tasks): secrets and a presigned link's signature withheld, failures saying whether the
// call may have run, and nothing of an answer out of AWS's shape quoted.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { getTasks, McpError, ServiceUnavailable } from "../src/contracts.ts";
import { standIn } from "./stand-in.ts";

type StandIn = ReturnType<typeof standIn>;

/** aws___get_tasks as Sandbox's ReadOnly role. */
const tasks = async (world: StandIn) =>
  await world.run(
    call(getTasks, {
      arguments: { task: "list buckets" },
      aws_account: "Sandbox",
      role: "ReadOnly",
    })
  );

test("a tool's answer withholds secrets and a presigned link's signature", async () => {
  const world = standIn({
    tools: {
      aws___get_tasks: () => ({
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
  const ran = await tasks(world);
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

test("a tool call the engine or connect gave up on says it may have run; one refused before it went out says not", async () => {
  const cases = [
    { fails: { toolCallFails: "FORBIDDEN" }, mayHaveRun: false },
    { fails: { toolCallFails: "TIMEOUT" }, mayHaveRun: true },
    { fails: { toolCallFails: "invocation_failed" }, mayHaveRun: true },
    { fails: { unavailableAt: "tools/call" }, mayHaveRun: true },
    {
      fails: {
        unavailableAt: "tools/call",
        unavailableSaid: "owner-only.caller-unknown",
      },
      mayHaveRun: false,
    },
    {
      fails: { isUnsent: true, unavailableAt: "tools/call" },
      mayHaveRun: false,
    },
    { fails: { unavailableAt: "initialize" }, mayHaveRun: false },
  ];
  for (const { fails, mayHaveRun } of cases) {
    const world = standIn(fails);
    // oxlint-disable-next-line no-await-in-loop -- each case is its own world, one after another
    const result = await tasks(world);
    assert.ok(
      result._tag === "Failure" && result.failure instanceof ServiceUnavailable
    );
    assert.equal(
      /may have run/u.test(result.failure.message),
      mayHaveRun,
      JSON.stringify(fails)
    );
    // Not that it was not reached, right before that it may have been.
    assert.doesNotMatch(result.failure.message, /could not be reached/u);
  }
});

test("connect is told that the protocol's own requests change nothing, and not so of a tool call", async () => {
  const world = standIn();
  await tasks(world);
  const posts = world.sent.filter(({ method }) => method === "POST");
  const isCall = ({ body }: (typeof posts)[number]) =>
    JSON.stringify(body).includes('"method":"tools/call"');
  assert.ok(posts.some(isCall) && posts.some((each) => !isCall(each)));
  for (const each of posts) {
    assert.equal(each.reads, isCall(each) ? undefined : true);
  }
});

test("a protocol error from AWS's MCP server is McpError, with secrets withheld", async () => {
  const world = standIn({
    tools: {
      aws___get_tasks: () => ({
        error: {
          code: -32_000,
          message: "failed: aws_session_token=abcdefghijklmnopqrstuvwxyz",
        },
      }),
    },
  });
  const result = await tasks(world);
  assert.ok(result._tag === "Failure" && result.failure instanceof McpError);
  assert.match(result.failure.message, /aws_session_token=\[withheld\]/u);
});

test("a 5xx or a redirect to a tool call says it may have run; a 4xx does not", async () => {
  for (const [status, mayHaveRun] of [
    [502, true],
    [302, true],
    [403, false],
  ] as const) {
    const world = standIn({ toolCallStatus: status });
    // oxlint-disable-next-line no-await-in-loop -- each case its own world, in order
    const result = await tasks(world);
    assert.ok(result._tag === "Failure");
    assert.equal(/may have run/u.test(result.failure.message), mayHaveRun);
  }
});

test("an answer not in AWS's shape fails without quoting it", async () => {
  const world = standIn({
    tools: {
      aws___get_tasks: () => ({
        result: { content: "the script's private output" },
      }),
    },
  });
  const result = await tasks(world);
  assert.ok(result._tag === "Failure");
  assert.doesNotMatch(result.failure.message, /private output/u);
  assert.match(result.failure.message, /not in the shape AWS documents/u);
});

test("a reason connect gives that quotes a credential reaches nobody with it", async () => {
  const world = standIn({
    unavailableAt: "tools/call",
    unavailableReason:
      "upstream said aws_session_token=IQoJb3JpZ2luX2VjEXAMPLETOKENVALUE",
  });
  const result = await tasks(world);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceUnavailable
  );
  assert.doesNotMatch(result.failure.message, /EXAMPLETOKENVALUE/u);
  assert.match(result.failure.message, /\[withheld\]/u);
});
