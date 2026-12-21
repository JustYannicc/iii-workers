import assert from "node:assert/strict";
import { once } from "node:events";

import { test } from "vitest";

import { allowance, create, fixture } from "./request-budget-fixture.ts";
import { loopback } from "./request-budget-socket.ts";

test("reassembled creates keep preparation distinct across one socket and a reconnect", async ({
  onTestFinished,
}) => {
  const a = allowance(4);
  onTestFinished(a.close);
  const f = fixture(a.store);
  const server = await loopback(f);
  onTestFinished(server.close);
  const one = await server.connect();
  const prepare = create(false).body;
  const generate = create().body;
  const padded = Buffer.from(generate.toString().replace("}", " }"));
  assert.equal(prepare.length, padded.length);
  assert.equal(await one.exchange(prepare, true), "denied");
  assert.equal(await one.exchange(prepare), "forwarded");
  assert.equal(await one.exchange(padded), "forwarded");
  assert.equal(await one.exchange(padded), "forwarded");
  one.socket.close();
  await once(one.socket, "close");
  const two = await server.connect();
  assert.equal(await two.exchange(prepare), "forwarded");
  assert.equal(await two.exchange(generate), "exhausted");
  assert.deepEqual(
    f.sent.map(({ request }) => request.body),
    [prepare, generate, generate, prepare].map((b) => b.toString())
  );
  assert.deepEqual(
    a.debits().map(({ kind }) => kind),
    ["prepare", "generate", "generate", "prepare"]
  );
  assert.deepEqual(
    a.debits().map(({ id }) => id),
    f.sent.map(({ ticket }) => ticket.id)
  );
});

test("socket close interrupts an active send without refunding it or retrying", async ({
  onTestFinished,
}) => {
  const a = allowance(1);
  onTestFinished(a.close);
  const f = fixture(a.store);
  const started = Promise.withResolvers<AbortSignal>();
  f.control.reply = async ({ signal }) => {
    started.resolve(signal);
    await once(signal, "abort");
    return { kind: "rejected", retryAfterSeconds: 1 };
  };
  const server = await loopback(f);
  onTestFinished(server.close);
  const one = await server.connect();
  one.socket.send(create().body, { binary: false });
  const signal = await started.promise;
  const cancelled = once(signal, "abort");
  one.socket.close();
  await cancelled;
  const two = await server.connect();
  assert.equal(await two.exchange(create().body), "exhausted");
  assert.equal(f.sent.length, 1);
  assert.equal(a.debits().length, 1);
});
