import assert from "node:assert/strict";
import { once } from "node:events";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Layer } from "effect";
import { serve, waitFor } from "iii-effect";
import { test, vi } from "vitest";
import type { TestContext } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import { bindUnix, listenUnix } from "../src/door-listener.ts";
import { frontDoorWith } from "../src/front-door.ts";
import { DOOR_LIMITS } from "../src/model-routes.ts";
import { conversation, turnLive } from "../src/turns.ts";
import { doorBeside, freePort, listenOn } from "./door-fixture.ts";

const fixture = async (ctx: TestContext, tcp = true) => {
  const dir = mkdtempSync(path.join(tmpdir(), "gw-"));
  const socket = path.join(dir, "door");
  vi.stubEnv("GATEWAY_UNIX_LISTEN", socket);
  const seen: string[] = [];
  const proxy = createServer((req, res) => {
    seen.push(req.url ?? "");
    res.end("ok");
  });
  const upgrades = new WebSocketServer({ server: proxy });
  upgrades.on("connection", (ws, req) => {
    seen.push(req.url ?? "");
    ws.on("message", () => {
      ws.send('{"type":"response.completed"}');
    });
  });
  ctx.onTestFinished(() => {
    vi.unstubAllEnvs();
    for (const ws of upgrades.clients) {
      ws.terminate();
    }
    upgrades.close();
    proxy.closeAllConnections();
    proxy.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const proxyPort = await listenOn(proxy);
  const port = await freePort();
  const worker = Layer.mergeAll(serve(turnLive), frontDoorWith(100)).pipe(
    Layer.provide(conversation.layer),
    Layer.provide(doorBeside(tcp ? port : undefined, proxyPort))
  );
  const run = async (exercise: () => Promise<void>) => {
    await Effect.runPromise(
      Effect.gen(function* withDoor() {
        yield* Layer.build(worker);
        if (tcp) {
          yield* waitFor(
            "TCP alongside the socket",
            Effect.promise(async () => {
              const response = await fetch(
                `http://127.0.0.1:${port}/v1/models`
              ).catch(() => {});
              return response?.status === 200;
            })
          );
        }
        yield* Effect.promise(exercise);
      }).pipe(Effect.scoped)
    );
  };
  return { socket, seen, run };
};

const exchange = async (socket: string, data: string) => {
  const client = connect(socket);
  const chunks: Buffer[] = [];
  client.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
  });
  client.write(data);
  await once(client, "close");
  return Buffer.concat(chunks).toString();
};

test("the Unix listener replaces a stale socket, serves HTTP and WebSockets and applies the same framing checks", async (ctx) => {
  const { socket, seen, run } = await fixture(ctx);
  const old = createServer();
  old.listen(`${socket}.old`);
  await once(old, "listening");
  renameSync(`${socket}.old`, socket);
  old.close();
  await once(old, "close");
  assert.ok(lstatSync(socket).isSocket());
  await run(async () => {
    const file = lstatSync(socket);
    assert.ok(file.isSocket());
    assert.equal(file.mode % 0o1000, 0o660);
    const http = await exchange(
      socket,
      "GET /v1/models HTTP/1.1\r\nHost: door\r\nConnection: close\r\n\r\n"
    );
    assert.match(http, /^HTTP\/1\.1 200 /u);
    const rejected = await exchange(
      socket,
      "GET /v1/responses HTTP/1.1\r\nHost: door\r\nContent-Length: 1\r\n\r\nx"
    );
    assert.match(rejected, /^HTTP\/1\.1 400 /u);
    const refused = await exchange(
      socket,
      "GET /v1/iii/limits HTTP/1.1\r\nHost: door\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"
    );
    assert.match(refused, /^HTTP\/1\.1 404 /u);
    const client = new WebSocket(`ws+unix://${socket}:/v1/responses`);
    await once(client, "open");
    client.send('{"type":"response.create"}');
    const message: unknown[] = await once(client, "message");
    const [answer] = message;
    assert.ok(Buffer.isBuffer(answer));
    assert.equal(answer.toString(), '{"type":"response.completed"}');
    client.close();
    await once(client, "close");
    assert.deepEqual(seen, ["/v1/models", "/v1/models", "/v1/responses"]);
  });
  assert.equal(existsSync(socket), false);
});

test.for(["file", "link", "live socket"])(
  "the door leaves a %s in place",
  async (kind, ctx) => {
    const { socket, run } = await fixture(ctx);
    const live = createServer((_req, res) => {
      res.end("original");
    });
    if (kind === "live socket") {
      live.listen(socket);
      await once(live, "listening");
      ctx.onTestFinished(() => {
        live.close();
      });
    } else if (kind === "link") {
      symlinkSync(`${socket}.missing`, socket);
    } else {
      writeFileSync(socket, "keep this");
    }
    const old = lstatSync(socket);
    await run(async () => {
      assert.equal(lstatSync(socket).ino, old.ino);
      if (kind === "live socket") {
        const response = await exchange(
          socket,
          "GET / HTTP/1.1\r\nHost: door\r\nConnection: close\r\n\r\n"
        );
        assert.match(response, /original/u);
      } else if (kind === "link") {
        assert.ok(lstatSync(socket).isSymbolicLink());
      } else {
        assert.equal(readFileSync(socket, "utf-8"), "keep this");
      }
    });
    assert.equal(lstatSync(socket).ino, old.ino);
  }
);

test("binding a Unix socket preserves owner access before chmod and restores the process mask", async (ctx) => {
  const dir = mkdtempSync(path.join(tmpdir(), "gw-"));
  const socket = path.join(dir, "bind");
  const server = createServer();
  ctx.onTestFinished(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const mask = process.umask(0o027);
  ctx.onTestFinished(() => {
    process.umask(mask);
  });
  const ready = once(server, "listening");
  await bindUnix(server, socket);
  await ready;
  assert.equal(process.umask(0o027), 0o027);
  assert.equal(lstatSync(socket).mode % 0o1000, 0o600);
});

test("listenUnix applies the front door limits, serves requests and refuses CONNECT", async (ctx) => {
  const dir = mkdtempSync(path.join(tmpdir(), "gw-"));
  const socket = path.join(dir, "door");
  ctx.onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  let attached: ReturnType<typeof createServer> | undefined;
  await Effect.runPromise(
    Effect.gen(function* scopedUnix() {
      yield* listenUnix(socket, DOOR_LIMITS, 100, (server) => {
        attached = server;
        server.on("request", (_req, res) => {
          res.end("ok");
        });
      });
      yield* Effect.promise(async () => {
        assert.ok(attached);
        assert.ok("connectionsCheckingInterval" in attached);
        assert.equal(attached.headersTimeout, DOOR_LIMITS.headersMs);
        assert.equal(attached.requestTimeout, DOOR_LIMITS.requestMs);
        assert.equal(
          attached.connectionsCheckingInterval,
          DOOR_LIMITS.checkEveryMs
        );
        assert.equal(attached.maxConnections, DOOR_LIMITS.maxConnections);
        assert.equal(lstatSync(socket).mode % 0o1000, 0o660);
        const answer = await exchange(
          socket,
          "GET /v1/models HTTP/1.1\r\nHost: door\r\nConnection: close\r\n\r\n"
        );
        assert.match(answer, /^HTTP\/1\.1 200 /u);
        const tunnel = await exchange(
          socket,
          "CONNECT proxy.example:443 HTTP/1.1\r\nHost: proxy.example:443\r\n\r\n"
        );
        assert.match(tunnel, /^HTTP\/1\.1 404 /u);
      });
    }).pipe(Effect.scoped)
  );
  assert.equal(existsSync(socket), false);
});

test.for(["dot segments", "symlink"])(
  "listenUnix refuses managed socket path aliases (%s) before touching a stale socket",
  async (kind, ctx) => {
    const dir = mkdtempSync(path.join(tmpdir(), "gw-"));
    const alias = path.join(dir, "alias");
    const socket = path.join(dir, "door");
    symlinkSync(dir, alias, "dir");
    ctx.onTestFinished(() => {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    });

    const stale = createServer();
    stale.listen(`${socket}.old`);
    await once(stale, "listening");
    renameSync(`${socket}.old`, socket);
    stale.close();
    await once(stale, "close");
    const original = lstatSync(socket);

    const managed =
      kind === "dot segments"
        ? `${dir}/unused/../door`
        : path.join(alias, "door");
    vi.stubEnv("GATEWAY_MANAGED_SOCKET", managed);
    let attached = false;
    await Effect.runPromise(
      Effect.gen(function* rejectManagedPath() {
        yield* listenUnix(socket, DOOR_LIMITS, 100, () => {
          attached = true;
        });
        yield* Effect.sync(() => {
          assert.equal(attached, false);
          assert.equal(lstatSync(socket).ino, original.ino);
        });
      }).pipe(Effect.scoped)
    );
  }
);

test("the Unix listener still serves when the TCP address is empty", async (ctx) => {
  const { socket, seen, run } = await fixture(ctx, false);
  await run(async () => {
    const answer = await exchange(
      socket,
      "GET /v1/models HTTP/1.1\r\nHost: door\r\nConnection: close\r\n\r\n"
    );
    assert.match(answer, /^HTTP\/1\.1 200 /u);
  });
  assert.deepEqual(seen, ["/v1/models"]);
  assert.equal(existsSync(socket), false);
});
