import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import type { Server } from "node:http";
import { connect } from "node:net";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { serve, testLayer, waitFor } from "iii-effect";

import { frontDoorLayer } from "../src/front-door.ts";
import { settings } from "../src/settings.ts";
import { conversation, turnLive } from "../src/turns.ts";

const listenOn = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return address.port;
};

/** A port free a moment ago, for the front door's listen setting. */
const freePort = async () => {
  const probe = createServer();
  const port = await listenOn(probe);
  probe.close();
  await once(probe, "close");
  return port;
};

const get = async (port: number, path: string) => {
  const req = request({ host: "127.0.0.1", path, port });
  req.end();
  const answers: unknown[] = await once(req, "response");
  const [res] = answers;
  assert.ok(res !== null && typeof res === "object" && "statusCode" in res);
  return res.statusCode;
};

await test("the front door relays on its listen address, and shutting down does not wait on an open WebSocket", async () => {
  const proxy = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"data":[]}');
  });
  proxy.on("upgrade", (_req, socket) => {
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"
    );
    socket.pipe(socket);
  });
  const proxyPort = await listenOn(proxy);
  const port = await freePort();
  const events: WideEvent[] = [];
  const worker = Layer.mergeAll(serve(turnLive), frontDoorLayer).pipe(
    Layer.provide(conversation.layer),
    Layer.provide(
      settings.of({
        connectSeconds: 5,
        instances: [
          {
            labels: {},
            managementKey: "secret://UNUSED",
            name: "main",
            url: `http://127.0.0.1:${proxyPort}`,
          },
        ],
        listen: `127.0.0.1:${port}`,
        requestSeconds: 5,
        streamIdleSeconds: 60,
        streamTotalMinutes: 25,
      })
    ),
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const socket = connect;
  let wsClosed = false;
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* run() {
          yield* Layer.build(worker);
          yield* waitFor(
            "the front door to answer",
            Effect.promise(
              async () => (await get(port, "/v1/models").catch(() => 0)) === 200
            )
          );
          const client = socket(port, "127.0.0.1");
          client.on("close", () => {
            wsClosed = true;
          });
          client.write(
            "GET /v1/responses HTTP/1.1\r\nHost: door\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"
          );
          let received = "";
          client.on("data", (chunk: Buffer) => {
            received += chunk.toString();
          });
          yield* waitFor("the WebSocket switched", () =>
            received.startsWith("HTTP/1.1 101")
          );
          yield* waitFor("the turn of the model listing", () =>
            events.some((event) => event.action === "gateway::turn")
          );
        })
      )
    );
    // The scope closed although the WebSocket was open: the front door cut it within its grace.
    await Effect.runPromise(
      waitFor("the WebSocket cut at shutdown", () => wsClosed)
    );
  } finally {
    proxy.closeAllConnections();
    proxy.close();
  }
});
