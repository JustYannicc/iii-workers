import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Schema } from "effect";
import { memoryState, waitFor } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { test } from "vitest";
import { WebSocket } from "ws";

import { capDoor } from "../src/cap-door.ts";
import { CAP_SCOPE } from "../src/cap-state.ts";
import { cap, identity, key, withDoor } from "./cap-door-fixture.ts";
import { doorBeside, listenOn } from "./door-fixture.ts";
import type { Answer } from "./limits-door-fixture.ts";
import { bearer, KEYS, raw } from "./limits-door-fixture.ts";
import { SSE } from "./relay-fixtures.ts";

const headers = bearer(key);
const path = "/v1/messages";
const post = async (
  port: number,
  fields: readonly string[] = headers,
  route = path
) => await raw(port, route, fields, "POST", '{"model":"example"}');
const handshake = [
  ...headers,
  "Connection: Upgrade",
  "Upgrade: websocket",
  "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
  "Sec-WebSocket-Version: 13",
];
const inScope = Schema.is(Schema.Struct({ scope: Schema.Literal(CAP_SCOPE) }));

const expectUnsupported = (answer: Answer) => {
  assert.equal(answer.status, 403);
  assert.equal(answer.headers["retry-after"], undefined);
  assert.deepEqual(JSON.parse(answer.text), {
    error: {
      code: "cap_websocket_unsupported",
      message:
        "This key has a spending cap; the door cannot count WebSocket turns yet. Use HTTP streaming.",
    },
  });
};

test("the crossing stream finishes unchanged, then HTTP stops before the proxy, including after restart", async () => {
  const state = memoryState();
  const calls: unknown[] = [];
  const observe: MemoryState = (id, payload) => {
    if (inScope(payload)) {
      calls.push(payload);
    }
    return state(id, payload);
  };
  await withDoor(observe, async (port, events, reached) => {
    const first = await post(port);
    assert.equal(first.status, 200);
    assert.equal(first.text, SSE.join(""));
    const refused = await post(port, [`x-api-key: ${key}`]);
    assert.equal(refused.status, 429);
    assert.deepEqual(JSON.parse(refused.text), {
      type: "error",
      error: {
        type: "rate_limit_error",
        code: "cap_reached",
        message:
          "This key's tokens for today are used up. It works again at 00:00.",
      },
    });
    const delay = Number(refused.headers["retry-after"]);
    assert.ok(delay > 0 && delay <= 86_400);
    const upgrade = await raw(port, "/v1/responses", handshake);
    expectUnsupported(upgrade);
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
      post(port),
      post(port, [`x-goog-api-key: ${key}`]),
      post(port, [...bearer(KEYS.bad), `x-api-key: ${key}`]),
      post(port, [], `${path}?key=${key}`),
      post(port, [], `${path}?auth_token=${key}`),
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
    const http = await post(port);
    const upgrade = await raw(port, "/v1/responses", handshake);
    assert.equal(http.status, 503);
    assert.equal(http.headers["retry-after"], "10");
    assert.equal(http.text, '{"error":{"code":"cap_unavailable"}}');
    expectUnsupported(upgrade);
    const reserved = await raw(port, "/v1/iii/limits", headers, "POST");
    assert.equal(reserved.status, 405);
    const uncapped = await raw(port, path, bearer(KEYS.wide), "POST");
    assert.equal(uncapped.status, 200);
    // Startup recovery checks once, then admission retries the failed read.
    assert.equal(reads, 2);
    assert.deepEqual(reached, ["POST"]);
  });
});

const expectStatus = (status: number) => async (port: number) => {
  const result = await post(port);
  assert.equal(result.status, status);
};

test.each([{ requests: 1 }, { tokens: 20 }, { costUsd: 1 }])(
  "a %j cap refuses upgrades before proxy dispatch or charging a turn",
  async (limit) => {
    await withDoor(
      memoryState(),
      async (port, events, reached) => {
        expectUnsupported(await raw(port, "/v1/responses", handshake));
        assert.deepEqual(reached, []);
        assert.ok(!events.some((event) => event.action === "gateway::turn"));
        const stream = await post(port);
        assert.equal(stream.status, 200);
        assert.equal(stream.text, SSE.join(""));
        assert.deepEqual(reached, ["POST"]);
      },
      [{ ...identity, ...limit }]
    );
  }
);

test("an uncapped key can upgrade and exchange frames while another key has a cap", async () => {
  await withDoor(memoryState(), async (port, _events, reached) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/responses`, {
      headers: { "x-api-key": KEYS.wide },
    });
    try {
      await once(ws, "open");
      // The door terminates Responses sockets: no compression, JSON text frames only.
      assert.equal(ws.extensions, "");
      const reply = once(ws, "message");
      const data = Buffer.from('{"type":"still.open"}');
      ws.send(data.toString());
      const received: unknown[] = await reply;
      assert.deepEqual(received[0], data);
      assert.equal(received[1], false);
      assert.deepEqual(reached, ["upgrade"]);
    } finally {
      ws.terminate();
    }
  });
});

test("a live cap change takes effect on the same key's next upgrade", async () => {
  await Effect.runPromise(
    Effect.gen(function* live() {
      const gate = yield* capDoor(() =>
        assert.fail("a refused upgrade recorded a turn")
      );
      const listener = createServer();
      let dispatched = 0;
      listener.on("upgrade", (req, socket) => {
        gate.relay(req, socket, () => {
          dispatched += 1;
          socket.end("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
        });
      });
      const port = yield* Effect.promise(async () => await listenOn(listener));
      const upgrade = Effect.promise(
        async () => await raw(port, "/v1/responses", handshake)
      );
      try {
        assert.equal((yield* upgrade).status, 204);
        gate.configure([cap]);
        expectUnsupported(yield* upgrade);
        assert.equal(dispatched, 1);
        gate.configure([]);
        assert.equal((yield* upgrade).status, 204);
      } finally {
        listener.close();
      }
    }).pipe(Effect.scoped, Effect.provide(doorBeside(0, 0)))
  );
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
            estimateReason: "usage_unreadable",
            chargedInput: input,
            chargedOutput: 12,
            estimatedUsd: (input + 24) / 1e6,
          },
        },
      });
      assert.doesNotMatch(JSON.stringify(first), /"tokens":/u);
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

test.each([
  [{ requests: 0 }, "This key's requests for today are used up."],
  [{ costUsd: 0 }, "This key has reached its estimated cost limit for today."],
] as const)(
  "a %j refusal stays JSON when the caller asks for a stream",
  async (limit, why) => {
    await withDoor(
      memoryState(),
      async (port, _events, reached) => {
        const askStream = async (model: string) =>
          await raw(
            port,
            path,
            headers,
            "POST",
            JSON.stringify({ model, stream: true })
          );
        const denied = await askStream("unknown");
        assert.equal(denied.status, 403);
        assert.equal(denied.headers["content-type"], "application/json");
        assert.equal(denied.headers["retry-after"], undefined);
        assert.deepEqual(JSON.parse(denied.text), {
          type: "error",
          error: {
            type: "permission_error",
            code: "cap_not_allowed",
            message: "This model isn't on this key's list.",
          },
        });
        const result = await askStream("example");
        assert.equal(result.status, 429);
        assert.equal(result.headers["content-type"], "application/json");
        assert.ok(Number(result.headers["retry-after"]) > 0);
        assert.deepEqual(JSON.parse(result.text), {
          type: "error",
          error: {
            type: "rate_limit_error",
            code: "cap_reached",
            message: `${why} It works again at 00:00.`,
          },
        });
        assert.deepEqual(reached, []);
      },
      [{ ...identity, ...limit, timeZone: "Asia/Kathmandu" }]
    );
  }
);

test("no caps leaves key handling and WebSocket extension negotiation with the proxy", async () => {
  await withDoor(
    memoryState(),
    async (port) => {
      const result = await raw(port, `${path}?key=a;b&key=b`);
      assert.equal(result.status, 200);
      // Responses sockets end at the door; other model upgrades still relay byte for byte.
      const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/models`);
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
