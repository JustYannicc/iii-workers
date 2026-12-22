import assert from "node:assert/strict";
import { once } from "node:events";

import { test } from "vitest";
import { WebSocket } from "ws";

import { fieldRefusals } from "../src/team/request-fields.ts";
import { inbox, listen } from "./team-door-fixture.ts";

test("only delivered named refusals count, with one known field per HTTP request", async () => {
  const d = await listen();
  try {
    const post = async (fields: string) => {
      const response = await fetch(`${d.http}/v1/responses`, {
        method: "POST",
        headers: d.headers,
        body: `{"model":"alias","input":"hello","unknown_private_key":"private",${fields}}`,
      });
      return { status: response.status, body: await response.text() };
    };
    const ordinary = await post(
      '"toString":1,"__proto__":{},"constructor":true'
    );
    assert.equal(ordinary.status, 200);
    assert.deepEqual(d.seen, [
      '{"input":"hello","store":false,"model":"canonical"}',
    ]);
    const malformed = await post('"previous_response_id":"private","n":2');
    assert.equal(malformed.status, 400);
    assert.equal(d.refusals.snapshot(), undefined);
    const mixed = await post('"n":2,"compaction":{"type":"summarize"}');
    assert.equal(mixed.status, 400);
    assert.match(mixed.body, /compaction_unsupported/u);
    await post('"compaction":{},"generate":false');
    await post('"fallback_credit_token":"private"');
    await post('"\\u006e":2');
    await post('"n":2,"n":3');
    assert.deepEqual(d.refusals.snapshot(), {
      compaction: 1,
      generate: 1,
      fallback_credit_token: 1,
      n: 2,
    });
    assert.equal(d.turns.length, 1);
  } finally {
    d.close();
  }
});

test("a refusal withheld after HTTP authorization expires is never counted", async () => {
  const d = await listen(true);
  try {
    const response = await fetch(`${d.http}/v1/messages`, {
      method: "POST",
      headers: d.headers,
      body: JSON.stringify({ model: "alias", n: 2 }),
    });
    assert.equal(response.status, 401);
    assert.equal(d.refusals.snapshot(), undefined);
    assert.deepEqual(d.turns, []);
  } finally {
    d.close();
  }
});

test("a WebSocket counts sent refusals once and excludes a revoked turn", async () => {
  const d = await listen();
  try {
    const ws = new WebSocket(d.ws, { headers: d.headers });
    const frames = inbox(ws);
    await once(ws, "open");
    const turn = {
      type: "response.create",
      model: "alias",
      unknown: "private",
    };
    ws.send(JSON.stringify({ ...turn, generate: false }));
    assert.match(await frames.next(), /prepare_unsupported/u);
    ws.send(JSON.stringify({ ...turn, compaction: {} }));
    assert.match(await frames.next(), /compaction_unsupported/u);
    ws.send(JSON.stringify({ ...turn, stream: false }));
    assert.match(await frames.next(), /stream_unsupported/u);
    ws.send(JSON.stringify({ ...turn, stream: false }));
    assert.match(await frames.next(), /stream_unsupported/u);
    d.revoke();
    ws.send(JSON.stringify({ ...turn, n: 2 }));
    await once(ws, "close");
    assert.equal(frames.pending(), 0);
    assert.deepEqual(d.turns, []);
    assert.deepEqual(d.refusals.snapshot(), {
      generate: 1,
      compaction: 1,
      stream: 2,
    });
  } finally {
    d.close();
  }
});

test("each field count saturates independently", () => {
  const counts = fieldRefusals();
  for (let index = 0; index < 65_537; index += 1) {
    counts.record("thread");
  }
  counts.record("compaction");
  assert.deepEqual(counts.snapshot(), { thread: 65_535, compaction: 1 });
});
