import assert from "node:assert/strict";
import { once } from "node:events";

import { test } from "vitest";

import {
  created,
  createMessage,
  ending,
  relay,
  warmup,
} from "./responses-peer.ts";
import { sockets } from "./socket-fixture.ts";

test("a steered successor cannot take a queued preparation", async (ctx) => {
  const { open, facts, preparations } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(client, upstream, createMessage("first"));
  await relay(upstream, client, created("first"));
  await relay(
    client,
    upstream,
    '{"type":"response.steer","previous_response_id":"first","input":"steer"}'
  );
  await relay(
    upstream,
    client,
    '{"type":"response.steer.accepted","steer":{"previous_response_id":"first"}}'
  );
  await relay(client, upstream, warmup);
  await relay(upstream, client, ending("first", 12, 4));
  await relay(upstream, client, created("automatic"));
  await relay(upstream, client, ending("automatic", 98, 20));
  await relay(upstream, client, created("native"));
  await relay(upstream, client, ending("native", 7, 0));
  assert.deepEqual(
    facts.map((f) => f.tokens?.input),
    [12, 98]
  );
  assert.deepEqual(
    preparations.map((f) => f.tokens?.input),
    [7]
  );
});

test("only a measured replay after an unmeasured disconnect contributes usage", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const first = await open();
  await relay(first.upstream, first.client, created("replay"));
  const closed = once(first.upstream, "close");
  first.client.close();
  await closed;
  const next = await open();
  await relay(next.upstream, next.client, ending("replay", 100, 50));
  await relay(next.upstream, next.client, ending("replay", 100, 50));
  assert.deepEqual(
    facts.map((f) => f.tokens?.output),
    [undefined, 50]
  );
  assert.equal(facts[0]?.usageUnknown, true);
});

test("a refused anonymous preparation cannot affect subsequent partial or total-only usage", async (ctx) => {
  const { open, facts, preparations } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(client, upstream, warmup);
  await relay(
    upstream,
    client,
    '{"type":"error","status":429,"error":{"type":"rate_limit_error"}}'
  );
  await relay(client, upstream, createMessage("retry"));
  await relay(upstream, client, ending("next", 5, 2));
  await relay(client, upstream, createMessage("total"));
  await relay(
    upstream,
    client,
    '{"type":"response.completed","response":{"id":"total","usage":{"total_tokens":55}}}'
  );
  await relay(client, upstream, createMessage("partial"));
  await relay(
    upstream,
    client,
    '{"type":"response.in_progress","response":{"id":"partial","usage":{"input_tokens":77}}}'
  );
  const closed = once(upstream, "close");
  client.close();
  await closed;
  assert.equal(preparations.length, 0);
  assert.deepEqual(
    facts.map((f) => f.requestAttribution),
    ["unknown", "unknown", "unknown"]
  );
  assert.deepEqual(
    facts.slice(1).map((f) => f.tokens),
    [{ total: 55 }, { input: 77 }]
  );
});

test("a complete terminal breakdown supersedes a partial total", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(
    upstream,
    client,
    '{"type":"response.in_progress","response":{"id":"one","usage":{"total_tokens":50}}}'
  );
  await relay(upstream, client, ending("one", 100, 20));
  assert.deepEqual(facts[0]?.tokens, { input: 100, output: 20, cacheRead: 0 });
});
