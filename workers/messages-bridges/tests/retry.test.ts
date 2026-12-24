import assert from "node:assert/strict";

import { test } from "vitest";

import { accept, startingPoint } from "../src/record.ts";
import type { Found } from "../src/record.ts";
import { mergeRetry } from "../src/retry.ts";

const message = (network: string, id: string): Found => ({
  account: `${network}:work`,
  chat: `!${network}:example.org`,
  event_id: `new/${network}/${id}`,
  from_me: false,
  message_id: id,
  sent_at: "2026-01-01T00:00:00.000Z",
});

// Both looks start with two free places. The retry reads two messages
// while the main look advances to the same end token.
const hold = { network: "whatsapp", since: "old", retry_at: 15_000 };
const before = { ...startingPoint("main"), held: [hold] };
const backlog = [message("whatsapp", "a"), message("whatsapp", "b")];
const retry: Parameters<typeof mergeRetry>[2] = {
  answers: new Map([[hold.since, { next_batch: "end" }]]),
  codes: new Set(),
  next: accept(before, backlog, before.since, []),
  late: [],
  older: 0,
  retryAt: 30_000,
  taken: backlog.length,
};

test("a retry cannot replace another writer's new position or deadline", () => {
  for (const changed of [
    { ...hold, since: "newer" },
    { ...hold, retry_at: 30_000 },
  ]) {
    const current = { ...before, seq: before.seq + 1, held: [changed] };
    assert.equal(mergeRetry(before, current, retry, 2), undefined);
  }
});

test("a retry cannot overflow the queue when the main look took a place", () => {
  const mostWaiting = 2;
  const current = {
    ...accept(before, [message("signal", "c")], "end", [hold]),
    seq: before.seq + 1,
  };
  const space = mostWaiting - current.waiting.length;
  assert.equal(mergeRetry(before, current, retry, space), undefined);
});

test("a retry that fits and catches up with the main look leaves no hold", () => {
  const current = { ...before, seq: before.seq + 1, since: "end" };
  assert.deepEqual(
    mergeRetry(before, current, retry, 2),
    accept(current, backlog, "end", [])
  );
});
