import assert from "node:assert/strict";

import { test } from "vitest";

import { created, ending, interrupted, relay } from "./responses-peer.ts";
import { sockets } from "./socket-fixture.ts";
import {
  markedWarmup,
  nativeWarmups,
  unmatchedEndings,
} from "./socket-sequences.ts";

test("terminal events without an opening or usage never count and an ambiguous interrupt leaves both responses open", async (ctx) => {
  const { open, facts, errors } = await sockets(ctx);
  await unmatchedEndings(await open());
  assert.deepEqual(
    facts.map(({ outcome, tokens, requestAttribution }) => [
      outcome,
      tokens?.input,
      requestAttribution,
    ]),
    [
      ["completed", 5, "unknown"],
      ["completed", 9, "unknown"],
      ["completed", 3, "unknown"],
    ]
  );
  assert.deepEqual(errors, [
    {
      instance: "main",
      attribution: "unattributed",
      event: "response.incomplete",
    },
  ]);
});

test("an interruption without an open response is a no-op", async (ctx) => {
  const { open, facts, errors } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(upstream, client, interrupted("absent"));
  assert.deepEqual(facts, []);
  assert.deepEqual(errors, []);
});

test("a terminal-only usage snapshot always counts as unknown and cannot cancel another response", async (ctx) => {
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
      ["completed", 0, "unknown"],
      ["client-gone", 3, "unknown"],
      ["completed", 16, "unknown"],
    ]
  );
  assert.deepEqual(preparations, []);
});

test("native passthrough counts unmarked warm-ups with the usage the proxy actually reported", async (ctx) => {
  const { open, facts, preparations } = await sockets(ctx);
  await nativeWarmups(await open());
  assert.deepEqual(preparations, []);
  assert.deepEqual(
    facts.map(({ requestAttribution, tokens }) => [
      requestAttribution,
      tokens?.input,
      tokens?.output,
    ]),
    [
      ["unknown", 0, 0],
      ["unknown", 7, 0],
      ["unknown", 20, 5],
    ]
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
  assert.equal(errors.length, 1);
});

test("a synthetic interrupt target cannot suppress a later terminal carrying usage", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(upstream, client, created("http"));
  await relay(upstream, client, interrupted("other"));
  await relay(upstream, client, ending("other", 8, 1));
  assert.deepEqual(
    facts.map(({ outcome, tokens }) => [outcome, tokens?.input]),
    [
      ["client-gone", undefined],
      ["completed", 8],
    ]
  );
});
