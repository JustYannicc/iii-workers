import assert from "node:assert/strict";

import { test } from "vitest";

import { created, ending, interrupted, relay } from "./responses-peer.ts";
import { sockets } from "./socket-fixture.ts";
import {
  markedWarmup,
  nativeWarmups,
  unmatchedEndings,
} from "./socket-sequences.ts";

test("an unopened completion records unknown usage and an ambiguous interrupt leaves both responses open", async (ctx) => {
  const { open, facts, errors } = await sockets(ctx);
  await unmatchedEndings(await open());
  assert.deepEqual(
    facts.map(({ outcome, tokens, requestAttribution }) => [
      outcome,
      tokens?.input,
      requestAttribution,
    ]),
    [
      ["completed", undefined, "unknown"],
      ["completed", 5, "unknown"],
      ["completed", 9, "unknown"],
      ["completed", 3, "unknown"],
    ]
  );
  assert.deepEqual(errors, []);
});

test("an interruption without an open response is a no-op", async (ctx) => {
  const { open, facts, errors } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(upstream, client, interrupted("absent"));
  assert.deepEqual(facts, []);
  assert.deepEqual(errors, []);
});

test("a terminal-only prewarm stays separate and cannot cancel another response", async (ctx) => {
  const { open, facts, preparations } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(upstream, client, created("current"));
  await relay(upstream, client, ending("resp_prewarm_unopened", 0, 0));
  await relay(
    upstream,
    client,
    '{"type":"response.incomplete","response":{"id":"different","incomplete_details":{"reason":"interrupted"},"usage":{"input_tokens":3}}}'
  );
  await relay(upstream, client, ending("current", 16, 4));
  assert.deepEqual(
    facts.map(({ outcome, tokens, requestAttribution }) => [
      outcome,
      tokens?.input,
      requestAttribution,
    ]),
    [
      ["client-gone", 3, "unknown"],
      ["completed", 16, "unknown"],
    ]
  );
  assert.deepEqual(
    preparations.map((item) => item.requestAttribution),
    ["prewarm"]
  );
});

test("native passthrough reports both unmarked warm-ups separately, even when input tokens were reported", async (ctx) => {
  const { open, facts, preparations } = await sockets(ctx);
  await nativeWarmups(await open());
  assert.deepEqual(
    preparations.map((item) => [item.requestAttribution, item.tokens?.input]),
    [
      ["preparation", 0],
      ["preparation", 7],
    ]
  );
  assert.deepEqual(
    facts.map(({ requestAttribution, tokens }) => [
      requestAttribution,
      tokens?.input,
      tokens?.output,
    ]),
    [["unknown", 20, 5]]
  );
});

test("explicit preparation references use trimmed client event IDs", async (ctx) => {
  const { open, facts, preparations } = await sockets(ctx);
  await markedWarmup(await open());
  assert.deepEqual(facts, []);
  assert.deepEqual(
    preparations.map(({ requestAttribution }) => requestAttribution),
    ["client-event"]
  );
});

test("a trimmed client ID in a refusal never selects a response by position", async (ctx) => {
  const { open, errors, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(
    client,
    upstream,
    '{"type":"response.create","event_id":"  name  ","input":[]}'
  );
  await relay(
    upstream,
    client,
    '{"type":"error","status":409,"error":{"event_id":"name"}}'
  );
  assert.deepEqual(errors, [
    { instance: "main", attribution: "client-event", status: 409 },
  ]);
  assert.deepEqual(facts, []);
});

test("a repeated ambiguous interruption cannot cancel the sole remaining response", async (ctx) => {
  const { open, errors, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(upstream, client, created("a"));
  await relay(upstream, client, created("b"));
  await relay(upstream, client, interrupted("stale"));
  await relay(upstream, client, ending("a", 12, 1));
  await relay(upstream, client, interrupted("stale"));
  await relay(upstream, client, ending("b", 19, 3));
  assert.deepEqual(
    facts.map(({ tokens }) => tokens?.input),
    [12, 19]
  );
  assert.equal(errors.length, 0);
});

test("a synthetic interrupt target cannot suppress a later terminal carrying usage", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(upstream, client, created("http"));
  await relay(upstream, client, interrupted("other"));
  await relay(upstream, client, ending("other", 8, 1));
  assert.deepEqual(
    facts.map(({ outcome, tokens }) => [outcome, tokens?.input]),
    [["completed", 8]]
  );
});

test("a reconnect replay counts the same provider response once and a new generation separately", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const first = await open();
  await relay(first.upstream, first.client, ending("old", 0, 0));
  first.client.terminate();
  const next = await open();
  await relay(next.upstream, next.client, created("old"));
  await relay(next.upstream, next.client, ending("old", 0, 0));
  await relay(next.upstream, next.client, ending("new", 6, 1));
  assert.deepEqual(
    facts.map((f) => [f.tokens?.input, f.usageUnknown]),
    [
      [0, undefined],
      [6, undefined],
    ]
  );
});

test("interrupted usage combines only reported counters and records one terminal", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(
    upstream,
    client,
    '{"type":"response.in_progress","response":{"id":"one","usage":{"input_tokens":7}}}'
  );
  await relay(
    upstream,
    client,
    '{"type":"response.cancelled","response":{"id":"one","usage":{"output_tokens":2}}}'
  );
  await relay(upstream, client, ending("one", 7, 2));
  assert.deepEqual(
    facts.map((f) => [f.outcome, f.tokens]),
    [["client-gone", { input: 7, output: 2 }]]
  );
});
