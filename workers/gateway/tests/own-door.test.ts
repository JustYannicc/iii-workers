import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Context, Effect, Layer, Redacted } from "effect";
import { serve, waitFor } from "iii-effect";
import { test } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import {
  AllowedDestinations,
  decodeDestinations,
} from "../src/destinations.ts";
import {
  HistoryFile,
  HistoryIdKey,
  HistoryIdSecretName,
} from "../src/environment.ts";
import { frontDoorWith } from "../src/front-door.ts";
import { conversation, turnLive } from "../src/turns.ts";
import { HistoryStore } from "../src/usage/history-store.ts";
import { historySource } from "../src/usage/history-sync.ts";
import { doorBeside, freePort, listenOn, originAt } from "./door-fixture.ts";
import { managerUrl } from "./history-fixtures.ts";

test("the actual route decides which HTTP and WebSocket turns the gateway saves", async (ctx) => {
  const dir = mkdtempSync(path.join(tmpdir(), "own-door-"));
  const trafficSocket = path.join(dir, "proxy");
  const socketsOffFile = path.join(dir, "off");
  const file = path.join(dir, "history.sqlite");
  const origin = createServer((req, res) => {
    req.resume();
    res.end('{"model":"origin-model","usage":{"input_tokens":3}}');
  });
  const proxy = createServer((req, res) => {
    req.resume();
    req.once("end", () => {
      res.writeHead(429, {
        "x-cpa-trace-id": "20260203123456-0123456789abcdef-abc",
      });
      res.end('{"error":"limited"}');
    });
  });
  const sockets = new WebSocketServer({ server: proxy });
  sockets.on("connection", (ws) => {
    ws.on("message", () => {
      ws.send(
        '{"type":"response.created","response":{"id":"fixture","model":"gpt-example"}}'
      );
      ws.send('{"type":"response.completed","response":{"id":"fixture"}}');
      ws.close();
    });
  });
  ctx.onTestFinished(() => {
    for (const ws of sockets.clients) {
      ws.terminate();
    }
    sockets.close();
    for (const server of [origin, proxy]) {
      server.closeAllConnections();
      server.close();
    }
    rmSync(dir, { recursive: true, force: true });
  });
  proxy.listen(trafficSocket);
  await once(proxy, "listening");
  const proxyPort = await listenOn(origin);
  const port = await freePort();
  const destinations = decodeDestinations(
    JSON.stringify({
      main: {
        trafficOrigin: originAt(proxyPort),
        trafficSocket,
        socketsOffFile,
      },
    })
  );
  const door = frontDoorWith(100).pipe(
    Layer.provide(Layer.succeed(AllowedDestinations)(destinations)),
    Layer.provide(serve(turnLive)),
    Layer.provide(conversation.layer),
    Layer.provideMerge(HistoryStore.layer),
    Layer.provide(
      Layer.succeed(HistoryIdKey)(Redacted.make(Buffer.alloc(32, 1)))
    ),
    Layer.provide(Layer.succeed(HistoryIdSecretName)(undefined)),
    Layer.provide(Layer.succeed(HistoryFile)(file)),
    Layer.provide(
      doorBeside(port, proxyPort, [], undefined, false, undefined, managerUrl)
    )
  );
  const url = `${originAt(port)}/v1/responses`;
  const send = async () => {
    const reply = await fetch(url, {
      method: "POST",
      body: '{"model":"claude-example"}',
    });
    await reply.arrayBuffer();
    return reply.status;
  };
  await Effect.runPromise(
    Effect.gen(function* run() {
      const store = Context.get(yield* Layer.build(door), HistoryStore);
      yield* waitFor(
        "the listener",
        Effect.promise(async () => {
          const response = await fetch(new URL("/health", url)).catch(
            () => null
          );
          return response?.status === 404;
        })
      );
      assert.equal(yield* Effect.promise(send), 429);
      const source = historySource("main", managerUrl);
      yield* waitFor(
        "the socket's HTTP turn to reach the file",
        () => store.live.current?.(source) !== undefined
      );
      yield* Effect.promise(async () => {
        writeFileSync(socketsOffFile, "");
        assert.equal(await send(), 200);
        rmSync(socketsOffFile);
        const client = new WebSocket(url.replace("http:", "ws:"));
        await once(client, "open");
        client.send('{"type":"response.create"}');
        await once(client, "close");
      });
    }).pipe(Effect.scoped)
  );
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db
      .prepare("SELECT * FROM events WHERE source = ? ORDER BY model")
      .all(historySource("main", managerUrl));
    assert.deepEqual(
      rows.map((r) => [r.model, r.status, r.failed, r.account, r.known]),
      [
        ["claude-example", 429, 1, "0123456789abcdef", 0],
        ["gpt-example", null, 0, "", 0],
      ]
    );
  } finally {
    db.close();
  }
});
