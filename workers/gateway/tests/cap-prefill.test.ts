import assert from "node:assert/strict";
import { once } from "node:events";
import type { ServerResponse } from "node:http";
import { request } from "node:http";

import { Effect } from "effect";
import { memoryState, waitFor } from "iii-effect";
import { test } from "vitest";

import { identity, key, withDoor } from "./cap-door-fixture.ts";
import { responseOf } from "./relay-fixtures.ts";

test("cancelling after the proxy received the body but before headers charges the prompt and reasoning", async () => {
  const received = Promise.withResolvers<undefined>();
  const body = JSON.stringify({
    model: "private-request-model",
    input: "prefill",
    stream: true,
    max_reasoning_tokens: 42,
  });
  await withDoor(
    memoryState(),
    async (port, events) => {
      const req = request({
        host: "127.0.0.1",
        port,
        path: "/v1/responses",
        method: "POST",
        headers: { "x-api-key": key },
      });
      req.on("error", () => {});
      req.end(body);
      await received.promise;
      req.destroy();
      await Effect.runPromise(
        waitFor("cancel recorded", () =>
          events.some((event) => event.action === "gateway::turn")
        )
      );
      const record = events.find((event) => event.action === "gateway::turn");
      assert.partialDeepStrictEqual(record, {
        gateway: {
          turn: {
            outcome: "client-gone",
            streamed: false,
            upstreamSent: true,
            estimateReason: "client_cancelled",
            usageEstimated: true,
            chargedInput: Buffer.byteLength(body),
            chargedOutput: 42,
            estimatedUsd: (Buffer.byteLength(body) + 84) / 1e6,
          },
        },
      });
    },
    [{ ...identity, tokens: 500 }],
    (req) => {
      req.once("end", () => {
        received.resolve(undefined);
      });
      req.resume();
    }
  );
});

test("a proxy cutting a non-streamed 200 body after headers charges the bounds", async () => {
  const upstream = Promise.withResolvers<ServerResponse>();
  await withDoor(
    memoryState(),
    async (port, events) => {
      const req = request({
        host: "127.0.0.1",
        port,
        path: "/v1/responses",
        method: "POST",
        headers: { "x-api-key": key },
      });
      req.end(JSON.stringify({ model: "private-request-model" }));
      const res = await responseOf(req);
      assert.equal(res.statusCode, 200);
      res.on("error", () => {});
      await once(res, "data");
      const proxy = await upstream.promise;
      proxy.destroy();
      await Effect.runPromise(
        waitFor("interrupted turn", () =>
          events.some((event) => event.action === "gateway::turn")
        )
      );
      const record = events.find((event) => event.action === "gateway::turn");
      assert.partialDeepStrictEqual(record, {
        gateway: {
          turn: {
            status: 200,
            streamed: false,
            upstreamSent: true,
            outcome: "upstream-failed",
            estimateReason: "usage_unreadable",
            chargedInput: 500,
            chargedOutput: 12,
          },
        },
      });
    },
    [{ ...identity, tokens: 500 }],
    (req, res) => {
      req.resume();
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"model":');
      upstream.resolve(res);
    }
  );
});
