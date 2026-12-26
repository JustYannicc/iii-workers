// The worker's functions with a stand-in tool that asks for what its arguments say. The program of
// the container is the real one; connect, the service and the gate stand in.
import assert from "node:assert/strict";

import {
  AnswerTooLarge,
  ServiceUnavailable,
  SignInRequired,
} from "connect/service-contract";
import { call } from "iii-effect";
import { unshownFields } from "person-approval/testing";
import { beforeEach, test, vi } from "vitest";

import {
  AccountNotFound,
  describeRun,
  read,
  run,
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
  assert.equal(result.success.altered, true);
});

test("an answer without a credential is passed on byte for byte", async () => {
  const body = '{"id": 12345678901234567890, "name": "kept"}';
  const { run: go } = world({ answer: () => ({ body }) });
  const result = await go(call(read, command("GET", "/api/v4/projects/1")));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.stdout.trim(), body);
  assert.equal(result.success.altered, false);
});

test("a credential is blanked where its field comes twice, the last one empty", async () => {
  const { run: go } = world({
    answer: () => ({ body: '{"token":"t-1","token":null}' }),
  });
  const result = await go(call(read, command("GET", "/api/v4/projects/1")));
  assert.ok(result._tag === "Success");
  assert.doesNotMatch(result.success.stdout, /t-1/u);
});

test("JSON that connect only wrote anew is no altered one", async () => {
  const { run: go } = world({
    answer: () => ({ blanked: true, body: '{"token":null,"name":"kept"}' }),
  });
  const result = await go(call(read, command("GET", "/api/v4/projects/1")));
  assert.ok(result._tag === "Success");
  assert.match(result.success.stdout, /kept/u);
  assert.equal(result.success.altered, false);
});

test("a line separator in what goes to the tool or comes back ends no line", async () => {
  const body = '{"name":"a\u2028b\u2029c"}';
  const { run: go } = world({ answer: () => ({ body }) });
  const printed = await go(
    call(read, command("api", "user", "x\u2028y\u2029z"))
  );
  assert.ok(printed._tag === "Success");
  assert.equal(printed.success.stdout.trim(), body);
});

test("JSON that connect changed is passed on, and the result says so", async () => {
  const { run: go } = world({
    answer: () => ({ blanked: true, body: '{"value":"[withheld]"}' }),
  });
  const result = await go(call(read, command("GET", "/api/v4/projects/1")));
  assert.ok(result._tag === "Success");
  assert.match(result.success.stdout, /withheld/u);
  assert.equal(result.success.altered, true);
  assert.deepEqual(result.success.stopped, []);
});

test.each([
  ["a log", "/api/v4/projects/1/jobs/2/trace", "text/plain", "changed"],
  [
    "a file, JSON too",
    "/api/v4/projects/1/repository/files/a%2Ejson/raw",
    "application/json",
    '{"changed":true}',
  ],
  [
    "JSON it could not read",
    "/api/v4/projects/1",
    "application/json",
    '{"bytes":12,"note":"an answer that could not be read"}',
  ],
])("%s that connect changed is held back", async (_case, path, type, body) => {
  const { run: go } = world({
    answer: () => ({ blanked: true, body, type }),
  });
  const result = await go(call(read, command("GET", path)));
  assert.ok(result._tag === "Success");
  assert.doesNotMatch(result.success.stdout, /changed|"note"/u);
  assert.notEqual(result.success.exit_code, 0);
  assert.deepEqual(result.success.stopped, [{ method: "GET", why: "altered" }]);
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

/** Whether a process is still there. */
const runs = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

test("a tool ends with its run", async () => {
  // The tool says which process it is, and the run ends at its question.
  const { run: go, sent } = world({
    fails: () => new ServiceUnavailable({ reason: "away", service: "gitlab" }),
  });
  const result = await go(call(read, command("hang")));
  assert.ok(result._tag === "Failure");
  const pid = Number(sent[0]?.path.split("/").at(-1));
  assert.ok(pid > 1);
  // The system may take a moment to clear an ended process away.
  await vi.waitFor(() => {
    assert.equal(runs(pid), false);
  });
});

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

const lineOf = async (input: typeof run.input.Type) => {
  const line = await world().run(call(describeRun, { arguments: input }));
  assert.ok(line._tag === "Success", JSON.stringify(line));
  return line.success.summary;
};

test("the person approving a command reads the account, then all of it, hidden characters too", async () => {
  assert.equal(
    await lineOf({
      account: "work",
      args: ["mr", "merge", "12", "--message", "a b\u202Ec\u0085d\u3164e"],
      tool: "glab",
    }),
    String.raw`As GitLab account "work", run this command, which can make several changes: glab mr merge 12 --message "a b\u202ec\u0085d\u3164e"`
  );
});

test("every argument, the tool and the account change the line, and none is left out of a long one", async () => {
  assert.deepEqual(
    await unshownFields({
      contract: run,
      crowd: { args: ["mr", "create", "--description", "word ".repeat(200)] },
      held: {},
      lineOf,
      plain: { account: "work", args: ["mr", "merge", "12"], tool: "glab" },
      samples: [
        { account: "home" },
        { args: ["mr", "merge", "13"] },
        { args: ["mr", "merge", "12", ""] },
        { args: ["mr", "merge 12"] },
        { tool: "vercel" },
      ],
    }),
    []
  );
});

test("a long command is cut where it is long, with its length, and is never refused for it", async () => {
  const description = "Say what changed. ".repeat(60);
  const line = await lineOf({
    account: "work",
    args: ["mr", "create", "--title", "Fix it", "--description", description],
    tool: "glab",
  });
  assert.ok(line.length <= 256, line);
  assert.match(
    line,
    /^As GitLab account "work", run this command, which can make several changes \(open the whole call to read all of it\): glab mr create --title "Fix it" --description "Say what .*…" \(1,080 characters\)$/u
  );
  // Each of several options stands in it, with the start of the long ones.
  assert.match(
    await lineOf({
      account: "work",
      args: [
        "issue",
        "create",
        "--title",
        "a b ".repeat(60),
        "--description",
        "c d ".repeat(900),
        "--assignee",
        "ada",
        "--label",
        "bug",
      ],
      tool: "glab",
    }),
    /glab issue create --title "[^"]+…" \(240\) --description "[^"]+…" \(3,600\) --assignee ada --label bug$/u
  );
  const many = await lineOf({
    account: "work",
    args: ["api", ...Array.from({ length: 40 }, (_, at) => `--field=k${at}=v`)],
    tool: "glab",
  });
  assert.ok(many.length <= 256, many);
  assert.match(
    many,
    /glab 41 arguments, "api --field=k0=v --field=k1=v .*…" \(\d+(?: characters)?\)$/u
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
