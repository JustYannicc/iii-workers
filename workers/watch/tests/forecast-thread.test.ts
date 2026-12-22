import assert from "node:assert/strict";
import { once } from "node:events";
import { MessageChannel, Worker } from "node:worker_threads";

import { Effect, Redacted } from "effect";
import { test } from "vitest";

import {
  isForecastData,
  planLimits,
  runForecastThread,
  threadRead,
} from "../src/forecast-thread.ts";
import type { ForecastData } from "../src/forecast-thread.ts";

// Nothing listens on port 1 of the loopback address: connecting is refused.
const unreachable = Redacted.make(
  "postgres://reader:planted-forecast-secret@127.0.0.1:1/postgres"
);
const data: ForecastData = {
  role: "watch-forecast",
  database: Redacted.value(unreachable),
  teamSizes: [8],
};

test("a thread whose read fails replies only that it failed", async () => {
  const { port1, port2 } = new MessageChannel();
  const reply = once(port2, "message");
  runForecastThread(data, port1);
  assert.deepEqual(await reply, [{ ok: false }]);
  port1.close();
  port2.close();
});

test("only a forecast thread's data starts one", () => {
  assert.ok(isForecastData(data));
  for (const other of [
    undefined,
    {},
    { ...data, role: "events-recorder" },
    { ...data, teamSizes: ["8"] },
    { ...data, admittedThrough: "68" },
    { ...data, minimumMode: "always" },
  ]) {
    assert.ok(!isForecastData(other));
  }
});

// Watch's own entry, started as a thread, exactly as it starts one.
const spawn = (started: Worker[]) => (thread: ForecastData) => {
  const worker = new Worker(new URL("../src/index.ts", import.meta.url), {
    env: {},
    execArgv: [],
    resourceLimits: planLimits,
    workerData: thread,
  });
  started.push(worker);
  return worker;
};

test("through the worker's own entry, a failed read is WatchUnavailable with fixed words", async () => {
  const started: Worker[] = [];
  const failure = await Effect.runPromise(
    Effect.flip(threadRead(unreachable, spawn(started))({ teamSizes: [8] }))
  );
  assert.equal(failure._tag, "WatchUnavailable");
  assert.equal(failure.message, "Projection unavailable");
  assert.ok(!JSON.stringify(failure).includes("planted-forecast-secret"));
  assert.equal(started.length, 1);
});

test("the admitted window cutoff accompanies the request into the planning thread", async () => {
  const started: ForecastData[] = [];
  const read = threadRead(unreachable, (request) => {
    started.push(request);
    throw new Error("Stop before connecting");
  });
  await Effect.runPromise(
    Effect.flip(
      read({ teamSizes: [8], admittedThrough: 68, minimumMode: "only" })
    )
  );
  assert.deepEqual(started, [
    { ...data, admittedThrough: 68, minimumMode: "only" },
  ]);
});

test("a thread that cannot start, or stops before answering, is WatchUnavailable", async () => {
  const failures = await Effect.runPromise(
    Effect.all([
      Effect.flip(
        threadRead(unreachable, () => {
          throw new Error("planted-forecast-secret");
        })({ teamSizes: [] })
      ),
      Effect.flip(
        threadRead(
          unreachable,
          () => new Worker("process.exit(0)", { eval: true })
        )({ teamSizes: [] })
      ),
    ])
  );
  for (const failure of failures) {
    assert.equal(failure.message, "Projection unavailable");
  }
});

test("an interrupted read ends its thread", async () => {
  const exited = Promise.withResolvers<number>();
  let started = 0;
  const slow = () => {
    started += 1;
    const worker = new Worker("setInterval(() => {}, 1000)", { eval: true });
    worker.once("exit", exited.resolve);
    return worker;
  };
  await Effect.runPromise(
    threadRead(
      unreachable,
      slow
    )({ teamSizes: [] }).pipe(Effect.timeout("10 millis"), Effect.ignore)
  );
  // The script never stops by itself, so any exit is the thread being
  // ended: 1 when it was running, 0 when ended before it began.
  assert.ok([0, 1].includes(await exited.promise));
  assert.equal(started, 1);
});

test("a thread that answered is ended, even one that would keep running", async () => {
  const exited = Promise.withResolvers<number>();
  const answer = { asOf: null, enrolled: 3, stages: [] };
  const lingering = () => {
    const worker = new Worker(
      `const { parentPort } = require("node:worker_threads");
       parentPort.postMessage(${JSON.stringify({ ok: true, value: answer })});
       setInterval(() => {}, 1000);`,
      { eval: true }
    );
    worker.once("exit", exited.resolve);
    return worker;
  };
  const value = await Effect.runPromise(
    threadRead(unreachable, lingering)({ teamSizes: [] })
  );
  assert.deepEqual(value, answer);
  // It keeps running unless ended; it had started, since it answered.
  assert.equal(await exited.promise, 1);
});
