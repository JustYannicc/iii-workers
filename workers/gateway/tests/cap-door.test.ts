import assert from "node:assert/strict";
import { once } from "node:events";

import { Effect, Schema } from "effect";
import { memoryState, waitFor } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { test } from "vitest";
import { WebSocket } from "ws";

import { CAP_SCOPE } from "../src/cap-state.ts";
import { cap, identity, key, withDoor } from "./cap-door-fixture.ts";
import { bearer, KEYS, raw } from "./limits-door-fixture.ts";
import { SSE } from "./relay-fixtures.ts";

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
        assert.equal(ws.extensions, "");
        assert.equal(crossing.status, 429);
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
            "the closed socket",
            () =>
              events.filter((event) => event.action === "gateway::turn")
                .length === 1
          )
        );
        assert.deepEqual(reached, ["upgrade"]);
        // The opaque socket did not identify its model.
        const turns = events.filter(
          (event) => event.action === "gateway::turn"
        );
        assert.partialDeepStrictEqual(turns.at(-1), {
          gateway: {
            turn: {
              websocket: true,
              usageEstimated: true,
              estimateReason: "socket_without_usage",
              chargedInput: null,
              chargedOutput: null,
              estimatedUsd: null,
            },
          },
        });
      } finally {
        ws.terminate();
      }
    },
    [requests]
  );
  await withDoor(state, expectStatus(429), [requests]);
  await withDoor(state, expectStatus(429), [
    { ...identity, tokens: 1_000_000 },
  ]);
  await withDoor(state, expectStatus(200), [{ ...identity, requests: 2 }]);
});

test("a capped HTTP turn without usage records the byte bound and model output limit and leaves the balance usable", async () => {
  const body = JSON.stringify({
    model: "private-request-model",
    input: "A café",
    max_output_tokens: 1,
  });
  const input = Buffer.byteLength(body);
  await withDoor(
    memoryState(),
    async (port, events, reached) => {
      const request = async () => {
        const response = await fetch(`http://127.0.0.1:${port}/v1/responses`, {
          method: "POST",
          headers: { "x-api-key": key, "content-encoding": "identity" },
          body,
        });
        await response.text();
        return response.status;
      };
      assert.equal(await request(), 200);
      await Effect.runPromise(
        waitFor("estimated turn", () =>
          events.some((event) => event.action === "gateway::turn")
        )
      );
      const first = events.find((event) => event.action === "gateway::turn");
      assert.partialDeepStrictEqual(first, {
        gateway: {
          turn: {
            usageEstimated: true,
            tokens: { input, output: 12 },
            estimateReason: "usage_unreadable",
            chargedInput: input,
            chargedOutput: 12,
            estimatedUsd: (input + 24) / 1e6,
          },
        },
      });
      assert.doesNotMatch(
        JSON.stringify(events),
        /private-request-model|café/u
      );
      assert.equal(await request(), 200);
      assert.equal(await request(), 429);
      assert.deepEqual(reached, ["POST", "POST"]);
    },
    [{ ...identity, tokens: 2 * (input + 12) }]
  );
});

test("ambiguous credential spellings are rejected at HTTP and upgrade without naming a key", async () => {
  await withDoor(memoryState(), async (port, _events, reached) => {
    const cases = [
      ["", `Authorization: Bearer ${key}\u00A0`],
      ["", `Authorization: Bearer ${key}\u0085`],
      ["", `Authorization: Bearer \u3000${key}`],
      ["", `x-api-key: ${key}\u00A0`],
      ["", `x-goog-api-key: ${key}\u0085`],
      ["", `Authorization: Bearer\t${key}`],
      ...["key", "auth_token"].flatMap((name) =>
        ["%zz", "a;b", "other"].map((first) => [
          `?${name}=${first}&${name}=${key}`,
          "",
        ])
      ),
      ["?key=%zz", ""],
      ["?auth_token=a;b", ""],
      [`?k%65y=other&key=${key}`, ""],
    ];
    await Promise.all(
      cases.flatMap(([query, line]) =>
        [[], handshake.slice(1)].map(async (extra) => {
          const result = await raw(
            port,
            `/v1/responses${query}`,
            line === undefined || line === "" ? extra : [line, ...extra]
          );
          assert.equal(result.status, 400);
          assert.equal(result.text, '{"error":{"code":"invalid_client_key"}}');
        })
      )
    );
    assert.deepEqual(reached, []);
  });
});

test("no caps leaves key handling and WebSocket extension negotiation with the proxy", async () => {
  await withDoor(
    memoryState(),
    async (port) => {
      const result = await raw(port, `${path}?key=a;b&key=b`);
      assert.equal(result.status, 200);
      const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/responses`);
      try {
        await once(ws, "open");
        assert.equal(ws.extensions, "permessage-deflate");
      } finally {
        ws.terminate();
      }
    },
    []
  );
});

test("shutdown while streaming waits for the cut turn to settle before a second listener starts", async () => {
  const state = memoryState();
  const limit = { ...identity, requests: 2 };
  await withDoor(
    state,
    async (port) => {
      const response = await fetch(
        `http://127.0.0.1:${port}/v1/responses?hold`,
        {
          method: "POST",
          headers: { "x-api-key": key },
          body: '{"model":"private-request-model","input":"text"}',
        }
      );
      assert.equal(response.status, 200);
      response.text().catch(() => {});
    },
    [limit]
  );
  await withDoor(state, expectStatus(200), [limit]);
  await withDoor(state, expectStatus(429), [limit]);
});
