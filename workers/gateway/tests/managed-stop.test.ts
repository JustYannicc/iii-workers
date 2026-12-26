import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect } from "node:net";
import type { Socket } from "node:net";
import { duplexPair } from "node:stream";

import { Effect, Exit, Layer, Schema, Scope } from "effect";
import { call, serve, testLayer, waitFor } from "iii-effect";
import { test } from "vitest";

import { peerPolicy } from "../src/managed/access-limits.ts";
import { managedDoor, managedListener } from "../src/managed/door.ts";
import { workerOptions } from "../src/managed/worker-options.ts";
import { settings } from "../src/settings.ts";
import { managedPool } from "../src/team-pool.ts";
import { teamGaugesLive } from "../src/team/panel-gauges.ts";
import { teamGauges } from "../src/team/panels-contract.ts";
import { freePort, listenOn } from "./door-fixture.ts";

const host = "127.0.0.1";
const handshake =
  "GET /v1/responses HTTP/1.1\r\nHost: test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n";
const post = (path: string) =>
  `POST ${path} HTTP/1.1\r\nHost: test\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}`;

const capture = (port: number, message: string) => {
  const client = connect(port, host);
  const first = Promise.withResolvers<undefined>();
  const chunks: Buffer[] = [];
  client.on("data", (data: Buffer) => {
    chunks.push(data);
    first.resolve(undefined);
  });
  client.write(message);
  const closed = once(client, "close").then(() =>
    Buffer.concat(chunks).toString()
  );
  return { client, closed, first: first.promise };
};

const unavailable = async (port: number) => {
  const socket = connect(port, host);
  try {
    await once(socket, "connect");
    return false;
  } catch {
    return true;
  } finally {
    socket.destroy();
  }
};

test("managed shutdown answers pending handovers and lets a stream finish", async () => {
  const received: string[] = [];
  const sockets = new Set<Socket>();
  const finish = Promise.withResolvers<() => void>();
  const writer = createServer({ requireHostHeader: false }, (req, res) => {
    req.resume();
    req.once("end", () => {
      received.push(req.url ?? "");
      if (req.url === "/v1/messages") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write("first");
        finish.resolve(() => {
          res.end("last");
        });
      }
    });
  });
  writer.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => {
      sockets.delete(socket);
    });
  });
  writer.on("upgrade", () => {
    received.push("upgrade");
  });
  const upstream = await listenOn(writer);
  const port = await freePort();
  const panelStarted = Promise.withResolvers<undefined>();
  let interrupted = false;
  const door = managedDoor(
    {
      page: "team",
      peer: peerPolicy({}),
      connect: async () => {
        const stream = connect(upstream, host).pause();
        await once(stream, "connect");
        return stream;
      },
    },
    serve(teamGaugesLive)
  ).pipe(
    Layer.provide(
      settings.of(
        Schema.decodeUnknownSync(settings.schema)({
          listen: `${host}:${port}`,
          connectSeconds: 15,
        })
      )
    ),
    Layer.provide(managedPool),
    Layer.provideMerge(
      testLayer({
        ...workerOptions({ console: false, page: "team" }),
        name: "gateway",
        caller: { worker: "browser:console-1" },
        intercept: ({ functionId }, proceed) => {
          if (functionId === "pools::status") {
            return Effect.succeed({ protocol: 1, ready: true });
          }
          if (functionId !== "watch::gauges") {
            return proceed;
          }
          panelStarted.resolve(undefined);
          return Effect.never.pipe(
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                interrupted = true;
              })
            )
          );
        },
      })
    )
  );
  const scope = await Effect.runPromise(Scope.make());
  const stop = async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  };
  try {
    const context = await Effect.runPromise(Layer.buildWithScope(door, scope));
    const panel = Effect.runPromiseExitWith(context)(call(teamGauges, {}));
    await panelStarted.promise;
    await Effect.runPromise(
      waitFor(
        "listener",
        Effect.promise(async () => !(await unavailable(port)))
      )
    );
    const model = capture(port, post("/v1/responses"));
    const upgrade = capture(port, handshake);
    const access = capture(port, post("/access/v1/device/start"));
    const live = capture(
      port,
      "GET /v1/messages HTTP/1.1\r\nHost: test\r\n\r\n"
    );
    await live.first;
    await Effect.runPromise(
      waitFor("all handovers", () => received.length === 4, {
        within: "3 seconds",
        seen: () => received,
      })
    );
    const started = performance.now();
    const stopped = stop();
    await Effect.runPromise(
      waitFor(
        "listener shutdown",
        Effect.promise(async () => await unavailable(port))
      )
    );
    live.client.write(
      "GET /v1/models HTTP/1.1\r\nHost: test\r\nConnection: close\r\n\r\n"
    );
    (await finish.promise)();
    const results = await Promise.all([
      model.closed,
      upgrade.closed,
      access.closed,
      live.closed,
    ]);
    await stopped;
    assert.ok(interrupted);
    assert.ok(Exit.isFailure(await panel));
    const elapsed = performance.now() - started;
    for (const answer of results.slice(0, 3)) {
      assert.match(answer, /^HTTP\/1\.1 502 /u);
      assert.match(answer, /\r\nx-should-retry: false\r\n/iu);
      assert.doesNotMatch(answer, /retry-after/iu);
      assert.ok(answer.endsWith("Gateway could not confirm the outcome."));
    }
    assert.match(results[3], /HTTP\/1\.1 503 [^\r]*\r\nretry-after: 5\r\n/u);
    assert.match(results[3], /^HTTP\/1\.1 200 [\s\S]*first[\s\S]*last/u);
    assert.deepEqual(received.toSorted(), [
      "/access/v1/device/start",
      "/v1/messages",
      "/v1/responses",
      "upgrade",
    ]);
    assert.ok(elapsed >= 3400 && elapsed < 4900, `stopped after ${elapsed} ms`);
  } finally {
    await stop();
    for (const socket of sockets) {
      socket.destroy();
    }
    writer.close();
  }
});

test("a retired listener refuses late requests and upgrades before opening a peer", async () => {
  const server = createServer();
  let opened = 0;
  const stop = managedListener(peerPolicy({}), () => ({
    connect: async () => {
      opened += 1;
      return await Promise.reject(new Error("Unexpected connection"));
    },
    ready: async () => await Promise.resolve(true),
    connectMs: 1000,
    totalMs: 2000,
    idleMs: 1000,
  }))(server);
  await listenOn(server);
  // Deliver already accepted sockets to the parser after admission has closed.
  const stopping = stop(new Set(), 60_000);
  const pending = [
    handshake,
    handshake.replace("/v1/responses", "/access/v1/device/start"),
    post("/access/v1/device/start"),
    post("/v1/responses"),
  ].map((message) => {
    const [client, socket] = duplexPair();
    server.emit("connection", socket);
    return { client, socket, message };
  });

  try {
    await Promise.all(
      pending.map(async ({ client, message }) => {
        const chunks: Buffer[] = [];
        client.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
        });
        const end = once(client, "end");
        client.write(message);
        await end;
        const reply = Buffer.concat(chunks).toString();
        assert.match(reply, /^HTTP\/1\.1 503 /u);
        assert.equal(
          /\r\nretry-after: (?<seconds>[^\r]*)/iu.exec(reply)?.groups?.seconds,
          message.includes("/access/") ? undefined : "5"
        );
      })
    );
    assert.equal(opened, 0);
  } finally {
    for (const { client, socket } of pending) {
      client.destroy();
      socket.destroy();
    }
    await stopping;
  }
});

test.each(["/v1/responses", "/readyz"])(
  "shutdown shortens a retired listener's grace before a write to %s",
  async (path) => {
    const server = createServer();
    const checking = Promise.withResolvers<boolean>();
    const started = Promise.withResolvers<undefined>();
    const stop = managedListener(peerPolicy({}), () => ({
      connect: async () =>
        await Promise.reject(new Error("Unexpected connection")),
      ready: async () => {
        started.resolve(undefined);
        return await checking.promise;
      },
      connectMs: 10_000,
      totalMs: 60_000,
      idleMs: 10_000,
    }))(server);
    const sockets = new Set<Socket>();
    server.on("connection", (socket) => {
      sockets.add(socket);
    });
    const port = await listenOn(server);
    const request = fetch(`http://${host}:${port}${path}`, {
      headers: { connection: "close" },
    });
    try {
      await started.promise;
      const retiring = stop(sockets, 60_000);
      const shutdown = stop(sockets, 10);
      const reply = await request;
      assert.equal(reply.status, 503);
      assert.equal(
        reply.headers.get("retry-after"),
        path === "/readyz" ? null : "5"
      );
      assert.deepEqual(
        await reply.json(),
        path === "/readyz"
          ? { ready: false }
          : { error: { code: "managed_unavailable" } }
      );
      await Promise.all([retiring, shutdown]);
    } finally {
      checking.resolve(false);
      server.closeAllConnections();
      server.close();
    }
  }
);
