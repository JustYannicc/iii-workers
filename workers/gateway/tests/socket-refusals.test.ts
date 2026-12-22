import assert from "node:assert/strict";

import { test } from "vitest";

import {
  created,
  createMessage,
  ending,
  interrupt,
  interruptHttpTurn,
  interrupted,
  recoverOnSocket,
  rejected,
  relay,
  warmup,
} from "./responses-peer.ts";
import { sockets } from "./socket-fixture.ts";
import {
  sameTarget,
  silentInterrupt,
  twoInterrupts,
} from "./socket-sequences.ts";

const refusal = (status: number, responseId?: string) =>
  JSON.stringify({
    type: "error",
    status,
    response_id: responseId,
    error: { type: "refused" },
  });

test.for([refusal(400), refusal(429), refusal(503), refusal(429, "active")])(
  "error %# during a response cannot retire the queued warm-up",
  async (frame, ctx) => {
    const { open, facts, preparations } = await sockets(ctx);
    const { client, upstream } = await open();
    await relay(client, upstream, createMessage("first"));
    await relay(upstream, client, created("active"));
    await relay(client, upstream, warmup);
    await relay(upstream, client, frame);
    await relay(upstream, client, ending("native", 7, 0));
    assert.deepEqual(
      preparations.map((f) => f.tokens?.input),
      [7]
    );
    assert.ok(facts.every((f) => f.tokens?.input !== 7));
  }
);

test.for([true, false])(
  "two control errors leave a pending preparation intact (active response %s)",
  async (active, ctx) => {
    const { open, facts, preparations } = await sockets(ctx);
    const { client, upstream } = await open();
    if (active) {
      await relay(client, upstream, createMessage("first"));
      await relay(upstream, client, created("active"));
    }
    await relay(client, upstream, warmup);
    await relay(client, upstream, interrupt("bad"));
    await relay(client, upstream, interrupt("another"));
    await relay(upstream, client, rejected("bad interrupt"));
    await relay(upstream, client, rejected("bad interrupt"));
    await relay(upstream, client, ending("native", 7, 0));
    assert.deepEqual(
      preparations.map((f) => f.tokens?.input),
      [7]
    );
    assert.deepEqual(facts, []);
  }
);

test.for(["silent", "unmatched"] as const)(
  "an idle refusal after a %s interrupt cannot hide usage",
  async (kind, ctx) => {
    const { open, facts } = await sockets(ctx);
    const { client, upstream } = await open();
    await relay(client, upstream, createMessage("first"));
    await relay(upstream, client, created("first"));
    if (kind === "unmatched") {
      await relay(client, upstream, interrupt("old"));
      await relay(upstream, client, interrupted("old"));
    }
    await relay(upstream, client, ending("first", 2, 1));
    if (kind === "silent") {
      await relay(client, upstream, interrupt("first"));
    }
    await relay(client, upstream, warmup);
    await relay(upstream, client, refusal(kind === "silent" ? 503 : 400));
    await relay(client, upstream, createMessage("retry"));
    await relay(
      upstream,
      client,
      '{"type":"response.completed","response":{"id":"total","usage":{"total_tokens":55}}}'
    );
    assert.deepEqual(
      facts.map((f) => [f.requestAttribution, f.tokens?.total]),
      [
        ["unknown", undefined],
        ["unknown", 55],
      ]
    );
  }
);

test.for(["completed", "overloaded"])(
  "a silent interrupt expires after the following request is %s",
  async (mode, ctx) => {
    const { open, facts } = await sockets(ctx);
    const { client, upstream } = await open();
    await relay(client, upstream, createMessage("first"));
    await relay(upstream, client, ending("first", 2, 1));
    await relay(client, upstream, interrupt("first"));
    await relay(client, upstream, createMessage("second"));
    await relay(
      upstream,
      client,
      mode === "completed" ? ending("second", 4, 1) : refusal(503)
    );
    await relay(client, upstream, warmup);
    await relay(upstream, client, refusal(400));
    await relay(client, upstream, createMessage("retry"));
    await relay(
      upstream,
      client,
      '{"type":"response.completed","response":{"id":"last","usage":{"total_tokens":55}}}'
    );
    assert.equal(facts.at(-1)?.requestAttribution, "unknown");
    assert.equal(facts.at(-1)?.tokens?.total, 55);
  }
);

test.for([400, 429, 503, "competing"] as const)(
  "an HTTP interrupt echo leaves later %s refusals attributable",
  async (status, ctx) => {
    const { open, facts } = await sockets(ctx);
    const pair = await open();
    await (status === "competing" ? twoInterrupts : interruptHttpTurn)(pair);
    const { client, upstream } = pair;
    await relay(client, upstream, warmup);
    await relay(
      upstream,
      client,
      refusal(status === "competing" ? 400 : status)
    );
    await relay(client, upstream, createMessage("retry"));
    await relay(
      upstream,
      client,
      '{"type":"response.completed","response":{"id":"total","usage":{"total_tokens":55}}}'
    );
    assert.equal(facts.at(-1)?.requestAttribution, "unknown");
    assert.equal(facts.at(-1)?.tokens?.total, 55);
    await relay(
      upstream,
      client,
      ending(status === "competing" ? "http-first" : "http", 8, 3)
    );
    assert.equal(facts.at(-1)?.tokens?.input, 8);
  }
);

test("an interrupt sent just before completion expires when another generation starts", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(client, upstream, createMessage("first"));
  await relay(upstream, client, created("r1"));
  await relay(client, upstream, interrupt("r1"));
  await relay(upstream, client, ending("r1", 2, 1));
  await relay(client, upstream, createMessage("next"));
  await relay(upstream, client, ending("next", 4, 1));
  await relay(client, upstream, warmup);
  await relay(upstream, client, refusal(400));
  await relay(client, upstream, createMessage("retry"));
  await relay(
    upstream,
    client,
    '{"type":"response.completed","response":{"id":"total","usage":{"total_tokens":55}}}'
  );
  assert.equal(facts.at(-1)?.requestAttribution, "unknown");
  assert.equal(facts.at(-1)?.tokens?.total, 55);
});

test("an unrelated interruption cannot retire an active generation as an error source", async (ctx) => {
  const { open, preparations } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(client, upstream, createMessage("first"));
  await relay(upstream, client, created("r1"));
  await relay(client, upstream, interrupt("bad"));
  await relay(upstream, client, interrupted("other"));
  await relay(client, upstream, warmup);
  await relay(upstream, client, refusal(429));
  await relay(upstream, client, ending("native", 7, 0));
  assert.equal(preparations[0]?.tokens?.input, 7);
});

test.for(["recovery", "silent", "progress"] as const)(
  "a later refusal stays attributable after %s on the same socket",
  async (kind, ctx) => {
    const { open, facts } = await sockets(ctx);
    const pair = await open();
    const sequences = {
      recovery: recoverOnSocket,
      silent: silentInterrupt,
      progress: sameTarget,
    };
    await sequences[kind](pair);
    const { client, upstream } = pair;
    await relay(client, upstream, warmup);
    await relay(upstream, client, refusal(429));
    await relay(client, upstream, createMessage("retry"));
    await relay(
      upstream,
      client,
      '{"type":"response.completed","response":{"id":"retry","usage":{"total_tokens":55}}}'
    );
    assert.equal(facts.at(-1)?.requestAttribution, "unknown");
    assert.equal(facts.at(-1)?.tokens?.total, 55);
    const ids = { recovery: "r-quota", silent: "r2", progress: "http-2" };
    await relay(upstream, client, ending(ids[kind], 8, 2));
    assert.equal(facts.at(-1)?.tokens?.input, 8);
  }
);

test("a refusal before recovery cannot be attributed to an earlier failed response", async (ctx) => {
  const { open, facts } = await sockets(ctx);
  const { client, upstream } = await open();
  await relay(client, upstream, createMessage("first"));
  await relay(upstream, client, created("r2"));
  await relay(upstream, client, rejected("bad request"));
  await relay(client, upstream, warmup);
  await relay(upstream, client, refusal(429));
  await relay(client, upstream, createMessage("retry"));
  await relay(
    upstream,
    client,
    '{"type":"response.completed","response":{"id":"retry","usage":{"total_tokens":55}}}'
  );
  assert.equal(facts.at(-1)?.requestAttribution, "unknown");
  assert.equal(facts.at(-1)?.tokens?.total, 55);
  await relay(upstream, client, ending("r2", 8, 2));
  await relay(upstream, client, ending("r2", 8, 2));
  assert.equal(facts.length, 2);
  assert.equal(facts.at(-1)?.tokens?.input, 8);
});
