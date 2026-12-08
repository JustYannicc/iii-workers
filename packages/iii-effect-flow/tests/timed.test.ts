// Time in a flow: a send that waits for its time and can be cancelled or moved, and a job that runs
// on a schedule, one record per fire.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Clock, Effect, Schema } from "effect";
import { call, memoryState } from "iii-effect";

import { defineFlow, goto } from "../src/index.ts";
import {
  boot,
  effectsOf,
  newLedger,
  send,
  stored,
  until,
  WORKER,
} from "./harness.ts";

const scheduled = defineFlow({
  data: Schema.Struct({ sendAt: Schema.Finite, to: Schema.String }),
  description: "Sends a message at its time",
  flush: false,
  id: "later",
  leaseFor: "300 millis",
  retryStateFor: "200 millis",
  stages: {
    cancelled: "end",
    send: {
      label: "Send it",
      next: ["sent"],
      run: ({ to }, { idempotencyKey }) =>
        call(send, { key: idempotencyKey, to }).pipe(Effect.as(goto("sent"))),
    },
    sent: "end",
    wait: {
      label: "Wait for its time",
      next: ["cancelled", "wait"],
      to: "send",
      until: ({ sendAt }) => new Date(sendAt),
    },
  },
  start: "wait",
  worker: WORKER,
});

const inMillis = (ms: number) =>
  Clock.currentTimeMillis.pipe(Effect.map((now) => now + ms));

await test("a send waits for its time, then goes once", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const app = await boot(scheduled.layer, { ledger, state });
  try {
    const sendAt = await Effect.runPromise(inMillis(200));
    await app.run(scheduled.start("s1", { sendAt, to: "ana" }));
    assert.equal(effectsOf(ledger, "send").length, 0);
    await until("the send", () => effectsOf(ledger, "send").length === 1);
    assert.ok(Date.now() >= sendAt, "not before its time");
  } finally {
    await app.close();
  }
});

await test("a waiting send can be cancelled, or moved to a later time, from outside", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const app = await boot(scheduled.layer, { ledger, state });
  try {
    await app.run(
      scheduled.start("c", {
        sendAt: await Effect.runPromise(inMillis(300)),
        to: "bo",
      })
    );
    assert.equal(await app.run(scheduled.moveTo("c", "cancelled")), true);
    const later = await Effect.runPromise(inMillis(400));
    await app.run(
      scheduled.start("m", {
        sendAt: await Effect.runPromise(inMillis(100)),
        to: "cy",
      })
    );
    assert.equal(
      await app.run(scheduled.moveTo("m", "wait", { sendAt: later })),
      true,
      "rescheduled"
    );
    await until(
      "the moved send",
      () => effectsOf(ledger, "send").length === 1,
      () => stored(state, "flow.later", "m")
    );
    assert.ok(Date.now() >= later, "at the new time");
    assert.equal(stored(state, "flow.later.ended", "c")?.stage, "cancelled");
    assert.equal(
      await app.run(scheduled.moveTo("c", "send")),
      false,
      "an ended record does not move"
    );
  } finally {
    await app.close();
  }
});

const nightly = defineFlow({
  data: Schema.Struct({ fire: Schema.String }),
  description: "Runs the nightly report",
  flush: false,
  id: "nightly",
  leaseFor: "300 millis",
  retryStateFor: "200 millis",
  stages: {
    done: "end",
    report: {
      attempts: 3,
      label: "Write the report",
      next: ["done"],
      run: ({ fire }, { idempotencyKey }) =>
        call(send, { key: idempotencyKey, to: fire }).pipe(
          Effect.as(goto("done"))
        ),
    },
  },
  start: "report",
  worker: WORKER,
});

await test("a recurring job is one record per fire: a fire delivered twice runs once", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const app = await boot(nightly.layer, { ledger, state });
  try {
    // What the schedule's handler does with each fire: start a record keyed by the fire's time.
    const fire = "2026-12-08T03:00:00.000Z";
    assert.equal(
      await app.run(nightly.start(`report/${fire}`, { fire })),
      true
    );
    assert.equal(
      await app.run(nightly.start(`report/${fire}`, { fire })),
      false
    );
    await until("the report", () => effectsOf(ledger, "send").length === 1);
    assert.equal(
      await app.run(
        nightly.start("report/2026-12-09T03:00:00.000Z", { fire: "next" })
      ),
      true
    );
    await until(
      "the next night's report",
      () => effectsOf(ledger, "send").length === 2
    );
  } finally {
    await app.close();
  }
});
