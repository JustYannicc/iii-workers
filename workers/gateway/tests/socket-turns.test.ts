import assert from "node:assert/strict";
import { once } from "node:events";

import { test } from "vitest";

import {
  append,
  created,
  createMessage,
  ending,
  interrupt,
  interruptHttpTurn,
  interrupted,
  recoverOnSocket,
  rejected,
  rejectedDuringTurn,
  relay,
} from "./responses-peer.ts";
import { sockets } from "./socket-fixture.ts";

const create = createMessage("first");

test.for([
  '{"type":"response.failed","response":{"id":"r-1","error":{"type":"invalid_request_error","code":"subscription_sharing_usage_limit_exceeded","message":"limit reached"}},"sequence_number":3}',
  '{"type":"response.incomplete","response":{"id":"r-1","status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"output":[]}}',
])("failure ending %# leaves missing usage unknown", async (event, ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(client, upstream, create);
  await relay(upstream, client, event);
  client.close();
  await once(upstream, "close");
  assert.equal(facts.length, 1);
  assert.equal(facts[0]?.outcome, "upstream-failed");
  assert.equal(facts[0]?.tokens, undefined);
});

test("an append after a create generates a full turn", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(client, upstream, create);
  await relay(upstream, client, ending("one", 12, 3));
  await relay(client, upstream, append);
  await relay(upstream, client, created("two"));
  await relay(upstream, client, ending("two", 25, 9));
  assert.equal(facts.length, 2);
  assert.deepEqual(facts[1]?.tokens, { input: 25, output: 9, cacheRead: 0 });
});

test.for([
  [interrupt("one"), "no active upstream websocket for response.interrupt"],
  [
    '{"type":"session.update"}',
    "unsupported websocket request type: session.update",
  ],
] as const)(
  "a late error for frame %# cannot consume the next create",
  async ([frame, message], ctx) => {
    const { open, facts } = await sockets(ctx);
    const { client, upstream } = await open();
    await relay(client, upstream, create);
    await relay(upstream, client, ending("one", 12, 3));
    await relay(client, upstream, frame);
    await relay(client, upstream, create);
    await relay(upstream, client, rejected(message));
    await relay(upstream, client, created("two"));
    await relay(upstream, client, ending("two", 30, 4));
    assert.deepEqual(
      facts.map((item) => item.tokens?.input),
      [12, 30]
    );
  }
);

test("an interrupted response and a later anonymous refusal stay separate", async (ctx) => {
  const { open, facts, errors } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(client, upstream, create);
  await relay(upstream, client, created("r1"));
  await relay(client, upstream, interrupt("r1"));
  await relay(upstream, client, interrupted("r1"));
  await relay(client, upstream, create);
  await relay(
    upstream,
    client,
    rejected("websocket request requires array field: input")
  );
  assert.deepEqual(
    facts.map((item) => item.outcome),
    ["client-gone"]
  );
  assert.deepEqual(errors, [
    { instance: "main", attribution: "unattributed", status: 400 },
  ]);
});

test("an interrupt targeting an unknown ID leaves the active response running", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(client, upstream, create);
  await relay(upstream, client, created("r1"));
  await relay(client, upstream, interrupt("unknown"));
  await relay(
    upstream,
    client,
    rejected("response.interrupt does not target the active upstream response")
  );
  await relay(upstream, client, ending("r1", 12, 3));
  assert.equal(facts[0]?.tokens?.input, 12);
});

test("a rejected interrupt bypasses a queued create and preserves both turns", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  await rejectedDuringTurn(await open());
  assert.deepEqual(
    facts.map(({ outcome, tokens }) => [
      outcome,
      tokens?.input,
      tokens?.output,
    ]),
    [
      ["completed", 3, 1],
      ["completed", 8, 5],
    ]
  );
});

test.for([
  [rejected("bad request"), 400],
  [
    '{"type":"error","status":429,"error":{"type":"rate_limit_error","code":"rate_limit_exceeded","message":"rate limit exceeded"}}',
    429,
  ],
] as const)(
  "a recoverable anonymous error %# leaves the original response open and the next completes",
  async ([frame, status], ctx) => {
    const { open, facts, errors } = await sockets(ctx);
    const peers = await open();
    await recoverOnSocket(peers, frame);
    assert.deepEqual(errors, [
      { instance: "main", attribution: "unattributed", status },
    ]);
    assert.deepEqual(
      facts.map(({ outcome, tokens }) => [outcome, tokens]),
      [["completed", { input: 9, output: 6, cacheRead: 0 }]]
    );
    const closed = once(peers.upstream, "close");
    peers.client.close();
    await closed;
    assert.deepEqual(
      facts.map(({ outcome }) => outcome),
      ["completed", "client-gone"]
    );
  }
);

test("an HTTP fallback interrupt echoes a stale target and the next turn completes", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  await interruptHttpTurn(await open());
  assert.deepEqual(
    facts.map(({ outcome, tokens }) => [outcome, tokens]),
    [
      ["client-gone", undefined],
      ["completed", { input: 10, output: 7, cacheRead: 0 }],
    ]
  );
});

test("an unrelated incomplete response cannot cancel the running turn", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(client, upstream, create);
  await relay(upstream, client, created("current"));
  await relay(client, upstream, interrupt("unknown"));
  await relay(upstream, client, interrupted("another"));
  await relay(
    upstream,
    client,
    rejected("response.interrupt does not target the active upstream response")
  );
  await relay(upstream, client, ending("current", 16, 4));
  assert.deepEqual(
    facts.map((fact) => fact.tokens?.input),
    [undefined, 16]
  );
});

test("the proxy's response.done alias settles the turn", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(client, upstream, create);
  await relay(
    upstream,
    client,
    '{"type":"response.done","response":{"id":"resp-1","output":[{"type":"message","id":"out-1"}]}}'
  );
  assert.equal(facts[0]?.outcome, "completed");
});

test("client metadata does not affect response records", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(
    client,
    upstream,
    '{"type":"response.create","model":"test-model","input":[],"stream_id":"ignored"}'
  );
  await relay(client, upstream, create);
  await relay(upstream, client, created("r1"));
  await relay(upstream, client, ending("r1", 11, 2));
  await relay(upstream, client, created("r2"));
  await relay(upstream, client, ending("r2", 13, 4));
  assert.deepEqual(
    facts.map((item) => item.tokens?.input),
    [11, 13]
  );
});

test("129 creates without replies keep relaying and open no turns", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  const received = Promise.withResolvers<number>();
  let count = 0;
  upstream.on("message", () => {
    count += 1;
    if (count === 129) {
      received.resolve(count);
    }
  });
  upstream.once("close", () => {
    received.resolve(count);
  });
  for (let i = 0; i < 129; i += 1) {
    client.send(create);
  }
  assert.equal(await received.promise, 129);
  await relay(upstream, client, ending("old", 1, 1));
  await relay(upstream, client, ending("next", 2, 2));
  const closed = once(upstream, "close");
  client.close();
  await closed;
  assert.deepEqual(
    facts.map(({ tokens }) => tokens?.input),
    [1, 2]
  );
});

test("a reconnected client can replay more than 8 MiB of input", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  const large = createMessage("A".repeat(8 * 1024 * 1024));
  const received = Promise.withResolvers<boolean>();
  upstream.once("message", (bytes) => {
    received.resolve(
      Buffer.isBuffer(bytes) && bytes.equals(Buffer.from(large))
    );
  });
  upstream.once("close", () => {
    received.resolve(false);
  });
  client.send(large);
  assert.ok(await received.promise);
  await relay(upstream, client, ending("retry", 23, 5));
  assert.equal(facts[0]?.tokens?.input, 23);
});
