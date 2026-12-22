import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";

import { test } from "vitest";

import type { TurnFacts } from "../src/turn-contract.ts";
import { created, ending, relay } from "./responses-peer.ts";
import { sockets } from "./socket-fixture.ts";
import {
  ambiguousEvents,
  repeatedStale,
  sameTarget,
  totalOnly,
} from "./socket-sequences.ts";

const key = (id: string) =>
  createHash("sha256").update(id).digest("hex").slice(0, 32);
const records = (facts: TurnFacts[]) =>
  facts.map(
    ({ responseKey, outcome, tokens, closedBy, requestAttribution }) => [
      responseKey,
      outcome,
      tokens,
      closedBy,
      requestAttribution,
    ]
  );

test("a replayed stale interruption leaves A's completion and usage intact", async (ctx) => {
  const { open, facts, errors, preparations } = await sockets(ctx);
  await repeatedStale(await open());
  assert.deepEqual(records(facts), [
    [
      key("A"),
      "completed",
      { input: 23, output: 7, cacheRead: 0 },
      undefined,
      "unknown",
    ],
  ]);
  assert.deepEqual(errors, []);
  assert.deepEqual(preparations, []);
});

test.for(["client", "upstream"] as const)(
  "two fallback turns using the same target stay open until %s close",
  async (side, ctx) => {
    const { open, facts, errors } = await sockets(ctx);
    const pair = await open();
    await sameTarget(pair);
    assert.deepEqual(records(facts), []);

    const closed = once(
      side === "client" ? pair.upstream : pair.client,
      "close"
    );
    pair[side].close();
    await closed;
    const outcome = side === "client" ? "client-gone" : "upstream-failed";
    assert.deepEqual(records(facts), [
      [key("http-1"), outcome, undefined, "socket", "unknown"],
      [key("http-2"), outcome, { total: 5 }, "socket", "unknown"],
    ]);
    assert.deepEqual(errors, []);
  }
);

test("total_tokens alone is usage even when zero or interrupted", async (ctx) => {
  const { open, facts, errors } = await sockets(ctx);
  await totalOnly(await open());
  assert.deepEqual(records(facts), [
    [key("total-only"), "client-gone", { total: 30 }, undefined, "unknown"],
    [key("zero-only"), "completed", { total: 0 }, undefined, "unknown"],
  ]);
  assert.deepEqual(errors, []);
});

test("missing or unrecognized counters stay unknown and never leak arbitrary usage fields", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(
    upstream,
    client,
    '{"type":"response.completed","response":{"id":"empty","usage":{}}}'
  );
  await relay(
    upstream,
    client,
    '{"type":"response.completed","response":{"id":"detail","usage":{"output_tokens_details":{"reasoning_tokens":6},"private":"do not log"}}}'
  );
  assert.deepEqual(
    facts.map((f) => [f.responseKey, f.usageUnknown, f.tokens]),
    [
      [key("empty"), true, undefined],
      [key("detail"), true, undefined],
    ]
  );
  assert.equal(facts[0]?.requestAttribution, "unknown");
  assert.ok(!JSON.stringify(facts).includes("do not log"));
});

test("two outstanding frames whose IDs trim to the same value never mark either response as preparation", async (ctx) => {
  const { open, facts, preparations } = await sockets(ctx);
  await ambiguousEvents(await open());
  assert.deepEqual(records(facts), [
    [
      key("collision"),
      "completed",
      { input: 13, output: 4, cacheRead: 0 },
      undefined,
      "unknown",
    ],
    [
      key("collision-next"),
      "completed",
      { input: 0, output: 0, cacheRead: 0 },
      undefined,
      "ambiguous",
    ],
  ]);
  assert.deepEqual(preparations, []);
});

test("Go preserves a leading byte order mark and trims next-line from event IDs", async (ctx) => {
  const { open, facts, preparations, errors } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(
    client,
    upstream,
    JSON.stringify({
      type: "response.create",
      generate: false,
      event_id: "\uFEFFnative",
      input: [],
    })
  );
  await relay(
    upstream,
    client,
    '{"type":"response.created","response":{"id":"ordinary","event_id":"native"}}'
  );
  await relay(upstream, client, ending("ordinary", 9, 2));
  await relay(
    client,
    upstream,
    JSON.stringify({
      type: "response.create",
      event_id: "\u0085name\u0085",
      input: [],
    })
  );
  await relay(
    upstream,
    client,
    '{"type":"error","status":409,"error":{"event_id":"name"}}'
  );
  assert.deepEqual(records(facts), [
    [
      key("ordinary"),
      "completed",
      { input: 9, output: 2, cacheRead: 0 },
      undefined,
      "unknown",
    ],
  ]);
  assert.deepEqual(preparations, []);
  assert.deepEqual(errors, [
    { instance: "main", attribution: "client-event", status: 409 },
  ]);
});

test("a matched interruption closes by its own terminal", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(upstream, client, created("own"));
  await relay(
    upstream,
    client,
    '{"type":"response.incomplete","response":{"id":"own","incomplete_details":{"reason":"interrupted"}}}'
  );
  assert.deepEqual(records(facts), [
    [key("own"), "client-gone", undefined, undefined, "unknown"],
  ]);
});
