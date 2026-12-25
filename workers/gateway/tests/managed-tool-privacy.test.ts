import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect } from "node:net";
import path from "node:path";

import { Effect, Layer, Logger, Schema, Tracer } from "effect";
import { TestClock } from "effect/testing";
import { initLogger } from "evlog";
import type { WideEvent } from "evlog";
import { testLayer, waitFor } from "iii-effect";
import { test } from "vitest";

import { peerPolicy } from "../src/managed/access-limits.ts";
import { managedDoor } from "../src/managed/door.ts";
import { settings } from "../src/settings.ts";
import { managedPool } from "../src/team-pool.ts";
import { socketDoor } from "../src/team/managed.ts";
import { freePort } from "./door-fixture.ts";
import { fixture } from "./managed-fixture.ts";
import { accessKey, owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import { accepting } from "./team-socket-fixture.ts";
import { proxySocket } from "./team-takeover.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";
import { key } from "./tool-post.ts";

const tools = "/access/v1/tools";
const upload = (token: string, body = "[]") => ({
  method: "POST",
  headers: {
    "content-type": "application/json",
    authorization: `Bearer ${token}`,
  },
  body,
});

const batch = () => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return JSON.stringify([
    {
      week: date.toISOString().slice(0, 10),
      connector: "jira",
      action: "get_issue",
      count: 1,
    },
  ]);
};

test("the ordinary listener and Pools add no telemetry or iii calls for tool uploads", async () => {
  const wide: WideEvent[] = [];
  initLogger({
    silent: true,
    drain: ({ event }) => {
      wide.push(event);
    },
  });
  const logs: string[] = [];
  const spans: string[] = [];
  const tracer = Tracer.make({
    span: (options) => {
      spans.push(options.name);
      return Tracer.nativeTracer.span(options);
    },
  });
  const calls: string[] = [];
  const worker = testLayer({
    name: "gateway",
    onEvent: (event) => {
      wide.push(event);
    },
    intercept: ({ functionId }) => {
      calls.push(functionId);
      return Effect.succeed({ protocol: 1, ready: true });
    },
  });

  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const dir = yield* directory;
      const config = { ...configFor(dir), tools: true };
      yield* proxySocket(config);
      const vault = yield* vaultFixture;
      const active = yield* owner(config, vault, 1);
      const file = path.join(dir, "tools");
      const failed = yield* socketDoor(file, accepting).open(active.door);
      yield* Effect.forkScoped(failed);

      const port = yield* Effect.promise(freePort);
      const listen = `127.0.0.1:${port}`;
      let connections = 0;
      const door = managedDoor({
        page: "team",
        peer: peerPolicy({}),
        connect: async () => {
          connections += 1;
          const socket = connect(file).pause();
          await once(socket, "connect");
          return socket;
        },
      }).pipe(
        Layer.provide(
          settings.of(Schema.decodeUnknownSync(settings.schema)({ listen }))
        ),
        // Keep the periodic status poll independent of the requests under test.
        Layer.provide(managedPool.pipe(Layer.provideMerge(TestClock.layer()))),
        Layer.provide(worker)
      );
      yield* Layer.build(door);
      yield* waitFor(
        "the listener and first status poll",
        () =>
          calls.includes("pools::status") &&
          logs.some((line) => line.includes(listen))
      );
      yield* Effect.void.pipe(Effect.withSpan("trace control"));
      assert.ok(spans.includes("trace control"));
      const snapshot = () => ({
        gatewayCalls: [...calls],
        workerCalls: [...vault.calls],
        gatewayEvents: wide.length,
        workerEvents: vault.events.length,
        logs: logs.length,
        spans: spans.length,
      });
      yield* Effect.promise(async () => {
        const send = async (token: string, body: string, expected: number) => {
          const reply = await fetch(
            `http://${listen}${tools}`,
            upload(token, body)
          );
          await reply.text();
          assert.equal(reply.status, expected);
        };
        const idle = snapshot();
        await send("invalid", "[]", 400);
        await send(active.toolKey, " ".repeat(16_385), 413);
        assert.equal(connections, 0);
        const refused = snapshot();
        const body = batch();
        await send(active.toolKey, body, 204);
        const accepted = snapshot();
        await send(active.toolKey, body, 401);
        const replay = snapshot();
        assert.equal(connections, 2);
        assert.deepEqual(
          { refused, accepted, replay },
          {
            refused: idle,
            accepted: idle,
            replay: idle,
          }
        );

        const other = await fetch(
          `http://${listen}/access/v1/device/start`,
          upload(key)
        );
        assert.equal(other.status, 400);
        await other.text();
        assert.partialDeepStrictEqual(wide.at(-1), {
          managed: true,
          route: "access",
          status: 400,
        });
        const offset = vault.calls.length;
        const models = await fetch(`http://${listen}/v1/models`, {
          headers: { authorization: `Bearer ${accessKey()}` },
        });
        await models.text();
        assert.equal(models.status, 200);
        const asked = new Set(vault.calls.slice(offset));
        assert.ok(asked.has("tailscale::egress::status"));
        assert.ok(!asked.has("tailscale::egress::verify"));
        assert.partialDeepStrictEqual(wide.at(-1), {
          managed: true,
          route: "models",
          status: 200,
        });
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
      ),
      Effect.withTracer(tracer)
    )
  );
});

test("tool uploads stay unrecorded across readiness, peer and reply failures", async () => {
  const gate = await fixture(
    createServer({ requireHostHeader: false }, (_req, res) => {
      res.destroy();
    })
  );
  gate.state.ready = false;
  const unavailable = await gate.get(tools, upload(key));
  assert.equal(unavailable.status, 503);
  assert.equal(gate.attempts, 0);
  gate.state.ready = true;
  gate.state.reachable = false;
  const unreachable = await gate.get(tools, upload(key));
  assert.equal(unreachable.status, 503);
  assert.equal(gate.attempts, 1);
  gate.state.reachable = true;
  const lost = await gate.get(tools, upload(key));
  assert.equal(lost.status, 502);
  assert.equal(gate.attempts, 2);
  assert.deepEqual(gate.records, []);
});

test("tool refusals consume the shared failed-verification budget without recording uploads", async () => {
  const gate = await fixture(
    createServer({ requireHostHeader: false }, (req, res) => {
      req.resume();
      res.writeHead(403).end();
    })
  );
  const refused = async () => {
    const answer = await gate.get(tools, upload(key));
    assert.equal(answer.status, 403);
  };
  await Effect.runPromise(
    Effect.promise(refused).pipe(Effect.repeat({ times: 9 }))
  );
  const limited = await gate.get(tools, upload(key));
  assert.equal(limited.status, 429);
  assert.deepEqual(gate.records, []);
  const other = await gate.get("/access/v1/keys/list", upload(key));
  assert.equal(other.status, 429);
  assert.equal(gate.attempts, 10);
  assert.partialDeepStrictEqual(gate.records, [
    { route: "access", status: 429 },
  ]);
});

test("a disconnected uploader leaves no close event, even after handover", async () => {
  const started = Promise.withResolvers<undefined>();
  const stopped = Promise.withResolvers<undefined>();
  const gate = await fixture(
    createServer({ requireHostHeader: false }, (req, res) => {
      req.resume();
      res.once("close", () => {
        stopped.resolve(undefined);
      });
      started.resolve(undefined);
    })
  );
  const controller = new AbortController();
  const pending = gate.get(tools, {
    ...upload(key),
    signal: controller.signal,
  });
  await started.promise;
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await stopped.promise;
  assert.equal(gate.attempts, 1);
  assert.deepEqual(gate.records, []);
});
