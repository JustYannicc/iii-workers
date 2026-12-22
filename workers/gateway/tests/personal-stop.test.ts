import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import { connect } from "node:net";
import type { Socket } from "node:net";
import { gzipSync } from "node:zlib";

import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";
import { memoryState, testLayer } from "iii-effect";
import { test } from "vitest";
import { WebSocket } from "ws";

import { capSummary } from "../src/cap-state.ts";
import { personalDrain, wasInterrupted } from "../src/personal-drain.ts";
import { Turn } from "../src/turn-contract.ts";
import { identity, key, withDoor } from "./cap-door-fixture.ts";
import { listenOn } from "./door-fixture.ts";

const facts = Schema.decodeUnknownSync(
  Schema.Struct({ gateway: Schema.Struct({ turn: Turn }) })
);
const endpoint = (port: number) => `http://127.0.0.1:${port}/v1/responses`;

test("shutdown records the cut streams and socket with only the usage received", async () => {
  const events = await withDoor(
    memoryState(),
    async (port) => {
      const client = new WebSocket(`ws://127.0.0.1:${port}/v1/responses`);
      await once(client, "open");
      await Promise.all(
        ["observed", "unknown", "capped"].map(async (route) => {
          const response = await fetch(`${endpoint(port)}?${route}`, {
            method: "POST",
            body: '{"model":"private-request-model"}',
            headers: route === "capped" ? { "x-api-key": key } : {},
          });
          assert.equal(response.status, 200);
          response.text().catch(() => {});
        })
      );
    },
    [{ ...identity, requests: 2 }],
    (req, res) => {
      req.resume();
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        req.url === "/v1/responses?observed"
          ? 'data: {"usage":{"input_tokens":7,"output_tokens":2}}\n\n'
          : "data: {}\n\n"
      );
    }
  );
  const turns = events.map((event) => facts(event).gateway.turn);
  assert.equal(turns.length, 4);
  assert.equal(turns.filter((turn) => turn.websocket).length, 1);
  assert.deepEqual(
    turns.flatMap((turn) => turn.tokens ?? []),
    [{ input: 7, output: 2 }]
  );
  for (const turn of turns) {
    assert.equal(turn.outcome, "interrupted");
    assert.equal(turn.usageUnknown, turn.tokens ? undefined : true);
    assert.equal(turn.usageEstimated, undefined);
  }
});

test("shutdown waits for the last compressed answers to hand over their records together", async () => {
  const replies: ServerResponse[] = [];
  const events = await withDoor(
    memoryState(),
    async (port) => {
      const responses = await Promise.all(
        Array.from({ length: 6 }, async () => await fetch(endpoint(port)))
      );
      setImmediate(() => {
        for (const [index, reply] of replies.entries()) {
          reply.end(
            gzipSync(JSON.stringify({ usage: { input_tokens: index + 1 } }))
          );
        }
      });
      for (const response of responses) {
        response.text().catch(() => {});
      }
    },
    [],
    (_req, res) => {
      replies.push(res);
      res.writeHead(200, {
        "content-encoding": "gzip",
        "content-type": "application/json",
      });
      res.flushHeaders();
    }
  );
  const turns = events.map((event) => facts(event).gateway.turn);
  assert.deepEqual(
    turns.map((turn) => turn.tokens?.input ?? -1).toSorted((a, b) => a - b),
    [1, 2, 3, 4, 5, 6]
  );
  assert.ok(turns.every((turn) => turn.outcome === "completed"));
});

test("a stuck price lookup cannot hold shutdown or swallow a completed turn", async () => {
  const pricing = Promise.withResolvers<undefined>();
  let start = 0;
  const events = await withDoor(
    memoryState(),
    async (port) => {
      const response = await fetch(endpoint(port), {
        method: "POST",
        headers: { "x-api-key": key },
        body: '{"model":"private-request-model"}',
      });
      assert.equal(response.status, 200);
      await response.text();
      await pricing.promise;
      start = performance.now();
    },
    [{ ...identity, requests: 2 }],
    (req, res) => {
      req.resume();
      res.end('{"usage":{"input_tokens":11,"output_tokens":0}}');
    },
    HttpClient.make(() => {
      pricing.resolve(undefined);
      return Effect.never;
    })
  );
  assert.ok(performance.now() - start < 2500);
  assert.equal(events.length, 1);
  assert.partialDeepStrictEqual(facts(events[0]).gateway.turn, {
    outcome: "completed",
    tokens: { input: 11, output: 0 },
  });
});

test.each([
  { error: false, tokens: 13, reason: "client_cancelled" },
  { error: true, tokens: 512, reason: "usage_unreadable" },
])(
  "a cut keeps the cap charge separate from reported usage (prior error $error)",
  async ({ error, tokens, reason }) => {
    const state = memoryState();
    const cap = { ...identity, tokens: 20 };
    const events = await withDoor(
      state,
      async (port) => {
        const response = await fetch(endpoint(port), {
          method: "POST",
          headers: { "x-api-key": key },
          body: '{"model":"private-request-model","tools":[],"max_reasoning_tokens":3}',
        });
        assert.equal(response.status, 200);
        response.text().catch(() => {});
      },
      [cap],
      (req, res) => {
        req.resume();
        res.writeHead(200, { "content-type": "text/event-stream" });
        if (error) {
          res.write('data: {"type":"response.failed"}\n\n');
        }
        res.write(
          'data: {"usage":{"input_tokens":7}}\n\ndata: {"type":"response.output_text.delta","delta":"abc"}\n\n'
        );
      }
    );
    assert.equal(events.length, 1);
    const { turn } = facts(events[0]).gateway;
    assert.equal(turn.outcome, "interrupted");
    assert.deepEqual(turn.tokens, { input: 7 });
    assert.equal(turn.chargedOutput, undefined);
    const summary = await Effect.runPromise(
      capSummary(cap).pipe(Effect.provide(testLayer({ state })))
    );
    // Seven reported input tokens, three streamed bytes and the reasoning budget.
    // A prior provider error still charges the full context and output bound.
    assert.partialDeepStrictEqual(summary, {
      pending: 0,
      exhausted: error,
      estimated: { requests: 1, tokens, byReason: { [reason]: 1 } },
    });
  }
);

test("shutdown shortens the grace of a moved listener and waits for socket close handlers", async () => {
  const server = createServer((_req, res) => {
    res.writeHead(200);
    res.write("open");
  });
  const sockets = new Set<Socket>();
  let interrupted = false;
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => {
      sockets.delete(socket);
      interrupted = wasInterrupted(socket);
    });
  });
  const port = await listenOn(server);
  const client = connect(port, "127.0.0.1");
  try {
    client.write("GET / HTTP/1.1\r\nHost: door\r\n\r\n");
    await once(client, "data");
    const stop = personalDrain(server);
    const moved = stop(sockets, 60_000);
    await stop(sockets, 20);
    assert.ok(interrupted);
    assert.equal(sockets.size, 0);
    await moved;
  } finally {
    client.destroy();
    server.closeAllConnections();
    server.close();
  }
});
