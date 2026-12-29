// The Gateway keeps a key to the wait the writer gave it.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage } from "node:http";

import { onTestFinished, test, vi } from "vitest";

import { keyHolds } from "../src/key-holds.ts";
import { queueShare } from "../src/queue-share.ts";
import { fixture } from "./managed-fixture.ts";

const frozen = () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
};

test("a wait ends when the writer said, however often the key asks meanwhile", () => {
  frozen();
  const holds = keyHolds();
  holds.begin("a", 5);
  for (let ms = 0; ms < 5000; ms += 100) {
    assert.equal(holds.refuses("a", 0), true);
    // Later refusals of requests that were on their way prolong nothing.
    holds.begin("a", 5);
    vi.advanceTimersByTime(100);
  }
  assert.equal(holds.refuses("a", 0), false);
  assert.equal(holds.refuses("b", 0), false);
});

test("no wait is longer than five seconds, whatever the writer says", () => {
  frozen();
  const holds = keyHolds();
  holds.begin("a", 3600);
  vi.advanceTimersByTime(5000);
  assert.equal(holds.refuses("a", 0), false);
});

test("after a wait eight get in, and one more for each that is served", () => {
  frozen();
  const share = queueShare(128);
  share.arrive("a")?.hold(5);
  vi.advanceTimersByTime(5000);
  const visits = Array.from({ length: 20 }, () => share.arrive("a"));
  const inside = visits.filter((visit) => visit !== undefined);
  // The one that brought the wait on is still counted as open.
  assert.equal(inside.length, 7);
  inside[0]?.served();
  assert.ok(share.arrive("a"));
  assert.equal(share.arrive("a"), undefined);
});

test("what was refused during a wait goes along with the next request", () => {
  frozen();
  const share = queueShare(128);
  const first = share.arrive("a");
  first?.hold(5);
  first?.leave();
  for (let n = 0; n < 9; n += 1) {
    assert.equal(share.arrive("a"), undefined);
  }
  vi.advanceTimersByTime(5000);
  assert.equal(share.arrive("a")?.refused, 9);
  assert.equal(share.arrive("a")?.refused, 0);
});

test("a key that behaves for a minute has everything back", () => {
  frozen();
  const share = queueShare(128);
  const first = share.arrive("a");
  first?.hold(5);
  first?.leave();
  vi.advanceTimersByTime(65_001);
  const visits = Array.from({ length: 56 }, () => share.arrive("a"));
  assert.ok(visits.every((visit) => visit !== undefined));
});

// Which of the writer's refusals make the Gateway keep the key waiting.
test.each([
  [
    "the owner asked for too much",
    { "x-pool-own-limit": "5" },
    "rate_limited",
    1,
  ],
  ["the pool is full", {}, "capacity", 2],
] as const)("when %s", async (_what, own, code, connections) => {
  const seen: IncomingMessage[] = [];
  const gate = await fixture(
    createServer((req, res) => {
      seen.push(req);
      req.resume();
      res.writeHead(429, {
        "content-type": "application/json",
        "retry-after": "5",
        ...own,
      });
      res.end(JSON.stringify({ error: { code } }));
    })
  );
  const ask = async () =>
    await gate.get("/v1/responses", {
      method: "POST",
      headers: {
        authorization: "Bearer a",
        "content-type": "application/json",
      },
      body: '{"model":"alias"}',
    });
  const first = await ask();
  assert.equal(first.status, 429);
  assert.equal(first.headers.get("x-pool-own-limit"), null);
  const second = await ask();
  assert.equal(second.status, 429);
  assert.equal(second.headers.get("retry-after"), "5");
  assert.equal(seen.length, connections);
});
