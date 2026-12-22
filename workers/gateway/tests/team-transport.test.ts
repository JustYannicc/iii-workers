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
  // The upstream's ending; null sends none.
  readonly ending?: string | null;
  // An event the upstream sends after its ending.
  readonly after?: string;
  readonly refusal?: Refusal | undefined;
  // Dispatch rejects instead of settling.
  readonly rejects?: boolean;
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
          if (request.model === "restricted") {
            return { code: "forbidden", status: 403 };
          }
          if (request.model === "limited") {
            return { code: "rate_limited", status: 429 };
          }
          if (request.model === "disabled") {
            return { code: "model_unavailable", status: 404 };
          }
          if (out.sendEvent) {
            out.sendEvent(JSON.stringify({ type: "response.created" }));
            if (settling?.ending !== null) {
              out.sendEvent(
                settling?.ending ??
                  JSON.stringify({ type: "response.completed" })
              );
            }
            if (settling?.after !== undefined) {
              out.sendEvent(settling.after);
            }
            settling?.published.resolve(undefined);
            await settling?.settled.promise;
            if (settling?.rejects === true) {
              throw new Error("unsettled");
            }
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

const prepareError = {
  code: "prepare_unsupported",
  message: "Team requests do not support generate: false.",
};

test.each([
  { path: "/v1/responses", fields: { input: "hello", stream: false } },
  { path: "/v1/responses", fields: { input: "hello", stream: true } },
  {
    path: "/v1/chat/completions",
    fields: { messages: [{ role: "user", content: "hello" }] },
  },
  {
    path: "/v1/messages",
    fields: { messages: [{ role: "user", content: "hello" }], max_tokens: 32 },
  },
])(
  "team POST $path refuses preparation before dispatch ($fields)",
  async ({ path, fields }) => {
    const d = await listen();
    try {
      const url = d.http + path;
      const body = JSON.stringify({
        model: "alias",
        ...fields,
        prompt_cache_key: randomUUID(),
        generate: false,
      });
      await checkStatus(401, url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      const response = await fetch(url, {
        method: "POST",
        headers: d.headers,
        body,
      });
      assert.equal(response.status, 400);
      assert.equal(response.headers.get("retry-after"), null);
      assert.deepEqual(await response.json(), { error: prepareError });
      assert.deepEqual(d.seen, []);
    } finally {
      d.close();
    }
  }
);

test("a WebSocket preparation gets one error and the next full turn can run", async () => {
  const d = await listen();
  try {
    const ws = new WebSocket(d.ws, { headers: d.headers });
    const frames = inbox(ws);
    await once(ws, "open");
    const turn = { type: "response.create", model: "alias" };
    const error = JSON.stringify({
      type: "error",
      status: 400,
      error: prepareError,
    });
    ws.send(
      '{"type":"response.create","model":"alias","input":[],"gen\\u0065rate":false}'
    );
    assert.equal(await frames.next(), error);
    ws.send(JSON.stringify({ ...turn, input: "hello", generate: false }));
    assert.equal(await frames.next(), error);
    assert.deepEqual(d.seen, []);
    ws.send(JSON.stringify({ ...turn, input: "hello" }));
    assert.equal(await frames.next(), '{"type":"response.created"}');
    assert.equal(await frames.next(), '{"type":"response.completed"}');
    assert.deepEqual(d.seen, [
      '{"input":"hello","store":false,"stream":true,"model":"canonical"}',
    ]);
    d.revoke();
    ws.send(JSON.stringify({ ...turn, generate: false }));
    await once(ws, "close");
    assert.equal(frames.pending(), 0);
    assert.equal(d.seen.length, 1);
  } finally {
    d.close();
  }
});

test("a non-boolean generate is malformed and never dispatched", async () => {
  const d = await listen();
  try {
    await Promise.all(
      ["false", 0, null, {}, []].map(async (generate) => {
        const response = await fetch(`${d.http}/v1/responses`, {
          method: "POST",
          headers: d.headers,
          body: JSON.stringify({ model: "alias", generate }),
        });
        assert.equal(response.status, 400);
        assert.deepEqual(await response.json(), {
          error: { code: "invalid_request", message: "invalid_request" },
        });
      })
    );
    assert.deepEqual(d.seen, []);
  } finally {
    d.close();
  }
});

test("only the last top-level generate controls a team request", async () => {
  const d = await listen();
  try {
    const post = async (body: string) =>
      await fetch(`${d.http}/v1/responses`, {
        method: "POST",
        headers: d.headers,
        body,
      });
    const input = [
      {
        type: "function_call_output",
        call_id: "a",
        output: '{"generate":false}',
      },
    ];
    const tools = [
      {
        type: "function",
        name: "run",
        parameters: {
          type: "object",
          properties: { generate: { type: "boolean" } },
          examples: [{ generate: false }],
        },
      },
    ];
    const body = JSON.stringify({ model: "alias", input, tools });
    const prefix = body.slice(0, -1);
    const refused = await post(`${prefix},"generate":true,"generate":false}`);
    assert.equal(refused.status, 400);
    assert.deepEqual(await refused.json(), { error: prepareError });
    assert.deepEqual(d.seen, []);
    const sent = await Promise.all(
      [
        body,
        `${prefix},"generate":true}`,
        `${prefix},"generate":false,"generate":true}`,
      ].map(post)
    );
    for (const response of sent) {
      assert.equal(response.status, 200);
    }
    const expected = JSON.stringify({
      input,
      tools,
      store: false,
      model: "canonical",
    });
    assert.deepEqual(d.seen, [expected, expected, expected]);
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

test.each([{ model: "alias" }, { model: "alias", generate: false }])(
  "HTTP authorization is rechecked after reading the body (%j)",
  async (body) => {
    const d = await listen(true);
    try {
      await checkStatus(401, `${d.http}/v1/responses`, {
        method: "POST",
        headers: d.headers,
        body: JSON.stringify(body),
      });
      assert.deepEqual(d.seen, []);
    } finally {
      d.close();
    }
  }
);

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

// One ending per turn, whatever settled it, so a client never pins a second
// ending on the turn it starts next.
const endingOf = async (settling: Settling) => {
  const d = await listen(false, settling);
  try {
    const ws = new WebSocket(d.ws, { headers: d.headers });
    const frames = inbox(ws);
    await once(ws, "open");
    ws.send(create("alias"));
    settling.settled.resolve(undefined);
    assert.equal(await frames.next(), '{"type":"response.created"}');
    const ending = await frames.next();
    // The pong follows every frame the door wrote: no second ending is due.
    ws.ping();
    await once(ws, "pong");
    assert.equal(frames.pending(), 0);
    assert.equal(ws.readyState, ws.OPEN);
    ws.close();
    return ending;
  } finally {
    d.close();
  }
};
const completed = JSON.stringify({ type: "response.completed" });
const failed = JSON.stringify({ type: "response.failed" });
const upstreamFailed: Refusal = { code: "upstream_failed", status: 502 };
// A refusal of its own, which a malformed turn must not report.
const capacity: Refusal = { code: "capacity", status: 429 };

test.each([failed, JSON.stringify({ type: "response.incomplete" })])(
  "an upstream failure ending stands alone even when dispatch also refuses (%s)",
  async (ending) => {
    assert.equal(
      await endingOf({ ...turnSettling(), ending, refusal: upstreamFailed }),
      ending
    );
  }
);

test("a completed turn whose attempt then fails ends with that failure, not the success", async () => {
  const ending = await endingOf({
    ...turnSettling(),
    ending: completed,
    refusal: capacity,
  });
  assert.match(ending, /"type":"error"/u);
  assert.match(ending, /"status":429/u);
  assert.match(ending, /"code":"capacity"/u);
});

// Nothing follows a turn's ending: anything after it makes the answer
// malformed, and the turn ends with one error in place of its ending.
test.each([
  [
    completed,
    JSON.stringify({ type: "response.output_text.delta", delta: "x" }),
  ],
  [completed, completed],
  [completed, failed],
  [failed, completed],
  [
    JSON.stringify({ type: "response.incomplete" }),
    JSON.stringify({ usage: { input_tokens: 1 } }),
  ],
])(
  "anything after an ending leaves one error and nothing after it (%s, then %s)",
  async (ending, after) => {
    const sent = await Promise.all(
      [upstreamFailed, undefined, capacity].map(
        async (refusal) =>
          await endingOf({ ...turnSettling(), ending, after, refusal })
      )
    );
    for (const one of sent) {
      assert.match(one, /"type":"error"/u);
      assert.match(one, /upstream_failed/u);
    }
  }
);

test("a dropped success frees its held bytes for the failure that replaces it", async () => {
  const ending = await endingOf({
    ...turnSettling(),
    ending: JSON.stringify({
      type: "response.completed",
      padding: "x".repeat(bodyLimit - 64),
    }),
    refusal: upstreamFailed,
  });
  assert.match(ending, /"type":"error"/u);
  assert.match(ending, /upstream_failed/u);
});

test("a turn that ends without any ending, refused or not, still ends with one error", async () => {
  const sent = await Promise.all(
    [upstreamFailed, undefined].map(
      async (refusal) =>
        await endingOf({ ...turnSettling(), ending: null, refusal })
    )
  );
  for (const one of sent) {
    assert.match(one, /"type":"error"/u);
    assert.match(one, /upstream_failed/u);
  }
});

test("a turn whose dispatch rejects publishes no ending and closes the socket", async () => {
  await withheld({ ...turnSettling(), rejects: true }, () => {
    // Nothing else happens: the rejection alone closes the socket.
  });
});

test("dispatch can return a forbidden or rate-limited Access refusal to the caller", async ({
  onTestFinished,
}) => {
  const door = await listen();
  onTestFinished(door.close);
  await Promise.all(
    (
      [
        ["restricted", 403, "forbidden"],
        ["limited", 429, "rate_limited"],
      ] as const
    ).map(async ([model, status, code]) => {
      const response = await fetch(`${door.http}/v1/responses`, {
        method: "POST",
        headers: door.headers,
        body: JSON.stringify({ model }),
      });
      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), {
        error: { code, message: code },
      });
    })
  );
});
