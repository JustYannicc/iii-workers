// The worker's functions with a stand-in tool that asks for what its arguments say. The program of
// the container is the real one; connect, the service and the gate stand in.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { beforeEach, test } from "vitest";

import { NeedsPersonApproval, read, run } from "../src/contracts.ts";
import { gate, world } from "./harness.ts";

beforeEach(() => {
  gate.clear();
});

const command = (...args: readonly string[]) =>
  ({ args, tool: "glab" }) as const;
const fromSession = { metadata: { __harness_session: "s_1" } };

test("a tool reads as the connected account, with a stand-in for a sign-in", async () => {
  const { events, run: go, sent } = world();
  const result = await go(call(read, command("GET", "/api/v4/user")));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.account, "work");
  assert.equal(result.success.exit_code, 0);
  assert.match(result.success.stdout, /"username":"sample"/u);
  assert.deepEqual(sent.map(wentTo), ["GET /api/v4/user"]);
  assert.equal(sent[0]?.account, "work");
  // The tool's own token goes nowhere, and what was run and printed is on no event.
  assert.doesNotMatch(JSON.stringify(sent), /placeholder|private-token/iu);
  assert.doesNotMatch(JSON.stringify(events), /sample|api\/v4/u);
});

test("a tool gets nothing of the worker's environment and no sign-in", async () => {
  process.env.COMMAND_LINE_TEST_ONLY = "of-the-worker";
  const { run: go } = world();
  const result = await go(call(read, command("env")));
  delete process.env.COMMAND_LINE_TEST_ONLY;
  assert.ok(result._tag === "Success");
  const env = Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Record(Schema.String, Schema.String))
  )(result.success.stdout);
  assert.equal(env.GITLAB_TOKEN, "placeholder-not-a-sign-in");
  assert.match(env.GITLAB_HOST ?? "", /^127\.0\.0\.1:\d+$/u);
  assert.equal(env.COMMAND_LINE_TEST_ONLY, undefined);
});

test("encoded names, queries and the next page arrive as the tool wrote them", async () => {
  const { run: go, sent } = world({
    answer: () => ({
      body: "[]",
      headers: {
        link: '<https://gitlab.example.com/api/v4/projects?page=2>; rel="next"',
      },
    }),
  });
  const result = await go(
    call(
      read,
      command("GET", "/api/v4/projects/group%2Fproject/issues?state=opened")
    )
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(sent.map(wentTo), [
    "GET /api/v4/projects/group%2Fproject/issues?state=opened",
  ]);
  assert.match(
    result.success.stderr,
    /^<http:\/\/127\.0\.0\.1:\d+\/api\/v4\/projects\?page=2>; rel="next"/u
  );
});

test("a run that reads stops every request that would change something", async () => {
  const { run: go, sent } = world();
  await Promise.all(
    ["POST", "PUT", "PATCH", "DELETE"].map(async (method) => {
      const result = await go(
        call(read, command(method, "/api/v4/projects/1/star"))
      );
      assert.ok(result._tag === "Success");
      const { exit_code, stopped } = result.success;
      assert.deepEqual(stopped, [{ method, why: "would_change" }]);
      assert.equal(exit_code, 1);
    })
  );
  assert.deepEqual(sent, []);
});

test("a change goes out only once the person approved exactly that command", async () => {
  const { run: go, sent } = world();
  const asked = command("POST", "/api/v4/projects", '{"name":"x"}');
  const unasked = await go(call(run, asked, fromSession));
  assert.ok(unasked._tag === "Failure");
  assert.ok(unasked.failure instanceof NeedsPersonApproval);
  gate.allow(run, asked, "s_1");
  const other = await go(
    call(run, command("DELETE", "/api/v4/projects/1"), fromSession)
  );
  assert.ok(other._tag === "Failure");
  assert.deepEqual(sent, []);

  gate.allow(run, asked, "s_1");
  const allowed = await go(call(run, asked, fromSession));
  assert.ok(allowed._tag === "Success");
  assert.deepEqual(sent.map(wentTo), ["POST /api/v4/projects"]);
  assert.deepEqual(
    sent.map(({ body_base64 = "" }) =>
      Buffer.from(body_base64, "base64").toString()
    ),
    ['{"name":"x"}']
  );
  const again = await go(call(run, asked, fromSession));
  assert.ok(again._tag === "Failure");
  assert.equal(sent.length, 1);
});

/** Why each path was stopped, all asked side by side. */
const stoppedAt = async (
  go: ReturnType<typeof world>["run"],
  paths: readonly string[]
) =>
  Object.fromEntries(
    await Promise.all(
      paths.map(async (path) => {
        const result = await go(call(read, command("GET", path)));
        assert.ok(result._tag === "Success");
        const why = result.success.stopped.map((one) => one.why).join(",");
        return [path, why] as const;
      })
    )
  );
const allAre = (paths: readonly string[], why: string) =>
  Object.fromEntries(paths.map((path) => [path, why]));

test("addresses that hand out credentials are closed, however they are spelled", async () => {
  const { run: go, sent } = world();
  const closed = [
    "/api/v4/projects/1/variables",
    "/api/v4/projects/1/variables.json",
    "/api/v4/projects/1/VARIABLES/KEY",
    "/api/v4/projects/1%2Fvariables",
    "/api/v4/projects/1%2Fvariables/repository/files",
    "/api/v4/projects/1/terraform/state/main",
    "/api/v4/personal_access_tokens",
  ];
  assert.deepEqual(
    await stoppedAt(go, closed),
    allAre(closed, "holds_credentials")
  );
  assert.deepEqual(sent, []);
});

test("an address the service's API is not at, or that reads two ways, is not passed on", async () => {
  const { run: go, sent } = world();
  const odd = [
    "/api/graphql",
    "/oauth/token",
    "/api/v4/projects/1/%2576ariables",
    "/api/v4/projects/1/x%2F..%2Fvariables",
    "/api/v4/projects?a=1&a=2",
  ];
  assert.deepEqual(await stoppedAt(go, odd), allAre(odd, "not_passed"));
  assert.deepEqual(sent, []);
});

test("a project or a file may be called like something closed", async () => {
  const { run: go, sent } = world();
  const named = [
    "/api/v4/projects/settings/issues",
    "/api/v4/projects/settings%2Fapp/issues",
    "/api/v4/projects/1/repository/files/settings.json",
  ];
  assert.deepEqual(await stoppedAt(go, named), allAre(named, ""));
  assert.equal(sent.length, named.length);
});
