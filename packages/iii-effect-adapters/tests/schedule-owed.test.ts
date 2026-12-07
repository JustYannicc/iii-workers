// The owed catch-up, stepped one Effect operation at a time so a waiter can be interrupted at
// every point up to parking on the gate, including between recording itself and arming its
// cleanup.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit, Fiber, Option, Semaphore } from "effect";
import type { Scheduler } from "effect";

import { makeOwed } from "../src/schedule-owed.ts";

const DAY_3 = new Date("2026-12-03T04:00:00Z");
const DAY_4 = new Date("2026-12-04T04:00:00Z");

// A scheduler that yields after every operation and runs nothing until stepped.
const stepping = () => {
  const tasks: (() => void)[] = [];
  const scheduler: Scheduler.Scheduler = {
    executionMode: "async",
    makeDispatcher: () => ({
      flush: () => {
        for (
          let task = tasks.shift();
          task !== undefined;
          task = tasks.shift()
        ) {
          task();
        }
      },
      scheduleTask: (task) => {
        tasks.push(task);
      },
    }),
    shouldYield: () => true,
  };
  const step = () => {
    const task = tasks.shift();
    task?.();
    return task !== undefined;
  };
  return { pending: () => tasks.length > 0, scheduler, step };
};

// A waiter that meets a held gate and is interrupted after `steps` operations. Answers how many
// steps it had left, so the caller knows when every point has been tried.
const interruptedAfter = (steps: number) => {
  const running = Semaphore.makeUnsafe(1);
  const owed = Effect.runSync(makeOwed(running));
  const ran: string[] = [];
  const run = (at: Date) =>
    Effect.sync(() => {
      ran.push(at.toISOString());
    });
  // A run holds the gate.
  Effect.runSync(Semaphore.take(running, 1));
  const { pending, scheduler, step } = stepping();
  const waiter = Effect.runFork(owed.owe(DAY_3, run), { scheduler });
  let taken = 0;
  while (taken < steps && step()) {
    taken += 1;
  }
  const left = pending() ? 1 : 0;
  waiter.interruptUnsafe();
  while (step()) {
    // Lets the interruption and the cleanup it arms run.
  }
  const exit = waiter.pollUnsafe();
  assert.ok(exit !== undefined && Exit.hasInterrupts(exit), `step ${steps}`);
  // Whatever point it was stopped at, it leaves nothing owed and no waiter behind: the run ends,
  // and the next missed fire runs.
  assert.deepEqual(
    Effect.runSync(owed.pending),
    Option.none(),
    `step ${steps}`
  );
  Effect.runSync(Semaphore.release(running, 1));
  const next = Effect.runSync(owed.owe(DAY_4, run));
  assert.deepEqual(next, Option.some(DAY_4), `step ${steps}`);
  assert.deepEqual(ran, [DAY_4.toISOString()], `step ${steps}`);
  return left;
};

await test("a waiter interrupted at any point leaves no waiter behind, and the next missed fire runs", () => {
  let steps = 0;
  // Every point up to the waiter parking on the gate, and once parked.
  while (interruptedAfter(steps) > 0) {
    steps += 1;
  }
  assert.ok(steps > 3, `only ${steps} points were tried`);
});

await test("claims made while a waiter waits move it to the latest fire, which runs once", async () => {
  const running = Semaphore.makeUnsafe(1);
  const owed = Effect.runSync(makeOwed(running));
  const ran: string[] = [];
  const run = (at: Date) =>
    Effect.sync(() => {
      ran.push(at.toISOString());
    });
  Effect.runSync(Semaphore.take(running, 1));
  const waiter = Effect.runFork(owed.owe(DAY_3, run));
  await Effect.runPromise(Effect.yieldNow);
  const joined = await Effect.runPromise(owed.owe(DAY_4, run));
  assert.deepEqual(joined, Option.none());
  Effect.runSync(Semaphore.release(running, 1));
  const exit = await Effect.runPromise(Fiber.await(waiter));
  assert.deepEqual(exit, Exit.succeed(Option.some(DAY_4)));
  assert.deepEqual(ran, [DAY_4.toISOString()]);
});
