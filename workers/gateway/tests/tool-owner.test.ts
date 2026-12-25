import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";

import { Effect, Layer, Logger } from "effect";
import { acquire, check, release } from "iii-effect-adapters/generation";
import { test } from "vitest";

import { socketDoor } from "../src/team/managed.ts";
import { accessKey, owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import { accepting } from "./team-socket-fixture.ts";
import { proxySocket } from "./team-takeover.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";
import { post } from "./tool-post.ts";

const start = Effect.gen(function* start() {
  const dir = yield* directory;
  const config = { ...configFor(dir), tools: true };
  yield* proxySocket(config);
  const vault = yield* vaultFixture;
  const active = yield* owner(config, vault, 1);
  const socket = path.join(dir, "tools");
  const failed = yield* socketDoor(socket, accepting).open(active.door);
  yield* Effect.forkScoped(failed);
  const upload = async () => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
    const body = JSON.stringify([
      {
        week: date.toISOString().slice(0, 10),
        connector: "jira",
        action: "get_issue",
        count: 1,
      },
    ]);
    return await post(socket, body, {
      authorization: `Bearer ${active.toolKey}`,
    });
  };
  return { ...active, upload, vault };
});

test("a tool upload or refusal adds no iii calls, events or log lines and leaves model admission unchanged", async () => {
  const logs: string[] = [];
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const { door, upload, vault } = yield* start;
      const models = async () => {
        const { signal } = new AbortController();
        const authorized = await door.authorize(accessKey(), signal);
        return JSON.stringify(await authorized.discover(signal));
      };
      const capture = () => JSON.stringify([vault.calls, vault.events, logs]);
      yield* Effect.promise(async () => {
        const before = await models();
        assert.ok(vault.calls.includes("tailscale::egress::verify"));
        const idle = capture();
        assert.deepEqual(await upload(), { status: 204, body: "" });
        assert.equal(capture(), idle);
        assert.deepEqual(await upload(), {
          status: 401,
          body: '{"error":"access_denied"}',
        });
        assert.equal(capture(), idle);
        const offset = vault.calls.length;
        assert.equal(await models(), before);
        const asked = new Set(vault.calls.slice(offset));
        assert.ok(asked.has("tailscale::egress::status"));
        assert.ok(!asked.has("tailscale::egress::verify"));
      });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(
          postgres,
          Logger.layer([
            Logger.make(({ message }) => {
              logs.push(JSON.stringify(message));
            }),
          ])
        )
      )
    )
  );
});

test("a replaced generation refuses intake even before its next heartbeat", async () => {
  await Effect.runPromise(
    Effect.gen(function* replace() {
      const { token, upload } = yield* start;
      yield* release(token);
      yield* acquire(token.pool, randomUUID(), 60_000);
      const reply = yield* Effect.promise(upload);
      assert.equal(reply.status, 503);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("a planned drain closes uploads and waits for the consumed claim before releasing the lease", async () => {
  await Effect.runPromise(
    Effect.gen(function* drain() {
      const active = yield* start;
      const held = active.holdClaim();
      const pending = active.upload();
      const resume = yield* Effect.promise(async () => await held);
      active.service.interruptUnsafe();
      yield* Effect.yieldNow.pipe(
        Effect.repeat({ while: () => !active.status.draining }),
        Effect.timeout(2000)
      );
      const refused = yield* Effect.promise(active.upload);
      assert.equal(refused.status, 503);
      yield* check(active.token);
      assert.equal(active.service.pollUnsafe(), undefined);
      resume();
      const accepted = yield* Effect.promise(async () => await pending);
      assert.equal(accepted.status, 204);
      yield* active.stopped;
      assert.equal(yield* Effect.isFailure(check(active.token)), true);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});
