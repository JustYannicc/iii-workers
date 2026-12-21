import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";

import { AccessVerificationError } from "access/client";
import { Effect, Layer } from "effect";
import { testLayer } from "iii-effect";
import * as Sql from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { test } from "vitest";

import { managedRoutes } from "../src/team/managed-http.ts";
import type { ToolSources } from "../src/team/managed-tools.ts";
import { accepting, directory, open, recorder } from "./team-socket-fixture.ts";
import { key, post } from "./tool-post.ts";

const marker = "private-marker";

const batch = JSON.stringify([
  { week: "2026-01-05", connector: "jira", action: "get_issue", count: 1 },
]);
const principal = {
  caller: marker,
  credential: "fixture",
  team: "",
  admin: false,
  expiresAt: Date.now() + 60_000,
  entitlements: [],
  maxConcurrent: 1,
  directoryRevision: 3,
  directoryHistory: "d".repeat(64),
};
const fixture = async (
  options: {
    verify?: Error;
    consume?: Error;
    count?: "fail" | "invalid" | "stall";
    stallVerify?: boolean;
    serving?: boolean;
    fresh?: boolean;
    absent?: boolean;
    prepare?: boolean;
  } = {}
) => {
  const steps: string[] = [];
  const events: unknown[] = [];
  const sql = Layer.merge(Sql.layer(), databaseInMemory().layer).pipe(
    Layer.provideMerge(testLayer())
  );
  let used = false;
  const tools: ToolSources = {
    access: {
      verifyTools: async (bearer, signal) => {
        assert.equal(bearer, key);
        steps.push("verify");
        if (options.stallVerify === true) {
          assert.ok(signal);
          await once(signal, "abort");
          steps.push("aborted");
        }
        if (options.verify) {
          throw options.verify;
        }
        return await Promise.resolve({
          ...principal,
          caller: "preflight-only",
        });
      },
      consumeTools: async (bearer) => {
        assert.equal(bearer, key);
        steps.push("consume");
        if (options.consume) {
          throw options.consume;
        }
        if (used) {
          throw new AccessVerificationError("denied");
        }
        used = true;
        return await Promise.resolve(principal);
      },
    },
    collector:
      options.absent === true
        ? null
        : {
            prepare: () =>
              Effect.gen(function* prepare() {
                steps.push("prepare");
                if (options.prepare === false) {
                  return yield* Effect.fail(marker);
                }
                return () => {
                  steps.push("hold");
                  return {
                    accept: (caller, body, revision, history) =>
                      Effect.gen(function* accept() {
                        steps.push("accept");
                        assert.equal(caller, marker);
                        assert.equal(revision, principal.directoryRevision);
                        assert.equal(history, principal.directoryHistory);
                        assert.deepEqual(body, JSON.parse(batch));
                        if (options.count === "stall") {
                          return yield* Effect.never;
                        }
                        if (options.count === "fail") {
                          return yield* Effect.fail(marker);
                        }
                        return options.count !== "invalid";
                      }),
                    release() {
                      steps.push("release");
                    },
                    invalidate() {
                      steps.push("discard");
                    },
                  };
                };
              }),
          },
    fresh: () => options.fresh !== false,
    run: async (task, signal) =>
      await Effect.runPromise(task.pipe(Effect.provide(sql)), { signal }),
  };
  const routes = managedRoutes({
    tools,
    serving: () => options.serving !== false,
    exchange: async () => await Promise.reject(new Error(marker)),
    observe: (event) => {
      events.push(event);
    },
  });
  const socket = path.join(directory(), "tools.sock");
  const { exit } = await open(socket, accepting, {
    ...recorder().options,
    ...routes,
  });
  assert.equal(exit._tag, "Success");
  return { socket, steps, events };
};

test("the tools socket counts only the consumed principal, once, without an upload event", async () => {
  const { socket, steps, events } = await fixture();
  const padded = batch.padEnd(16_384);
  assert.deepEqual(await post(socket, padded), { status: 204, body: "" });
  assert.deepEqual(steps, [
    "verify",
    "prepare",
    "hold",
    "consume",
    "accept",
    "release",
  ]);
  assert.deepEqual(await post(socket, batch), {
    status: 401,
    body: '{"error":"access_denied"}',
  });
  assert.deepEqual(steps.slice(6), [
    "verify",
    "prepare",
    "hold",
    "consume",
    "release",
  ]);
  assert.deepEqual(events, []);
});

test("managed framing and the array envelope are checked before Access", async () => {
  const { socket, steps, events } = await fixture();
  const bodies = ["{}", marker, "\uFEFF[]", Buffer.from([91, 255, 93])];
  const headers: Record<string, string>[] = [
    { "x-api-key": key },
    { authorization: "Bearer wrong" },
    { "sec-fetch-site": "same-origin" },
    { "content-type": "application/json; charset=utf-8" },
  ];
  const answers = await Promise.all([
    ...bodies.map(async (body) => await post(socket, body)),
    ...headers.map(async (header) => await post(socket, batch, header)),
  ]);
  for (const answer of answers) {
    assert.deepEqual(answer, {
      status: 400,
      body: '{"error":"invalid_request"}',
    });
  }
  const oversized = await post(socket, batch, { "content-length": "16385" });
  assert.equal(oversized.status, 413);
  assert.deepEqual(steps, []);
  assert.deepEqual(events, []);
});

test.each([
  { serving: false },
  { fresh: false },
  { absent: true },
  { prepare: false },
  { verify: new Error(marker) },
])(
  "a drain, lost lease or failed preparation consumes no key (%#)",
  async (options) => {
    const { socket, steps, events } = await fixture(options);
    assert.deepEqual(await post(socket, batch), {
      status: 503,
      body: '{"error":"managed_unavailable"}',
    });
    assert.equal(steps.includes("consume"), false);
    assert.deepEqual(events, []);
  }
);

test.each([
  [{ verify: new AccessVerificationError("denied") }, 401, "access_denied"],
  [{ consume: new AccessVerificationError("forbidden") }, 403, "access_denied"],
  [
    { consume: new AccessVerificationError("rate_limited") },
    429,
    "rate_limited",
  ],
  [{ consume: new Error(marker) }, 502, "outcome_unknown"],
  [{ count: "fail" }, 502, "outcome_unknown"],
  [{ count: "invalid" }, 400, "invalid_request"],
] as const)(
  "fixed refusals and unknown outcomes never echo a marker or retry (%#)",
  async (options, status, code) => {
    const { socket, steps, events } = await fixture(options);
    assert.deepEqual(await post(socket, batch), {
      status,
      body: JSON.stringify({ error: code }),
    });
    assert.equal(
      steps.filter((step) => step === "consume").length,
      "verify" in options ? 0 : 1
    );
    if (status === 502 || status === 400) {
      assert.deepEqual(steps.slice(-2), ["discard", "release"]);
    }
    assert.deepEqual(events, []);
  }
);

test("the socket deadline stops verification and discards a stalled count", async () => {
  const before = await fixture({ stallVerify: true });
  const after = await fixture({ count: "stall" });
  assert.deepEqual(
    await Promise.all([post(before.socket, batch), post(after.socket, batch)]),
    [
      { status: 503, body: '{"error":"managed_unavailable"}' },
      { status: 502, body: '{"error":"outcome_unknown"}' },
    ]
  );
  assert.deepEqual(before.steps, ["verify", "aborted"]);
  assert.deepEqual(after.steps, [
    "verify",
    "prepare",
    "hold",
    "consume",
    "accept",
    "discard",
    "release",
  ]);
  assert.deepEqual([...before.events, ...after.events], []);
});
