import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";

import { test } from "vitest";

import type { TurnFacts } from "../src/turn-contract.ts";
import {
  created,
  createMessage,
  ending,
  relay,
  warmup,
} from "./responses-peer.ts";
import { sockets } from "./socket-fixture.ts";
import {
  automaticSuccessor,
  rejectedBeforeWarmup,
  silentInterrupt,
  subscriptionLimit,
  twoInterrupts,
  unsupportedControl,
} from "./socket-sequences.ts";

const key = (id: string) =>
  createHash("sha256").update(id).digest("hex").slice(0, 32);
const records = (facts: TurnFacts[]) =>
  facts.map(({ responseKey, outcome, tokens, model, requestAttribution }) => [
    responseKey,
    outcome,
    tokens?.input,
    tokens?.output,
    model,
    requestAttribution,
  ]);
const completed = (id: string, input?: number, output?: number) => [
  key(id),
  "completed",
  input,
  output,
  input === undefined ? undefined : "test-model",
  "unknown",
];
const failed = (id: string, outcome = "upstream-failed") => [
  key(id),
  outcome,
  undefined,
  undefined,
  undefined,
  "unknown",
];

test("a silently accepted late interrupt cannot swallow a later error or success", async (ctx) => {
  const { open, facts, errors } = await sockets(ctx);
  const pair = await open();
  await silentInterrupt(pair);
  const closed = once(pair.upstream, "close");
  pair.client.close();
  await closed;
  assert.deepEqual(records(facts), [
    completed("r1", 2, 1),
    completed("r3", 13, 2),
    failed("r2", "client-gone"),
  ]);
  assert.deepEqual(errors, [
    { instance: "main", attribution: "unattributed", status: 400 },
  ]);
});

test("an HTTP fallback still acknowledges the first of two interrupts", async (ctx) => {
  const { open, facts, errors } = await sockets(ctx);
  const pair = await open();
  await twoInterrupts(pair);
  const closed = once(pair.upstream, "close");
  pair.client.close();
  await closed;
  assert.deepEqual(records(facts), [
    failed("first", "client-gone"),
    completed("after", 6, 3),
    failed("http-first", "client-gone"),
  ]);
  assert.deepEqual(errors, [
    { instance: "main", attribution: "unattributed", status: 400 },
  ]);
});

test("a queued refusal names a client event and the proxy identifies its own preparation", async (ctx) => {
  const { open, facts, errors, preparations } = await sockets(ctx);
  await rejectedBeforeWarmup(await open());
  assert.deepEqual(records(facts), [
    completed("running", 11, 2),
    completed("after-warmup", 42, 2),
  ]);
  assert.deepEqual(records(preparations), [
    [
      key("resp_prewarm_f79fdc80-01c7-4fb4-b58e-475ddf59331a"),
      "completed",
      0,
      0,
      "test-model",
      "prewarm",
    ],
  ]);
  assert.deepEqual(errors, [
    { instance: "main", attribution: "client-event", status: 409 },
  ]);
});

test("session.update during generation has no claim on the running response", async (ctx) => {
  const { open, facts, errors } = await sockets(ctx);
  await unsupportedControl(await open());
  assert.deepEqual(records(facts), [completed("active", 17, 4)]);
  assert.deepEqual(errors, [
    { instance: "main", attribution: "unattributed", status: 400 },
  ]);
});

test("a steered successor and the explicit create each have their own record", async (ctx) => {
  const { open, facts, errors } = await sockets(ctx);
  await automaticSuccessor(await open());
  assert.deepEqual(records(facts), [
    completed("first"),
    completed("automatic"),
    completed("explicit"),
  ]);
  assert.deepEqual(errors, []);
});

test("successor usage stays with the automatic response and the explicit create keeps its own usage", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  await automaticSuccessor(await open(), true);
  assert.deepEqual(records(facts), [
    completed("first"),
    completed("automatic", 98, 2),
    completed("explicit", 42, 2),
  ]);
});

test("subscription sharing sends an unattributed 429 then closes the open response", async (ctx) => {
  const { open, facts, errors } = await sockets(ctx);
  await subscriptionLimit(await open());
  assert.deepEqual(errors, [
    { instance: "main", attribution: "unattributed", status: 429 },
  ]);
  assert.deepEqual(records(facts), [failed("r-quota")]);
});

test("a queued response.failed has a different ID from the running response", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(client, upstream, createMessage("first"));
  await relay(
    upstream,
    client,
    '{"type":"response.created","response":{"id":"r1"}}'
  );
  await relay(client, upstream, createMessage("queued"));
  await relay(
    upstream,
    client,
    '{"type":"response.failed","response":{"id":"queued-1"}}'
  );
  await relay(
    upstream,
    client,
    '{"type":"response.completed","response":{"id":"r1","output":[]}}'
  );
  assert.deepEqual(records(facts), [failed("queued-1"), completed("r1")]);
});

test("unnamed requests and unmatched generate:false never transfer preparation to another response", async (ctx) => {
  const { open, facts, preparations } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(client, upstream, warmup);
  await relay(client, upstream, createMessage("next"));
  await relay(upstream, client, ending("unlinked", 0, 0));
  await relay(upstream, client, ending("unlinked", 0, 0));
  const closed = once(upstream, "close");
  client.close();
  await closed;
  assert.deepEqual(records(facts), [completed("unlinked", 0, 0)]);
  assert.deepEqual(preparations, []);
});

test("errors naming an open response leave other IDs alone and duplicate endings count once", async (ctx) => {
  const { open, facts, errors } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(upstream, client, created("a"));
  await relay(upstream, client, created("b"));
  await relay(
    upstream,
    client,
    '{"type":"error","response_id":"b","status":400,"error":{"message":"bad request"}}'
  );
  await relay(upstream, client, ending("b", 9, 9));
  await relay(upstream, client, ending("a", 3, 2));
  assert.deepEqual(records(facts), [failed("b"), completed("a", 3, 2)]);
  assert.deepEqual(errors, []);
});

test("close preserves partial usage per open response while normal completion uses only terminal facts", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  const progress = async (id: string) => {
    await relay(
      upstream,
      client,
      JSON.stringify({
        type: "response.in_progress",
        response: { id, model: "early", usage: { input_tokens: 7 } },
      })
    );
  };
  await progress("a");
  await progress("b");
  await progress("c");
  await relay(
    upstream,
    client,
    '{"type":"response.completed","response":{"id":"b","output":[]}}'
  );
  const closed = once(upstream, "close");
  client.close();
  await closed;
  assert.deepEqual(records(facts), [
    completed("b"),
    ...["a", "c"].map((id) => [
      key(id),
      "client-gone",
      7,
      undefined,
      undefined,
      "unknown",
    ]),
  ]);
});

test("a refusal naming the client event of an opened response closes only that response", async (ctx) => {
  const { open, facts, errors } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(
    client,
    upstream,
    '{"type":"response.create","event_id":"e1","input":[]}'
  );
  await relay(
    upstream,
    client,
    '{"type":"response.created","response":{"id":"a","event_id":"e1"}}'
  );
  await relay(upstream, client, created("b"));
  await relay(
    upstream,
    client,
    '{"type":"error","error":{"event_id":"e1","message":"rejected"}}'
  );
  await relay(upstream, client, ending("b", 12, 3));
  assert.deepEqual(records(facts), [
    [
      key("a"),
      "upstream-failed",
      undefined,
      undefined,
      undefined,
      "client-event",
    ],
    completed("b", 12, 3),
  ]);
  assert.deepEqual(errors, []);
});

test("a client create and an ID-less quota error open no response even on close", async (ctx) => {
  const { open, facts, errors } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(client, upstream, createMessage("first"));
  await relay(
    upstream,
    client,
    '{"type":"error","status":429,"error":{"type":"usage_limit_reached","message":"exhausted"}}'
  );
  const closed = once(upstream, "close");
  client.close();
  await closed;
  assert.deepEqual(facts, []);
  assert.deepEqual(errors, [
    { instance: "main", attribution: "unattributed", status: 429 },
  ]);
});
