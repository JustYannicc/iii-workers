import assert from "node:assert/strict";
import { once } from "node:events";

import { test } from "vitest";
import { WebSocket } from "ws";

import { inbox, listen } from "./team-door-fixture.ts";

const summary = { type: "summarize", instructions: "Only summarize" };
const messages = {
  model: "alias",
  messages: [{ role: "user", content: "hello" }],
  max_tokens: 32,
};
const error = {
  code: "compaction_unsupported",
  message: "Team requests do not support compaction.",
};

test.each([
  {
    path: "/v1/messages",
    fields: { ...messages, stream: false },
    compaction: summary,
  },
  {
    path: "/v1/messages",
    fields: { ...messages, stream: true },
    compaction: { type: "summarize" },
  },
  {
    path: "/v1/messages",
    fields: { ...messages, context_management: { edits: [] } },
    compaction: summary,
  },
  { path: "/v1/chat/completions", fields: messages, compaction: summary },
  {
    path: "/v1/responses",
    fields: { model: "alias", input: "hello" },
    compaction: summary,
  },
])(
  "team POST $path rejects compaction before dispatch ($fields)",
  async ({ path, fields, compaction }) => {
    const d = await listen();
    try {
      const body = JSON.stringify({ ...fields, compaction });
      const url = d.http + path;
      const anonymous = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      assert.equal(anonymous.status, 401);
      const response = await fetch(url, {
        method: "POST",
        headers: d.headers,
        body,
      });
      assert.equal(response.status, 400);
      assert.equal(response.headers.get("retry-after"), null);
      assert.deepEqual(await response.json(), { error });
      assert.deepEqual(d.turns, []);
    } finally {
      d.close();
    }
  }
);

test("only the last top-level compaction selects the operation", async () => {
  const d = await listen();
  try {
    const post = async (body: string) =>
      await fetch(`${d.http}/v1/messages`, {
        method: "POST",
        headers: d.headers,
        body,
      });
    const tools = [
      {
        name: "read",
        input_schema: {
          type: "object",
          properties: { compaction: { type: "string" } },
        },
      },
    ];
    const body = JSON.stringify({ ...messages, tools });
    const prefix = body.slice(0, -1);
    await Promise.all(
      [summary, {}, [], false, 0, ""].map(async (value) => {
        const response = await post(
          `${prefix},"compaction":null,"compac\\u0074ion":${JSON.stringify(value)}}`
        );
        assert.equal(response.status, 400);
        assert.deepEqual(await response.json(), { error });
      })
    );
    assert.deepEqual(d.turns, []);
    await Promise.all(
      [
        body,
        `${prefix},"compaction":null}`,
        `${prefix},"compaction":{"type":"summarize"},"compaction":null}`,
      ].map(async (input) => {
        const response = await post(input);
        assert.equal(response.status, 200);
        assert.equal(await response.text(), "data: ok\n\n");
      })
    );
    const expected = JSON.stringify({
      messages: messages.messages,
      max_tokens: 32,
      tools,
      model: "canonical",
    });
    assert.deepEqual(d.seen, [expected, expected, expected]);
  } finally {
    d.close();
  }
});

test.each([
  { expired: true, extra: {}, status: 401, code: "unauthorized" },
  {
    expired: false,
    extra: { generate: false },
    status: 400,
    code: "prepare_unsupported",
  },
  {
    expired: false,
    extra: { previous_response_id: "prior" },
    status: 400,
    code: "invalid_request",
  },
])(
  "compaction does not override $code",
  async ({ expired, extra, status, code }) => {
    const door = await listen(expired);
    try {
      const response = await fetch(`${door.http}/v1/responses`, {
        method: "POST",
        headers: door.headers,
        body: JSON.stringify({
          model: "alias",
          input: "hello",
          compaction: summary,
          ...extra,
        }),
      });
      assert.equal(response.status, status);
      const reply = await response.text();
      assert.ok(reply.includes(`"code":"${code}"`));
      assert.deepEqual(door.turns, []);
    } finally {
      door.close();
    }
  }
);

test("a WebSocket compaction gets one guarded error and the next full turn can run", async () => {
  const d = await listen();
  try {
    const ws = new WebSocket(d.ws, { headers: d.headers });
    const frames = inbox(ws);
    await once(ws, "open");
    const turn = { type: "response.create", model: "alias", input: "hello" };
    const compact = JSON.stringify({ ...turn, compaction: summary });
    ws.send(compact);
    assert.equal(
      await frames.next(),
      JSON.stringify({ type: "error", status: 400, error })
    );
    assert.deepEqual(d.turns, []);
    ws.send(JSON.stringify({ ...turn, compaction: null }));
    assert.equal(await frames.next(), '{"type":"response.created"}');
    assert.equal(await frames.next(), '{"type":"response.completed"}');
    assert.deepEqual(d.seen, [
      '{"input":"hello","store":false,"stream":true,"model":"canonical"}',
    ]);
    d.revoke();
    ws.send(compact);
    await once(ws, "close");
    assert.equal(frames.pending(), 0);
    assert.equal(d.turns.length, 1);
  } finally {
    d.close();
  }
});
