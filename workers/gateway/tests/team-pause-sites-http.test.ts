import assert from "node:assert/strict";
import { connect } from "node:net";
import path from "node:path";

import type { PreparedUsage } from "@iii-workers/pools-tools/server";
import type { AccessExchange } from "access/client";
import { Effect } from "effect";
import { test } from "vitest";

import { managedRoutes } from "../src/team/managed-http.ts";
import { ADMIN, harness, post } from "./team-managed-admin-fixture.ts";
import { postgres } from "./team-postgres.ts";
import { accepting, directory, open, recorder } from "./team-socket-fixture.ts";
import { key, post as postTools } from "./tool-post.ts";

const batch = JSON.stringify([
  { week: "2026-01-05", connector: "jira", action: "get_issue", count: 1 },
]);

test("an Access exchange does not start if the serving window closes while its body is arriving", async () => {
  let serving = true;
  let calls = 0;
  const checked = Promise.withResolvers<undefined>();
  const exchange: AccessExchange = async () => {
    calls += 1;
    return await Promise.resolve(new Response("{}", { status: 200 }));
  };
  const routes = managedRoutes({
    exchange,
    serving: () => {
      checked.resolve(undefined);
      return serving;
    },
  });
  const socketPath = path.join(directory(), "pause-access.sock");
  const { options } = recorder();
  await open(socketPath, accepting, { ...options, ...routes });

  const answer = Promise.withResolvers<{ status: number; body: string }>();
  const socket = connect({ path: socketPath });
  const chunks: Buffer[] = [];
  socket.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
  });
  socket.on("error", answer.reject);
  socket.on("close", () => {
    const all = Buffer.concat(chunks).toString();
    const [head = "", body = ""] = all.split("\r\n\r\n", 2);
    answer.resolve({ status: Number(head.split(" ")[1] ?? 0), body });
  });
  socket.write(
    [
      "POST /access/v1/keys/issue HTTP/1.1",
      "Host: pools",
      "Content-Type: application/json",
      `Content-Length: ${Buffer.byteLength("{}")}`,
      `Authorization: Bearer ${"S".repeat(43)}`,
      "",
      "",
    ].join("\r\n")
  );
  await checked.promise;
  serving = false;
  socket.end("{}");

  assert.deepEqual(await answer.promise, {
    status: 503,
    body: '{"error":"managed_unavailable"}',
  });
  assert.equal(calls, 0);
});

test("an administrator session wait rechecks serving before the second check or sign-in", async () => {
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  let serving = true;
  const result = await harness(
    {
      serving: () => serving,
      entered: () => {
        entered.resolve(undefined);
      },
      hold: release.promise,
    },
    async (socketPath, calls) => {
      const pending = post(
        socketPath,
        9,
        ADMIN,
        JSON.stringify({ account: "slot-a" })
      );
      await entered.promise;
      serving = false;
      release.resolve(undefined);
      const answer = await pending;
      assert.equal(answer.status, 503);
      assert.equal(answer.body, '{"error":"managed_unavailable"}');
      assert.equal(calls.verify, 1);
      assert.deepEqual(calls.signIn, []);
    }
  );
  assert.deepEqual(result.calls.signIn, []);
});

test("tool intake rechecks the existing fresh callback after verification before consuming a key", async () => {
  const verified = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const principal = {
    caller: "synthetic-caller",
    credential: "synthetic-credential",
    team: "synthetic-team",
    admin: false,
    expiresAt: Date.now() + 60_000,
    entitlements: [],
    maxConcurrent: 1,
    directoryRevision: 3,
    directoryHistory: "d".repeat(64),
  };
  let fresh = true;
  let consumed = 0;
  const collector: PreparedUsage = {
    prepare: () => Effect.die("should not prepare after suspension"),
    accept: () => Effect.die("should not accept after suspension"),
    completed: () => Effect.die("should not complete after suspension"),
    flush: () => Effect.die("should not flush after suspension"),
    report: () => Effect.die("should not report after suspension"),
  };
  const routes = managedRoutes({
    tools: {
      access: {
        verifyTools: async (bearer) => {
          assert.equal(bearer, key);
          verified.resolve(undefined);
          await release.promise;
          return await Promise.resolve(principal);
        },
        consumeTools: async () => {
          consumed += 1;
          return await Promise.resolve(principal);
        },
      },
      collector,
      fresh: () => fresh,
      run: async (task, signal) =>
        await Effect.runPromise(task.pipe(Effect.provide(postgres)), {
          signal,
        }),
    },
    exchange: async () =>
      await Promise.reject(new Error("unused Access exchange")),
    serving: () => true,
  });
  const socketPath = path.join(directory(), "pause-tools.sock");
  const { options } = recorder();
  await open(socketPath, accepting, { ...options, ...routes });

  const pending = postTools(socketPath, batch);
  await verified.promise;
  fresh = false;
  release.resolve(undefined);
  assert.deepEqual(await pending, {
    status: 503,
    body: '{"error":"managed_unavailable"}',
  });
  assert.equal(consumed, 0);
});
