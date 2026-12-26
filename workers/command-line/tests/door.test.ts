// The worker's functions with a stand-in tool that asks for what its arguments say. The program of
// the container is the real one; connect, the service and the gate stand in.
import assert from "node:assert/strict";

import {
  AnswerTooLarge,
  ServiceUnavailable,
  SignInRequired,
} from "connect/service-contract";
import { wentTo } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { afterEach, beforeEach, test } from "vitest";

import {
  NeedsPersonApproval,
  read,
  run,
  ToolNotRun,
} from "../src/contracts.ts";
import { gate, world } from "./harness.ts";

// A command takes only a gate's signed word that the person was shown the whole call.
let letGo = () => {};
beforeEach(() => {
  gate.clear();
  letGo = gate.holdKey();
});
afterEach(() => {
  letGo();
});

const command = (...args: readonly string[]) =>
  ({ args, tool: "glab" }) as const;
const changing = (...args: readonly string[]) =>
  ({ ...command(...args), account: "work" }) as const;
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
  assert.equal(env.GITLAB_TOKEN, "placeholderNotASignIn");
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
    [
      ["POST", "/api/v4/projects/1/star"],
      ["PUT", "/api/v4/projects/1/issues/2"],
      ["DELETE", "/api/v4/projects/1/labels/x"],
    ].map(async ([method = "", path = ""]) => {
      const result = await go(call(read, command(method, path)));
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
  const asked = changing("POST", "/api/v4/projects/1/labels", '{"name":"x"}');
  const unasked = await go(call(run, asked, fromSession));
  assert.ok(unasked._tag === "Failure");
  assert.ok(unasked.failure instanceof NeedsPersonApproval);
  gate.allow(run, asked, "s_1");
  const other = await go(
    call(run, changing("DELETE", "/api/v4/projects/1/labels/x"), fromSession)
  );
  assert.ok(other._tag === "Failure");
  assert.deepEqual(sent, []);

  // A yes where only a part of the call is shown is none, for a short command too.
  const inPart = await go(call(run, asked, fromSession));
  assert.ok(
    inPart._tag === "Failure" &&
      inPart.failure instanceof NeedsPersonApproval &&
      inPart.failure.reason === "not_shown_in_full"
  );
  assert.deepEqual(sent, []);
  gate.allowShownWhole(run, asked, "s_1");
  const allowed = await go(call(run, asked, fromSession));
  assert.ok(allowed._tag === "Success");
  assert.deepEqual(sent.map(wentTo), ["POST /api/v4/projects/1/labels"]);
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

test("a change whose answer never came is told as one that may have been made", async () => {
  const { run: go } = world({
    fails: () => new ServiceUnavailable({ reason: "away", service: "gitlab" }),
  });
  const asked = changing("POST", "/api/v4/projects/1/star");
  gate.allowShownWhole(run, asked, "s_1");
  const change = await go(call(run, asked, fromSession));
  assert.ok(change._tag === "Failure");
  assert.ok(change.failure instanceof ToolNotRun);
  assert.match(change.failure.message, /may have taken effect/u);

  const reading = await go(call(read, command("GET", "/api/v4/user")));
  assert.ok(reading._tag === "Failure");
  assert.ok(reading.failure instanceof ServiceUnavailable);
});

test.each([
  ["whose answer was too large", { too: "large" }],
  ["still on its way", { too: "slow" }],
])(
  "a change %s is not hidden by a sign-in that ended",
  async (_case, { too }) => {
    const { run: go } = world({
      fails: ({ method }) => {
        if (method === "GET") {
          return new SignInRequired({
            account: "work",
            reason: "The key ended.",
            service: "gitlab",
            sign_in_url: "http://127.0.0.1:3111/connect/start",
          });
        }
        return too === "large"
          ? new AnswerTooLarge({ bytes: 2, most: 1, service: "gitlab" })
          : "never";
      },
    });
    const both = ["POST /api/v4/projects/1/star", "GET /api/v4/user"];
    const asked = changing(too === "large" ? "each" : "together", ...both);
    gate.allowShownWhole(run, asked, "s_1");
    const result = await go(call(run, asked, fromSession));
    assert.ok(result._tag === "Failure");
    assert.ok(result.failure instanceof ToolNotRun);
  }
);

test("a command that asks for more at once than the worker holds is ended", async () => {
  const { run: go, sent } = world({ fails: () => "never" });
  const asked = changing("large", "6");
  gate.allowShownWhole(run, asked, "s_1");
  const result = await go(call(run, asked, fromSession));
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof ToolNotRun);
  assert.equal(result.failure.reason, "broke_off");
  assert.ok(sent.length < 6);
});

test("a tool that is told no without end is ended", async () => {
  const { run: go, sent } = world();
  const result = await go(call(read, command("stubborn")));
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof ToolNotRun);
  assert.equal(result.failure.reason, "broke_off");
  assert.deepEqual(sent, []);
});

test("a change still on its way when the tool ends is told as one that may have been made", async () => {
  let changes = 0;
  const { run: go } = world({
    answer: () => ({ body: String(changes) }),
    fails: ({ method }) => {
      if (method === "GET") {
        return;
      }
      changes += 1;
      return "never";
    },
  });
  const asked = changing("leave");
  gate.allowShownWhole(run, asked, "s_1");
  const result = await go(call(run, asked, fromSession));
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof ToolNotRun);
  assert.equal(result.failure.reason, "broke_off");
});

test("a person cannot be stood in for, in the body either", async () => {
  const { run: go, sent } = world();
  const asked = changing(
    "POST",
    "/api/v4/projects/1/labels",
    '{"sudo":"root"}'
  );
  gate.allowShownWhole(run, asked, "s_1");
  const result = await go(call(run, asked, fromSession));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.stopped, [
    { method: "POST", why: "not_passed" },
  ]);
  assert.deepEqual(sent, []);
});

/** A service that answers one path with a redirect to another, and says where every request went. */
const redirecting = (from: string, to: string, status = 302) =>
  world({
    answer: ({ path }) =>
      path === from
        ? { body: "", redirect: to, status }
        : { body: '{"arrived":true}' },
  });

test("a redirect is asked for by the tool itself, at an address on the list", async () => {
  const { run: go, sent } = redirecting(
    "/api/v4/projects/1",
    "/api/v4/projects/2?simple=true"
  );
  const result = await go(call(read, command("GET", "/api/v4/projects/1")));
  assert.ok(result._tag === "Success");
  assert.match(result.success.stdout, /arrived/u);
  assert.deepEqual(result.success.stopped, []);
  assert.deepEqual(sent.map(wentTo), [
    "GET /api/v4/projects/1",
    "GET /api/v4/projects/2?simple=true",
  ]);
  assert.ok(sent.every(({ redirects }) => redirects === "none"));
});

test.each([
  ["an address not on the list", "/api/v4/projects/2/variables", "not_open"],
  ["another host", "//elsewhere.example/api/v4/user", "not_passed"],
])("a redirect to %s ends there", async (_case, to, why) => {
  const { run: go, sent } = redirecting("/api/v4/projects/1", to);
  const result = await go(call(read, command("GET", "/api/v4/projects/1")));
  assert.ok(result._tag === "Success");
  assert.doesNotMatch(result.success.stdout, /arrived/u);
  assert.deepEqual(sent.map(wentTo), ["GET /api/v4/projects/1"]);
  assert.deepEqual(result.success.stopped, [{ method: "GET", why }]);
});

test("redirects that go round end", async () => {
  const round = redirecting("/api/v4/user", "/api/v4/user");
  const result = await round.run(call(read, command("GET", "/api/v4/user")));
  assert.ok(result._tag === "Success");
  assert.notEqual(result.success.exit_code, 0);
  assert.ok(round.sent.length < 30);
});

test.each([
  ["another host", undefined, 307],
  ["another project", "/api/v4/projects/2/star", 307],
  ["another project for good", "/api/v4/projects/2/star", 308],
])(
  "a change the service wants made at %s is not made",
  async (_case, to, status) => {
    const { run: go, sent } = world({
      answer: () =>
        to === undefined
          ? { body: "", status }
          : { body: "", redirect: to, status },
    });
    const asked = changing("POST", "/api/v4/projects/1/star");
    gate.allowShownWhole(run, asked, "s_1");
    const result = await go(call(run, asked, fromSession));
    assert.ok(result._tag === "Success");
    assert.notEqual(result.success.exit_code, 0);
    assert.deepEqual(result.success.stopped, [
      { method: "POST", why: "led_away" },
    ]);
    assert.deepEqual(sent.map(wentTo), ["POST /api/v4/projects/1/star"]);
  }
);

test.each([301, 302, 303])(
  "a change answered with a %i is sent once, and told as perhaps made",
  async (status) => {
    const { run: go, sent } = redirecting(
      "/api/v4/projects/1/star",
      "/api/v4/projects/2/star",
      status
    );
    // The stand-in tool follows a redirect, as some vendors' tools do for a change.
    const asked = changing("POST", "/api/v4/projects/1/star");
    gate.allowShownWhole(run, asked, "s_1");
    const result = await go(call(run, asked, fromSession));
    assert.ok(result._tag === "Success");
    assert.notEqual(result.success.exit_code, 0);
    assert.deepEqual(result.success.stopped, [
      { method: "POST", why: "redirected" },
    ]);
    assert.deepEqual(sent.map(wentTo), ["POST /api/v4/projects/1/star"]);
  }
);

test("a read is asked for again where the service says", async () => {
  const { run: go, sent } = redirecting(
    "/api/v4/projects/1",
    "/api/v4/projects/2",
    307
  );
  const result = await go(call(read, command("GET", "/api/v4/projects/1")));
  assert.ok(result._tag === "Success");
  assert.match(result.success.stdout, /arrived/u);
  assert.equal(sent.length, 2);
});

test.each([301, 302, 303, 307, 308])(
  "a read answered with a %i that leaves the service ends there",
  async (status) => {
    const { run: go, sent } = world({
      answer: () => ({ body: '{"arrived":true}', status }),
    });
    const result = await go(call(read, command("GET", "/api/v4/projects/1")));
    assert.ok(result._tag === "Success");
    assert.notEqual(result.success.exit_code, 0);
    assert.doesNotMatch(result.success.stdout, /arrived/u);
    assert.deepEqual(result.success.stopped, [
      { method: "GET", why: "led_away" },
    ]);
    assert.deepEqual(sent.map(wentTo), ["GET /api/v4/projects/1"]);
  }
);

test("only a file may be fetched at another host", async () => {
  const { run: go, sent } = world();
  const file = "/api/v4/projects/group%2Fproject/repository/files/a%2Fb.c/raw";
  for (const path of [
    file,
    "/api/v4/projects/1/repository/files/a%2Eb",
    "/api/v4/projects/1/jobs/2/trace",
    "/api/v4/projects/1/merge_requests/2/raw_diffs",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one stand-in, in order.
    const result = await go(call(read, command("GET", path)));
    assert.ok(result._tag === "Success");
    assert.deepEqual(result.success.stopped, []);
  }
  assert.deepEqual(
    sent.map(({ redirects }) => redirects),
    ["away", "none", "none", "none"]
  );
  assert.equal(sent.map(wentTo)[0], `GET ${file}`);
});

test("a connect that does not say where an answer is from is refused", async () => {
  const { run: go } = world({
    answer: () => ({ body: '{"arrived":true}', redirect: "older" }),
  });
  const result = await go(call(read, command("GET", "/api/v4/user")));
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof ServiceUnavailable);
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

test("an address that is not on the list is not sent, however it is spelled", async () => {
  const { run: go, sent } = world();
  const closed = [
    "/api/v4/projects/1/variables",
    "/api/v4/projects/1/variables.json",
    "/api/v4/projects/1/VARIABLES/KEY",
    "/api/v4/projects/1/terraform/state/main",
    "/api/v4/projects/1/releases/v1/downloads/x",
    "/api/v4/user/support_pin",
  ];
  assert.deepEqual(await stoppedAt(go, closed), allAre(closed, "not_open"));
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
    "/api/v4/projects?sudo=1",
    "/api/v4/projects?[sudo]=1",
    "/api/v4/projects?format=lines",
    "/api/v4/projects/%zz",
    "/api/v4/pr%6Fjects/%31%2Fvariables",
    "/api/v4/projects/1%2Fvariables",
  ];
  assert.deepEqual(await stoppedAt(go, odd), allAre(odd, "not_passed"));
  assert.deepEqual(sent, []);
});

test("a project or a file may be called like something closed", async () => {
  const { run: go, sent } = world();
  const named = [
    "/api/v4/projects/variables/issues",
    "/api/v4/projects/group%2Fvariables/issues",
    "/api/v4/projects/1/repository/files/variables.json",
  ];
  assert.deepEqual(await stoppedAt(go, named), allAre(named, ""));
  assert.equal(sent.length, named.length);
});
