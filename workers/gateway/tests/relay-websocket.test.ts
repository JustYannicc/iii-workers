import assert from "node:assert/strict";
import { once } from "node:events";
import type { IncomingMessage } from "node:http";

import { test, vi } from "vitest";
import type { TestContext } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import { setUp, until } from "./relay-fixtures.ts";

const key = "synthetic-client";
const prompt = "synthetic private request";
const reply = "synthetic private answer";
const create = JSON.stringify({
  type: "response.create",
  input: prompt,
  model: "requested",
});

const ending = (id: string, input: number, output: number) =>
  JSON.stringify({
    type: "response.completed",
    response: {
      id,
      model: "served",
      output: [{ text: reply }],
      usage: {
        input_tokens: input,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: output,
      },
    },
  });

const sockets = async (ctx: TestContext, totalMs?: number) => {
  const { proxy, doorPort, close, facts, preparations } = await setUp(
    () => {},
    totalMs
  );
  const server = new WebSocketServer({
    server: proxy,
    perMessageDeflate: true,
  });
  const clients: WebSocket[] = [];
  ctx.onTestFinished(() => {
    for (const ws of [...server.clients, ...clients]) {
      ws.terminate();
    }
    server.close();
    close();
  });
  const open = async (priority = "high") => {
    const peer = Promise.withResolvers<{
      ws: WebSocket;
      req: IncomingMessage;
    }>();
    server.once("connection", (ws, req) => {
      peer.resolve({ ws, req });
    });
    const client = new WebSocket(
      `ws://127.0.0.1:${doorPort}/v1/responses?version=test`,
      {
        headers: {
          authorization: `Bearer ${key}`,
          "session-id": "s-1",
          "x-codex-turn-state": "state",
          "x-signalbox-priority": priority,
          "x-signalbox-box": "Test-1.box",
          "x-other": "unlisted",
        },
      }
    );
    clients.push(client);
    await once(client, "open");
    const { ws: upstream, req } = await peer.promise;
    return { client, upstream, req };
  };
  return { facts, preparations, open };
};

const relay = async (from: WebSocket, to: WebSocket, data: string) => {
  const received: Promise<unknown[]> = once(to, "message");
  from.send(data);
  const [bytes, binary] = await received;
  assert.equal(binary, false);
  assert.ok(Buffer.isBuffer(bytes));
  assert.equal(bytes.toString(), data);
};

test("Codex prepares, generates, follows up on the same socket and retries on a fresh one after a drop", async (ctx) => {
  const { facts, preparations, open } = await sockets(ctx);
  const { client, upstream, req } = await open();
  assert.equal(client.extensions, "");
  assert.equal(upstream.extensions, "");
  assert.equal(req.headers["sec-websocket-extensions"], undefined);
  assert.equal(req.headers["session-id"], "s-1");
  assert.equal(req.headers.authorization, `Bearer ${key}`);
  assert.equal(req.headers["x-codex-turn-state"], "state");
  assert.equal(req.headers["x-signalbox-priority"], undefined);
  assert.equal(req.headers["x-signalbox-box"], undefined);
  assert.equal(req.headers["x-other"], undefined);
  assert.equal(req.url, "/v1/responses?version=test");

  await relay(client, upstream, '{"type":"response.create","generate":false}');
  await relay(upstream, client, ending("warm", 0, 0));
  await until("preparation recorded", () => preparations.length === 1);
  assert.equal(preparations[0]?.outcome, "completed");
  assert.equal(facts.length, 0);

  await relay(client, upstream, create);
  await relay(
    upstream,
    client,
    '{"type":"response.created","response":{"id":"one","model":"early","usage":{"input_tokens":999}}}'
  );
  await relay(
    upstream,
    client,
    JSON.stringify({ type: "response.output_text.delta", delta: reply })
  );
  assert.equal(facts.length, 0);
  await relay(upstream, client, ending("one", 30, 4));
  await until("first turn recorded before close", () => facts.length === 1);
  await relay(
    client,
    upstream,
    '{"type":"response.create","previous_response_id":"one","priority":"low"}'
  );
  await relay(upstream, client, ending("two", 13, 7));

  await relay(client, upstream, create);
  const closed: Promise<unknown[]> = once(client, "close");
  upstream.terminate();
  await closed;
  const retry = await open("normal");
  await relay(retry.client, retry.upstream, create);
  await relay(retry.upstream, retry.client, ending("retry", 29, 5));
  retry.client.close();
  await once(retry.upstream, "close");
  await until("four generating creates recorded", () => facts.length === 4);
  assert.deepEqual(
    facts.map((item) => [item.priority, item.outcome, item.model, item.tokens]),
    [
      ["high", "completed", "served", { input: 30, output: 4, cacheRead: 0 }],
      ["high", "completed", "served", { input: 13, output: 7, cacheRead: 0 }],
      ["high", "upstream-failed", undefined, undefined],
      ["normal", "completed", "served", { input: 29, output: 5, cacheRead: 0 }],
    ]
  );
  for (const fact of [...facts, ...preparations]) {
    assert.equal(fact.transport, "websocket");
    assert.equal(fact.websocket, true);
    assert.equal(fact.status, 101);
    assert.equal(fact.box, "Test-1.box");
    assert.match(fact.conversation, /^thread-[0-9a-f]{16}$/u);
    const text = JSON.stringify(fact);
    for (const value of [
      prompt,
      reply,
      key,
      "s-1",
      "previous_response_id",
      "version=test",
    ]) {
      assert.equal(text.includes(value), false);
    }
  }
});

test("interrupting a turn closes the upstream immediately", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(client, upstream, create);
  const closed = once(upstream, "close");
  client.close();
  await closed;
  await until("cancellation recorded", () => facts.length === 1);
  assert.equal(facts[0]?.outcome, "client-gone");
  assert.equal(facts[0]?.tokens, undefined);
});

test("the proxy closing cancels the client with its code", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(client, upstream, create);
  const closed: Promise<unknown[]> = once(client, "close");
  upstream.close(4012);
  const [code] = await closed;
  assert.equal(code, 4012);
  await until("failure recorded", () => facts.length === 1);
  assert.equal(facts[0]?.outcome, "upstream-failed");
});

test.for([
  Buffer.from(create),
  "{",
  "null",
  "{}",
  '{"type":" "}',
  '{"type":7}',
])(
  "unreadable message %# closes both sides without reaching the proxy",
  async (invalid, ctx) => {
    const { open, facts } = await sockets(ctx);
    const { client, upstream } = await open();
    let sent = false;
    upstream.on("message", () => {
      sent = true;
    });
    const both: Promise<[unknown[], unknown[]]> = Promise.all([
      once(client, "close"),
      once(upstream, "close"),
    ]);
    client.send(invalid);
    const [[code]] = await both;
    assert.equal(code, 1008);
    assert.equal(sent, false);
    assert.equal(facts.length, 0);
  }
);

test.for(["response.failed", "response.incomplete", "error"])(
  "%s settles a turn exactly once with its own usage",
  async (type, ctx) => {
    const { open, facts } = await sockets(ctx);
    const { client, upstream } = await open();
    await relay(client, upstream, '{"type":"session.update"}');

    await relay(client, upstream, create);
    await relay(
      upstream,
      client,
      JSON.stringify({
        type,
        response: { model: "example", usage: { output_tokens: 3 } },
      })
    );
    await relay(upstream, client, ending("extra", 99, 99));
    client.close();
    await once(upstream, "close");
    await until("each terminal event counted once", () => facts.length === 1);
    for (const fact of facts) {
      assert.equal(fact.outcome, "upstream-failed");
      assert.deepEqual(fact.tokens, { output: 3 });
    }
  }
);

test("an ending belongs to its response, even when a named stream finishes first", async (ctx) => {
  const { open, facts, preparations } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(client, upstream, create);
  await relay(
    upstream,
    client,
    '{"type":"response.created","response":{"id":"current"}}'
  );
  await relay(
    client,
    upstream,
    '{"type":"response.create","stream_id":"other","generate":false}'
  );
  await relay(
    upstream,
    client,
    '{"type":"response.completed","stream_id":"other"}'
  );
  await relay(upstream, client, ending("stale", 50, 50));
  await relay(upstream, client, ending("current", 10, 2));
  await until(
    "both responses ended",
    () => facts.length + preparations.length === 2
  );
  assert.equal(preparations.length, 1);
  assert.deepEqual(facts[0]?.tokens, { input: 10, output: 2, cacheRead: 0 });
});

test.for(["idle", "total"])(
  "the %s limit applies across turns on a reused socket",
  async (limit, ctx) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    ctx.onTestFinished(() => {
      vi.useRealTimers();
    });
    const { open, facts } = await sockets(
      ctx,
      limit === "total" ? 12_000 : 60_000
    );
    const { client, upstream } = await open();
    await relay(client, upstream, create);
    await relay(upstream, client, ending("one", 1, 1));
    vi.advanceTimersByTime(9000);
    await relay(client, upstream, create);
    const closed = Promise.all([
      once(client, "close"),
      once(upstream, "close"),
    ]);
    vi.advanceTimersByTime(2000);
    await relay(upstream, client, '{"type":"response.in_progress"}');
    vi.advanceTimersByTime(limit === "total" ? 1001 : 10_001);
    await closed;
    assert.deepEqual(
      facts.map((item) => item.outcome),
      ["completed", "timed-out"]
    );
  }
);
