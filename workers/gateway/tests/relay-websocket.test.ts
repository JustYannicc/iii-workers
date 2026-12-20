import assert from "node:assert/strict";
import { once } from "node:events";

import { test, vi } from "vitest";

import { until } from "./relay-fixtures.ts";
import {
  created,
  createMessage,
  ending,
  relay,
  warmup,
} from "./responses-peer.ts";
import { sockets, key } from "./socket-fixture.ts";

const prompt = "synthetic private request";
const reply = "synthetic private answer";
const create = createMessage(prompt);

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

  await relay(client, upstream, warmup);
  await relay(upstream, client, created("resp_prewarm_1"));
  await relay(upstream, client, ending("resp_prewarm_1", 0, 0));
  await until("preparation recorded", () => preparations.length === 1);
  assert.equal(preparations[0]?.outcome, "completed");
  assert.equal(facts.length, 0);

  await relay(client, upstream, create);
  await relay(upstream, client, created("one"));
  assert.equal(facts.length, 0);
  await relay(upstream, client, ending("one", 30, 4, reply));
  await until("first turn recorded before close", () => facts.length === 1);
  await relay(client, upstream, createMessage(prompt, "one"));
  await relay(upstream, client, created("two"));
  await relay(upstream, client, ending("two", 13, 7, reply));

  await relay(client, upstream, create);
  await relay(upstream, client, created("dropped"));
  const closed: Promise<unknown[]> = once(client, "close");
  upstream.terminate();
  await closed;
  const retry = await open("normal");
  await relay(retry.client, retry.upstream, create);
  await relay(retry.upstream, retry.client, created("retry"));
  await relay(retry.upstream, retry.client, ending("retry", 29, 5));
  retry.client.close();
  await once(retry.upstream, "close");
  await until("four generating creates recorded", () => facts.length === 4);
  assert.deepEqual(
    facts.map((item) => [item.priority, item.outcome, item.model, item.tokens]),
    [
      [
        "high",
        "completed",
        "test-model",
        { input: 30, output: 4, cacheRead: 0 },
      ],
      [
        "high",
        "completed",
        "test-model",
        { input: 13, output: 7, cacheRead: 0 },
      ],
      ["high", "upstream-failed", undefined, undefined],
      [
        "normal",
        "completed",
        "test-model",
        { input: 29, output: 5, cacheRead: 0 },
      ],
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
  await relay(upstream, client, created("interrupted"));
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
  await relay(upstream, client, created("closed"));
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
    await relay(upstream, client, created("two"));
    vi.advanceTimersByTime(limit === "total" ? 1001 : 10_001);
    await closed;
    assert.deepEqual(
      facts.map((item) => item.outcome),
      ["completed", "timed-out"]
    );
  }
);
