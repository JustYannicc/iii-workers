import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { connect } from "node:net";

import { Effect, Layer, Schema } from "effect";
import { serve, testLayer, waitFor } from "iii-effect";
import { test } from "vitest";

import { BalanceTriggers } from "../src/balance-triggers.ts";
import { frontDoorWith } from "../src/front-door.ts";
import { Turn } from "../src/turn-contract.ts";
import type { TurnFacts } from "../src/turn-contract.ts";
import { conversation, turnLive } from "../src/turns.ts";
import { doorBeside, freePort, listenOn } from "./door-fixture.ts";

const handshake = async (port: number, path: string, extra = "", data = "") => {
  const socket = connect(port, "127.0.0.1");
  const parts: Buffer[] = [];
  socket.on("data", (part: Buffer) => {
    parts.push(part);
  });
  socket.write(
    `GET ${path} HTTP/1.1\r\nHost: door\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nX-Signalbox-Priority: low\r\nX-Signalbox-Box: test\r\n${extra}\r\n${data}`
  );
  await once(socket, "close");
  return Buffer.concat(parts).toString();
};

const withDoor = async (
  proxy: Server,
  ask: (port: number) => Promise<string>
) => {
  const proxyPort = await listenOn(proxy);
  const port = await freePort();
  const facts: TurnFacts[] = [];
  const nudges: string[] = [];
  const worker = Layer.mergeAll(serve(turnLive), frontDoorWith(100)).pipe(
    Layer.provide(conversation.layer),
    Layer.provide(
      Layer.succeed(BalanceTriggers)({
        nudge: (_, trigger) =>
          Effect.sync(() => {
            nudges.push(trigger);
          }),
        request: () => Effect.void,
      })
    ),
    Layer.provide(
      doorBeside(
        port,
        proxyPort,
        [],
        testLayer({
          onEvent: (event) => {
            if (event.action === "gateway::turn") {
              facts.push(
                Schema.decodeUnknownSync(Schema.Struct({ turn: Turn }))(
                  event.gateway
                ).turn
              );
            }
          },
        })
      )
    )
  );
  try {
    const answer = await Effect.runPromise(
      Effect.gen(function* run() {
        yield* Layer.build(worker);
        yield* waitFor(
          "door listening",
          Effect.promise(async () => {
            const res = await fetch(
              `http://127.0.0.1:${port}/v1/iii/limits`
            ).catch(() => {});
            return res?.status === 401;
          })
        );
        const result = yield* Effect.promise(async () => await ask(port));
        yield* waitFor("one handshake record", () => facts.length > 0, {
          within: "2 seconds",
        });
        return result;
      }).pipe(Effect.scoped)
    );
    assert.equal(facts.length, 1);
    return { answer, fact: facts[0], nudges };
  } finally {
    proxy.closeAllConnections();
    proxy.close();
  }
};

test.for([401, 429, 503])(
  "the proxy refusing with %i records the status and only 429 nudges balancing",
  async (status) => {
    const proxy = createServer();
    proxy.on("upgrade", (_req, socket) => {
      socket.end(`HTTP/1.1 ${status} Refused\r\nContent-Length: 2\r\n\r\n{}`);
    });
    const { answer, fact, nudges } = await withDoor(
      proxy,
      async (port) => await handshake(port, "/v1/responses")
    );
    assert.ok(answer.startsWith(`HTTP/1.1 ${status} `));
    assert.partialDeepStrictEqual(fact, {
      status,
      outcome: "upstream-failed",
      path: "/v1/responses",
      transport: "websocket",
      websocket: true,
      priority: "low",
      box: "test",
    });
    assert.deepEqual(nudges, status === 429 ? ["turn"] : []);
  }
);

test("an unreachable proxy records one failed handshake without a status", async () => {
  const proxy = createServer();
  const { fact, nudges } = await withDoor(proxy, async (port) => {
    proxy.close();
    await once(proxy, "close");
    return await handshake(port, "/v1/responses");
  });
  assert.equal(fact?.status, undefined);
  assert.equal(fact?.transport, "websocket");
  assert.equal(fact?.outcome, "upstream-failed");
  assert.deepEqual(nudges, []);
});

test.for(["/v1/models", "/v1/responses/compact", "/v1beta/models"])(
  "other upgrades on %s still relay both heads and all bytes",
  async (path) => {
    const proxy = createServer();
    const switching =
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Protocol: custom\r\n\r\n";
    proxy.on("upgrade", (req, socket, head) => {
      assert.equal(req.headers["sec-websocket-protocol"], "custom");
      assert.equal(
        req.headers["sec-websocket-key"],
        "dGhlIHNhbXBsZSBub25jZQ=="
      );
      assert.equal(
        req.headers["sec-websocket-extensions"],
        "permessage-deflate"
      );
      assert.equal(req.headers["x-signalbox-priority"], undefined);
      assert.equal(req.headers["x-signalbox-box"], undefined);
      assert.equal(head.length, 0);
      socket.write(`${switching}peer`);
      socket.once("data", (data: Buffer) => {
        socket.end(data);
      });
    });
    const { answer, fact } = await withDoor(
      proxy,
      async (port) =>
        await handshake(
          port,
          path,
          "Sec-WebSocket-Protocol: custom\r\nSec-WebSocket-Extensions: permessage-deflate\r\n",
          "opaque"
        )
    );
    assert.equal(answer, `${switching}peeropaque`);
    assert.partialDeepStrictEqual(fact, {
      path,
      status: 101,
      transport: "websocket",
      outcome: "completed",
    });
  }
);
