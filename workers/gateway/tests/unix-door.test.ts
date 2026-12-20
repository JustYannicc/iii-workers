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

import { bind } from "../src/door-listener.ts";
import { frontDoorWith } from "../src/front-door.ts";
import { conversation, turnLive } from "../src/turns.ts";
import { doorBeside, freePort, listenOn } from "./door-fixture.ts";

const fixture = async (ctx: TestContext) => {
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
    Layer.provide(doorBeside(port, proxyPort))
  );
  const run = async (exercise: () => Promise<void>) => {
    await Effect.runPromise(
      Effect.gen(function* withDoor() {
        yield* Layer.build(worker);
        yield* waitFor(
          "TCP alongside the socket",
          Effect.promise(async () => {
            const response = await fetch(
              `http://127.0.0.1:${port}/v1/models`
            ).catch(() => {});
            return response?.status === 200;
          })
        );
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
  await bind(server, socket, "unix");
  await ready;
  assert.equal(process.umask(0o027), 0o027);
  assert.equal(lstatSync(socket).mode % 0o1000, 0o600);
});
