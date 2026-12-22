import assert from "node:assert/strict";
import { once } from "node:events";
import type { ServerResponse } from "node:http";
import { gzipSync } from "node:zlib";

import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";
import { memoryState } from "iii-effect";
import { test } from "vitest";
import { WebSocket } from "ws";

import { Turn } from "../src/turn-contract.ts";
import { identity, key, withDoor } from "./cap-door-fixture.ts";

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
