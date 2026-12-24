// The worker's functions with a stand-in tool that asks for what its arguments say. The program of
// the container is the real one; connect, the service and the gate stand in.
import assert from "node:assert/strict";

import { AnswerTooLarge, SignInRequired } from "connect/service-contract";
import { call } from "iii-effect";
import { beforeEach, test } from "vitest";

import {
  AccountNotFound,
  describeRun,
  read,
  ToolNotRun,
} from "../src/contracts.ts";
import { gate, world } from "./harness.ts";

beforeEach(() => {
  gate.clear();
});

const command = (...args: readonly string[]) =>
  ({ args, tool: "glab" }) as const;

test("fields named like a credential are blanked in what a tool prints", async () => {
  const { run: go } = world({
    answer: () => ({
      body: '{"id":12345678901234567890,"runnersToken":"r-1","hook":{"secret":"s-1"},"api_key":[{"of":"k-1"}],"apiKeyString":"k-2","headers":{"Authorization":"Bearer k-3"},"next_page_token":"p-1","name":"kept"}',
    }),
  });
  const result = await go(call(read, command("GET", "/api/v4/projects/1")));
  assert.ok(result._tag === "Success");
  assert.doesNotMatch(result.success.stdout, /r-1|s-1|k-[123]/u);
  assert.match(result.success.stdout, /p-1.*kept/u);
});

test("an answer without a credential is passed on byte for byte", async () => {
  const body = '{"id": 12345678901234567890, "name": "kept"}';
  const { run: go } = world({ answer: () => ({ body }) });
  const result = await go(call(read, command("GET", "/api/v4/projects/1")));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.stdout.trim(), body);
});

test("an answer too large to pass on is told apart from a request that was not sent", async () => {
  const { run: go, sent } = world({
    fails: () => new AnswerTooLarge({ bytes: 2, most: 1, service: "gitlab" }),
  });
  const result = await go(call(read, command("GET", "/api/v4/user")));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.stopped, [
    { method: "GET", why: "too_large" },
  ]);
  assert.equal(sent.length, 1);
});

test("a person's own sign-in problem is the answer, not the tool's words for it", async () => {
  const wanted = new SignInRequired({
    account: "work",
    reason: "The key ended.",
    service: "gitlab",
    sign_in_url: "http://127.0.0.1:3111/connect/start",
  });
  const { run: go } = world({ fails: () => wanted });
  const result = await go(call(read, command("GET", "/api/v4/user")));
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof SignInRequired);

  const none = await world({ accounts: {} }).run(
    call(read, command("GET", "/api/v4/user"))
  );
  assert.ok(none._tag === "Failure");
  assert.ok(none.failure instanceof AccountNotFound);
});

const reasonOf = async (
  options: Parameters<typeof world>[0],
  input: typeof read.input.Type
) => {
  const result = await world(options).run(call(read, input));
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof ToolNotRun);
  return result.failure.reason;
};

test("a run that takes too long, a machine without the image and a wrong command say so", async () => {
  assert.equal(await reasonOf({ seconds: 1 }, command("hang")), "too_long");
  assert.equal(
    await reasonOf({ ready: () => false }, command("GET", "/api/v4/user")),
    "not_set_up"
  );
  assert.equal(await reasonOf({}, command("--help")), "not_offered");
  assert.equal(
    await reasonOf(
      { accounts: { npm: ["work"] } },
      { args: ["exec", "x"], tool: "npm" }
    ),
    "not_offered"
  );
});

test("the person approving a command reads all of it, hidden characters too", async () => {
  const { run: go } = world();
  const line = await go(
    call(describeRun, {
      arguments: {
        account: "work",
        args: ["mr", "merge", "12", "--message", "a b\u202Ec\u0085d\u3164e"],
        tool: "glab",
      },
    })
  );
  assert.ok(line._tag === "Success");
  assert.match(
    JSON.stringify(line.success),
    /Run glab mr merge 12 --message .*a b.*u\{202e\}c.*u\{85\}d.*u\{3164\}e.* as the GitLab account work/u
  );
});

test("a package's page reaches npm as the registry has it", async () => {
  const body = '{"dependencies":{"js-tokens":"^4.0.0","jwt":"1.0.0"}}';
  const { run: go } = world({
    accounts: { npm: ["work"] },
    answer: () => ({ body }),
  });
  const result = await go(call(read, { args: ["view", "/pk"], tool: "npm" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.stdout.trim(), body);
});
