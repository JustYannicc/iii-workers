import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import type { Server } from "node:http";
import { connect } from "node:net";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { serve, testLayer, waitFor } from "iii-effect";
import { test } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import type { TriggerKind } from "../src/balance-contract.ts";
import { balanceDefaults } from "../src/balance-settings.ts";
import { BalanceTriggers } from "../src/balance-triggers.ts";
import { capacityDefaults } from "../src/capacity-settings.ts";
import {
  AllowedDestinations,
  decodeDestinations,
} from "../src/destinations.ts";
import { frontDoorLayer, frontDoorWith } from "../src/front-door.ts";
import { settings } from "../src/settings.ts";
import { conversation, turnLive } from "../src/turns.ts";
import { historyDefaults } from "../src/usage/history-settings.ts";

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

const doorSettings = (port: number, proxyPort: number) =>
  settings.of({
    ...historyDefaults,
    ...capacityDefaults,
    caps: [],
    timeZone: "UTC",
    balance: balanceDefaults,
    connectSeconds: 5,
    instances: [
      {
        labels: {},
        managementKey: "secret://UNUSED",
        name: "main",
        url: "https://management.example.com",
        trafficUrl: `http://127.0.0.1:${proxyPort}`,
      },
    ],
    listen: `127.0.0.1:${port}`,
    requestSeconds: 5,
    streamIdleSeconds: 60,
    streamTotalMinutes: 25,
  });

test("HTTP and WebSocket client keys stay at the front door when the traffic origin is denied", async () => {
  let forwarded = 0;
  const proxy = createServer((_req, res) => {
    forwarded += 1;
    res.writeHead(200).end();
  });
  proxy.on("upgrade", (_req, socket) => {
    forwarded += 1;
    socket.destroy();
  });
  const proxyPort = await listenOn(proxy);
  const port = await freePort();
  const target = `http://127.0.0.1:${port}/v1/models`;
  const worker = frontDoorLayer.pipe(
    Layer.provide(
      Layer.succeed(AllowedDestinations)(
        decodeDestinations(
          '{"main":{"trafficOrigin":"https://proxy.example.com"}}'
        )
      )
    ),
    Layer.provide(doorSettings(port, proxyPort)),
    Layer.provide(testLayer())
  );
  try {
    await Effect.runPromise(
      Effect.gen(function* blocked() {
        yield* Layer.build(worker);
        yield* waitFor(
          "the front door to refuse traffic",
          Effect.promise(
            async () => (await get(port, "/v1/models").catch(() => 0)) === 503
          )
        );
        const answer = yield* Effect.promise(async () => {
          const response = await fetch(target, {
            headers: { authorization: "Bearer fixture-client-key" },
          });
          assert.equal(response.status, 503);
          return await response.text();
        });
        assert.match(
          answer,
          /"error":\{"_tag":"DestinationNotAllowed","field":"trafficUrl","instance":"main"/u
        );
        const upgrade = yield* Effect.promise(async () => {
          const client = connect(port, "127.0.0.1");
          const data: Buffer[] = [];
          client.on("data", (chunk: Buffer) => {
            data.push(chunk);
          });
          client.write(
            "GET /v1/responses HTTP/1.1\r\nHost: door\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nAuthorization: Bearer fixture-client-key\r\n\r\n"
          );
          await once(client, "end");
          client.destroy();
          return Buffer.concat(data).toString();
        });
        assert.match(upgrade, /^HTTP\/1\.1 503 /u);
        assert.match(upgrade, /"field":"trafficUrl"/u);
        assert.equal(forwarded, 0);
      }).pipe(Effect.scoped)
    );
  } finally {
    proxy.closeAllConnections();
    proxy.close();
  }
});

test("the front door relays on its listen address, and shutting down does not wait on an open WebSocket", async () => {
  const upgrades = new WebSocketServer({ noServer: true });
  let finishSwitch: (() => void) | undefined;
  const proxy = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"data":[]}');
  });
  proxy.on("upgrade", (req, socket, head) => {
    const accept = () => {
      upgrades.handleUpgrade(req, socket, head, (ws) => {
        ws.once("message", () => {
          ws.send(
            '{"type":"response.created","response":{"id":"resp_prewarm_test"}}'
          );
          ws.send(
            '{"type":"response.completed","response":{"id":"resp_prewarm_test","model":"example"}}'
          );
          ws.once("message", () => {
            ws.send(
              '{"type":"error","status":429,"error":{"type":"rate_limit_error"}}'
            );
            ws.send('{"type":"response.created","response":{"id":"example"}}');
            ws.send(
              '{"type":"response.completed","response":{"id":"example","model":"example","usage":{"total_tokens":3}}}'
            );
          });
        });
      });
    };
    if (req.url === "/v1/responses?split=yes") {
      finishSwitch = accept;
    } else {
      accept();
    }
  });
  const proxyPort = await listenOn(proxy);
  const port = await freePort();
  const events: WideEvent[] = [];
  const nudges: [string, TriggerKind][] = [];
  const triggers = Layer.succeed(BalanceTriggers)({
    nudge: (instance, trigger) =>
      Effect.sync(() => {
        nudges.push([instance, trigger]);
      }),
    request: () => Effect.void,
  });
  // A short grace: the test waits for the open WebSocket to be cut when the door stops.
  const worker = Layer.mergeAll(serve(turnLive), frontDoorWith(200)).pipe(
    Layer.provide(conversation.layer),
    Layer.provide(triggers),
    Layer.provide(
      Layer.succeed(AllowedDestinations)(
        decodeDestinations(
          JSON.stringify({
            main: { trafficOrigin: `http://127.0.0.1:${proxyPort}` },
          })
        )
      )
    ),
    Layer.provide(doorSettings(port, proxyPort)),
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
            "GET /v1/responses HTTP/1.1\r\nHost: door\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
          );
          let received = "";
          client.on("data", (chunk: Buffer) => {
            received += chunk.toString();
          });
          yield* waitFor("the WebSocket switched", () =>
            received.startsWith("HTTP/1.1 101")
          );
          const finished = new WebSocket(
            `ws://127.0.0.1:${port}/v1/responses?split=yes`
          );
          yield* waitFor(
            "the proxy to receive the upgrade",
            () => finishSwitch !== undefined
          );
          assert.equal(finished.readyState, WebSocket.CONNECTING);
          assert.ok(finishSwitch);
          finishSwitch();
          yield* Effect.promise(async () => {
            await once(finished, "open");
            finished.send('{"type":"response.create","generate":false}');
            await once(finished, "message");
            finished.send('{"type":"response.create"}');
            await once(finished, "message");
          });
          yield* waitFor("the separate preparation event", () =>
            events.some((event) => event.action === "gateway.preparation")
          );
          yield* waitFor(
            "the completed WebSocket turn",
            () =>
              events.length >= 2 &&
              events.some(
                (event) =>
                  event.action === "gateway::turn" &&
                  JSON.stringify(event).includes('"websocket":true')
              )
          );
          yield* waitFor(
            "the WebSocket turn's balancing nudge",
            () => nudges.length === 2
          );
          assert.deepEqual(nudges, [
            ["main", "turn"],
            ["main", "turn"],
          ]);
          assert.equal(
            events.filter((event) => event.action === "gateway::turn").length,
            2
          );
          finished.close();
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

test("the front door adds the proxy's effort levels to an Anthropic model list", async () => {
  const proxy = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      req.headers["user-agent"]?.includes("grok-shell") === true
        ? '{"data":[{"id":"claude-example","reasoning_efforts":[{"value":"high"}]}]}'
        : '{"data":[{"id":"claude-example","owned_by":"anthropic"}],"has_more":false}'
    );
  });
  const proxyPort = await listenOn(proxy);
  const port = await freePort();
  const worker = frontDoorLayer.pipe(
    Layer.provide(
      Layer.succeed(AllowedDestinations)(
        decodeDestinations(
          JSON.stringify({
            main: { trafficOrigin: `http://127.0.0.1:${proxyPort}` },
          })
        )
      )
    ),
    Layer.provide(doorSettings(port, proxyPort)),
    Layer.provide(testLayer())
  );
  try {
    await Effect.runPromise(
      Effect.gen(function* listed() {
        yield* Layer.build(worker);
        yield* waitFor(
          "the front door to answer",
          Effect.promise(
            async () => (await get(port, "/v1/models").catch(() => 0)) === 200
          )
        );
        const answer = yield* Effect.promise(async () => {
          const response = await fetch(`http://127.0.0.1:${port}/v1/models`, {
            headers: {
              "accept-encoding": "identity",
              "anthropic-version": "2023-06-01",
              "x-api-key": "fixture-client-key",
            },
          });
          return await response.text();
        });
        assert.match(answer, /"high":\{"supported":true\}/u);
        assert.match(answer, /"xhigh":\{"supported":false\}/u);
      }).pipe(Effect.scoped)
    );
  } finally {
    proxy.closeAllConnections();
    proxy.close();
  }
});
