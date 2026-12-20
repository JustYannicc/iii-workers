import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { memoryState, serve, testLayer, waitFor } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { test } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import type { KeyCap } from "../src/cap-settings.ts";
import { CAP_SCOPE } from "../src/cap-state.ts";
import { frontDoorLayer } from "../src/front-door.ts";
import { conversation, turnLive } from "../src/turns.ts";
import { doorBeside, freePort, listenOn } from "./door-fixture.ts";
import { bearer, KEYS, raw } from "./limits-door-fixture.ts";
import { SSE } from "./relay-fixtures.ts";

const key = KEYS.narrow;
const identity = {
  label: "Test cap",
  period: "day",
  sha256: createHash("sha256").update(key).digest("hex"),
  timeZone: "UTC",
} as const;
const cap = { ...identity, tokens: 20 };
const headers = bearer(key);
const path = "/v1/messages";
const handshake = [
  ...headers,
  "Connection: Upgrade",
  "Upgrade: websocket",
  "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
  "Sec-WebSocket-Version: 13",
];
const inScope = Schema.is(Schema.Struct({ scope: Schema.Literal(CAP_SCOPE) }));

const withDoor = async (
  state: MemoryState,
  check: (
    port: number,
    events: WideEvent[],
    reached: string[]
  ) => Promise<void>,
  entries: readonly KeyCap[] = [cap]
) => {
  const reached: string[] = [];
  const events: WideEvent[] = [];
  const proxy = createServer((req, res) => {
    reached.push(req.method ?? "");
    const body = SSE.join("");
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "content-length": Buffer.byteLength(body),
    });
    res.end(body);
  });
  const sockets = new WebSocketServer({ server: proxy });
  sockets.on("connection", (socket) => {
    reached.push("upgrade");
    socket.on("message", (data, binary) => {
      socket.send(data, { binary });
    });
  });
  const proxyPort = await listenOn(proxy);
  const port = await freePort();
  const worker = testLayer({
    state,
    onEvent: (event) => {
      events.push(event);
    },
  });
  const layer = Layer.mergeAll(serve(turnLive), frontDoorLayer).pipe(
    Layer.provide(conversation.layer),
    Layer.provide(doorBeside(port, proxyPort, entries, worker))
  );
  try {
    await Effect.runPromise(
      Effect.gen(function* run() {
        yield* Layer.build(layer);
        yield* waitFor(
          "the listener",
          Effect.promise(async () => {
            const answer = await raw(port, "/v1/iii").catch(() => {});
            return answer?.status === 404;
          })
        );
        yield* Effect.promise(async () => {
          await check(port, events, reached);
        });
      }).pipe(Effect.scoped)
    );
  } finally {
    for (const client of sockets.clients) {
      client.terminate();
    }
    sockets.close();
    proxy.closeAllConnections();
    proxy.close();
  }
};

test("the crossing stream finishes unchanged, then HTTP and upgrades stop before the proxy, including after restart", async () => {
  const state = memoryState();
  const calls: unknown[] = [];
  const observe: MemoryState = (id, payload) => {
    if (inScope(payload)) {
      calls.push(payload);
    }
    return state(id, payload);
  };
  await withDoor(observe, async (port, events, reached) => {
    const first = await raw(port, path, headers, "POST");
    assert.equal(first.status, 200);
    assert.equal(first.text, SSE.join(""));
    const refused = await raw(port, path, [`x-api-key: ${key}`], "POST");
    assert.equal(refused.status, 429);
    assert.equal(refused.text, '{"error":{"code":"cap_reached"}}');
    const delay = Number(refused.headers["retry-after"]);
    assert.ok(delay > 0 && delay <= 86_400);
    const upgrade = await raw(port, "/v1/responses", handshake);
    assert.equal(upgrade.status, 429);
    assert.equal(upgrade.text, refused.text);
    assert.ok(Number(upgrade.headers["retry-after"]) > 0);
    const before = calls.length;
    const reserved = await raw(port, "/v1/iii", headers);
    const reservedUpgrade = await raw(port, "/v1/iii/limits", handshake);
    assert.equal(reserved.status, 404);
    assert.equal(reservedUpgrade.status, 404);
    const uncapped = await raw(port, path, bearer(KEYS.wide), "POST");
    assert.equal(uncapped.status, 200);
    assert.equal(calls.length, before);
    assert.deepEqual(reached, ["POST", "POST"]);
    await Effect.runPromise(
      waitFor("the turn event", () =>
        events.some((event) => event.action === "gateway::turn")
      )
    );
    const reported = JSON.stringify([calls, events, refused, upgrade]);
    for (const privateValue of [key, cap.sha256, cap.label]) {
      assert.ok(!reported.includes(privateValue));
    }
  });
  await withDoor(state, async (port, _events, reached) => {
    const results = await Promise.all([
      raw(port, path, headers),
      raw(port, path, [`x-goog-api-key: ${key}`]),
      raw(port, path, [...bearer(KEYS.bad), `x-api-key: ${key}`]),
      raw(port, `${path}?key=${key}`),
      raw(port, `${path}?auth_token=${key}`),
    ]);
    assert.deepEqual(
      results.map(({ status }) => status),
      [429, 429, 429, 429, 429]
    );
    assert.deepEqual(reached, []);
  });
});

test("a state outage fails closed only for capped callers and leaves the reserved namespace alone", async () => {
  const state = memoryState();
  let reads = 0;
  const unavailable: MemoryState = (id, payload) => {
    if (inScope(payload)) {
      reads += 1;
      throw new Error("state unavailable");
    }
    return state(id, payload);
  };
  await withDoor(unavailable, async (port, _events, reached) => {
    const http = await raw(port, path, headers, "POST");
    const upgrade = await raw(port, "/v1/responses", handshake);
    for (const answer of [http, upgrade]) {
      assert.equal(answer.status, 503);
      assert.equal(answer.headers["retry-after"], "10");
      assert.equal(answer.text, '{"error":{"code":"cap_unavailable"}}');
    }
    const reserved = await raw(port, "/v1/iii/limits", headers, "POST");
    assert.equal(reserved.status, 405);
    const uncapped = await raw(port, path, bearer(KEYS.wide), "POST");
    assert.equal(uncapped.status, 200);
    assert.equal(reads, 2);
    assert.deepEqual(reached, ["POST"]);
  });
});

const expectStatus = (status: number) => async (port: number) => {
  const result = await raw(port, path, headers, "POST");
  assert.equal(result.status, status);
};

test("an open socket relays past the cap and spends one request on close", async () => {
  const state = memoryState();
  const requests = { ...identity, requests: 1 };
  await withDoor(
    state,
    async (port, events, reached) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/responses`, {
        headers: { "x-api-key": key },
      });
      try {
        await once(ws, "open");
        const crossing = await raw(port, path, headers, "POST");
        assert.equal(crossing.status, 200);
        const refused = await raw(port, "/v1/responses", handshake);
        assert.equal(refused.status, 429);
        const reply = once(ws, "message");
        const data = Buffer.from("still open");
        ws.send(data);
        const received: unknown[] = await reply;
        assert.deepEqual(received[0], data);
        ws.close();
        await once(ws, "close");
        await Effect.runPromise(
          waitFor(
            "both turns",
            () =>
              events.filter((event) => event.action === "gateway::turn")
                .length === 2
          )
        );
        assert.deepEqual(reached, ["upgrade", "POST"]);
      } finally {
        ws.terminate();
      }
    },
    [requests]
  );
  await withDoor(state, expectStatus(429), [{ ...identity, requests: 2 }]);
  await withDoor(state, expectStatus(429), [{ ...identity, tokens: 1000 }]);
  await withDoor(state, expectStatus(200), [{ ...identity, requests: 3 }]);
});
