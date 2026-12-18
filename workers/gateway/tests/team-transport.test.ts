import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";

import { Effect, Schema } from "effect";
import { test } from "vitest";
import { WebSocket } from "ws";

import { bodyLimit } from "../src/team/request.ts";
import { teamDoor } from "../src/team/transport.ts";
import type { DoorOptions, Refusal } from "../src/team/transport.ts";

const create = (model: string) =>
  JSON.stringify({ type: "response.create", model });
const checkStatus = async (status: number, url: string, init?: RequestInit) => {
  const response = await fetch(url, init);
  assert.equal(response.status, status);
};
// Frames can arrive in one tick, so read them from a queue, never with once().
const inbox = (ws: WebSocket) => {
  const queued: string[] = [];
  const waiting: ((frame: string) => void)[] = [];
  ws.on("message", (data, binary) => {
    assert.equal(binary, false);
    assert.ok(Buffer.isBuffer(data));
    const frame = data.toString("utf-8");
    const next = waiting.shift();
    if (next) {
      next(frame);
      return;
    }
    queued.push(frame);
  });
  return {
    pending: () => queued.length,
    next: async () => {
      const frame = queued.shift();
      if (frame !== undefined) {
        return frame;
      }
      const { promise, resolve } = Promise.withResolvers<string>();
      waiting.push(resolve);
      return await promise;
    },
  };
};
interface Settling {
  readonly published: PromiseWithResolvers<undefined>;
  readonly settled: PromiseWithResolvers<undefined>;
  readonly ending?: string;
  readonly refusal?: Refusal;
}
const listen = async (expireAfterAuth = false, settling?: Settling) => {
  const key = randomUUID();
  const seen: string[] = [];
  const routed: string[] = [];
  let valid = true;
  const route: DoorOptions["access"] = async (req, res) => {
    routed.push(req.url ?? "");
    res.end();
    await once(res, "finish");
  };
  const recheck = async () => {
    await Effect.runPromise(
      valid ? Effect.void : Effect.fail({ _tag: "Revoked" })
    );
  };
  const door = teamDoor({
    access: route,
    authorize: async (received) => {
      assert.equal(received, key);
      await recheck();
      valid = !expireAfterAuth;
      return {
        discover: async () => {
          await recheck();
          return [{ provider: "lab", model: "canonical" }];
        },
        dispatch: async (request, out): Promise<Refusal | undefined> => {
          seen.push(Buffer.from(request.body("canonical")).toString());
          if (request.model === "disabled") {
            return { code: "model_unavailable", status: 404 };
          }
          if (out.sendEvent) {
            out.sendEvent(JSON.stringify({ type: "response.created" }));
            out.sendEvent(
              settling?.ending ?? JSON.stringify({ type: "response.completed" })
            );
            settling?.published.resolve(undefined);
            await settling?.settled.promise;
            return settling?.refusal;
          }
          await out.write(Buffer.from("data: ok\n\n"), true);

          return undefined;
        },
        recheck,
      };
    },
    console: route,
    health: async () => {
      await recheck();
      return true;
    },
    totalMs: 60_000,
  });
  door.server.listen(0, "127.0.0.1");
  await once(door.server, "listening");
  const address = door.server.address();
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(address);
  const host = `127.0.0.1:${port}`;
  return {
    ...door,
    key,
    routed,
    seen,
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    http: `http://${host}`,
    revoke: () => {
      valid = false;
    },
    ws: `ws://${host}/v1/responses`,
  };
};

test("team routes authenticate before discovery and dispatch and rebuild the provider body", async () => {
  const d = await listen();
  try {
    const list = `${d.http}/v1/models`;
    await checkStatus(401, list);
    await checkStatus(401, list, {
      headers: { ...d.headers, "x-api-key": "different" },
    });
    const models = await fetch(list, { headers: d.headers });
    assert.deepEqual(await models.json(), {
      object: "list",
      data: [{ id: "canonical", object: "model", owned_by: "lab" }],
    });
    const privateValue = randomUUID();
    await Promise.all(
      ["/v1/responses", "/v1/messages", "/v1/chat/completions"].map(
        async (path) => {
          const init = {
            method: "POST",
            headers: {
              ...d.headers,
              "x-team": privateValue,
              "x-api-key": d.key,
            },
            body: JSON.stringify({
              model: "alias",
              user: privateValue,
              metadata: { team: privateValue },
              prompt_cache_key: privateValue,
              stream: true,
            }),
          };
          const answer = await fetch(d.http + path, init);
          assert.equal(await answer.text(), "data: ok\n\n");
          assert.equal(answer.headers.get("cache-control"), "no-store");
          assert.equal(answer.headers.get("content-type"), "text/event-stream");
          await checkStatus(404, `${d.http + path}?key=other`, init);
          await checkStatus(401, d.http + path, {
            ...init,
            headers: { "content-type": "application/json" },
          });
        }
      )
    );
    assert.equal(d.seen.length, 3);
    for (const body of d.seen) {
      assert.ok(body.includes('"model":"canonical"'));
      assert.ok(!body.includes(privateValue));
      assert.ok(!body.includes(d.key));
    }
    assert.equal(d.routed.length, 0);
  } finally {
    d.close();
  }
});

test("rejects shared provider references, hosted tools, and unrecognized routes", async () => {
  const d = await listen();
  try {
    await Promise.all(
      [
        { store: true },
        { previous_response_id: "other" },
        { input: [{ type: "item_reference", id: "other" }] },
        { tools: [{ type: "file_search" }] },
        { messages: [{ content: [{ file_id: "other" }] }] },
      ].map(async (args) => {
        const response = await fetch(`${d.http}/v1/responses`, {
          method: "POST",
          headers: d.headers,
          body: JSON.stringify({ model: "alias", ...args }),
        });
        assert.equal(response.status, 400);
      })
    );
    await Promise.all(
      [
        "/v1/tunnel",
        "/v1/models/other",
        "/v1/responses/other",
        "/internal/verify",
        "/v0/management",
      ].map(async (path) => {
        await checkStatus(404, d.http + path, { headers: d.headers });
      })
    );
    assert.deepEqual(d.seen, []);
    assert.deepEqual(d.routed, []);
    d.revoke();
    const res = await fetch(`${d.http}/v1/models`, { headers: d.headers });
    assert.equal(res.status, 401);
    const body = await res.text();
    assert.ok(!body.includes(d.key));
  } finally {
    d.close();
  }
});

test("WebSocket upgrade authenticates, then rechecks each create and revokes an open socket", async () => {
  const d = await listen();
  try {
    const refused = new WebSocket(d.ws);
    const errorArgs: unknown[] = await once(refused, "error");
    assert.match(String(errorArgs[0]), /401/u);
    const ws = new WebSocket(d.ws, { headers: d.headers });
    const frames = inbox(ws);
    await once(ws, "open");

    ws.send(create("alias"));
    assert.equal(await frames.next(), '{"type":"response.created"}');
    assert.equal(await frames.next(), '{"type":"response.completed"}');
    assert.equal(d.seen.length, 1);
    assert.ok(d.seen[0]?.includes('"stream":true') === true);
    ws.send(create("disabled"));
    assert.match(await frames.next(), /model_unavailable/u);
    d.revoke();
    ws.send(create("alias"));
    await once(ws, "close");
    assert.equal(d.seen.length, 2);
  } finally {
    d.close();
  }
});

test("HTTP authorization is rechecked after reading the body", async () => {
  const d = await listen(true);
  try {
    await checkStatus(401, `${d.http}/v1/responses`, {
      method: "POST",
      headers: d.headers,
      body: JSON.stringify({ model: "alias" }),
    });
    assert.deepEqual(d.seen, []);
  } finally {
    d.close();
  }
});

test.each([
  JSON.stringify({ type: "response.completed" }),
  // The same event, its type spelled with a JSON escape.
  '{"type":"response\\u002ecompleted"}',
])(
  "a WebSocket turn ends only once it has settled, so the next create can follow at once (%s)",
  async (ending) => {
    const settling = {
      ending,
      published: Promise.withResolvers<undefined>(),
      settled: Promise.withResolvers<undefined>(),
    };
    const d = await listen(false, settling);
    try {
      const ws = new WebSocket(d.ws, { headers: d.headers });
      const frames = inbox(ws);
      await once(ws, "open");
      ws.send(create("alias"));
      await settling.published.promise;
      // The pong follows every frame the door wrote before the ping arrived.
      ws.ping();
      await once(ws, "pong");
      assert.equal(await frames.next(), '{"type":"response.created"}');
      assert.equal(frames.pending(), 0);
      settling.settled.resolve(undefined);
      assert.equal(await frames.next(), ending);
      ws.send(create("alias"));
      assert.equal(await frames.next(), '{"type":"response.created"}');
      assert.equal(await frames.next(), ending);
      assert.equal(d.seen.length, 2);
      assert.equal(ws.readyState, ws.OPEN);
      ws.close();
    } finally {
      d.close();
    }
  }
);

test("a create sent before the turn has ended still closes the socket", async () => {
  const settling = {
    published: Promise.withResolvers<undefined>(),
    settled: Promise.withResolvers<undefined>(),
  };
  const d = await listen(false, settling);
  try {
    const ws = new WebSocket(d.ws, { headers: d.headers });
    await once(ws, "open");
    ws.send(create("alias"));
    await settling.published.promise;
    ws.send(create("alias"));
    await once(ws, "close");
    settling.settled.resolve(undefined);
    assert.equal(d.seen.length, 1);
  } finally {
    d.close();
  }
});

// The turn ends after `before` runs; the socket must close with only the
// streamed event delivered.
const withheld = async (
  settling: Settling,
  before: (door: Awaited<ReturnType<typeof listen>>) => void
) => {
  const d = await listen(false, settling);
  try {
    const ws = new WebSocket(d.ws, { headers: d.headers });
    const frames = inbox(ws);
    await once(ws, "open");
    ws.send(create("alias"));
    await settling.published.promise;
    before(d);
    const closed = once(ws, "close");
    settling.settled.resolve(undefined);
    await closed;
    assert.equal(await frames.next(), '{"type":"response.created"}');
    assert.equal(frames.pending(), 0);
  } finally {
    d.close();
  }
};
const turnSettling = () => ({
  published: Promise.withResolvers<undefined>(),
  settled: Promise.withResolvers<undefined>(),
});

test("a turn's ending is not published once its authorization has ended", async () => {
  await withheld(turnSettling(), (d) => {
    d.revoke();
  });
});

test("an ending and a refusal together stay within the held-byte limit", async () => {
  await withheld(
    {
      ...turnSettling(),
      ending: JSON.stringify({
        type: "response.completed",
        padding: "x".repeat(bodyLimit - 64),
      }),
      refusal: { code: "upstream_failed", status: 502 },
    },
    () => {}
  );
});
