import assert from "node:assert/strict";

import { test } from "vitest";

import {
  created,
  createMessage,
  ending,
  interrupt,
  interrupted,
  rejected,
  relay,
  warmup,
} from "./responses-peer.ts";
import { sockets } from "./socket-fixture.ts";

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
