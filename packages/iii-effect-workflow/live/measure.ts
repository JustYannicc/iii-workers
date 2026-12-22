// Measures the state journal on the engine in III_URL: whether `<base>/<execution id>` scopes are
// accepted and listed, what 2,000 of them do to `state::get` and `compare-and-set`, and what a
// journal write costs with and without flush. Claims private scopes, so it
// runs only where III_LIVE_RESTARTABLE equals III_URL and with III_LIVE_ALLOW_RESIDUE=1.
//   III_URL=<engine url> III_LIVE_RESTARTABLE=<engine url> III_LIVE_ALLOW_RESIDUE=1 OTEL_ENABLED=false node live/measure.ts
import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";

import { Duration, Effect, Exit, Layer, Option, Scope } from "effect";
import { layer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { scopes } from "../src/index.ts";
import { makeStateJournal } from "../src/journal.ts";
import type { Journal } from "../src/journal.ts";
import { slotsOf, tables } from "../src/records.ts";
import { clearJournal, connect } from "./driver.ts";

const url = process.env.III_URL;
if (
  url === undefined ||
  process.env.III_LIVE_RESTARTABLE !== url ||
  process.env.III_LIVE_ALLOW_RESIDUE !== "1"
) {
  console.error(
    "refusing: this claims a state namespace for good; set III_LIVE_RESTARTABLE to III_URL and III_LIVE_ALLOW_RESIDUE=1"
  );
  process.exit(2);
}

const name = "workflow-measure";
const base = `workflow.${name}`;
const slots = slotsOf(base);
const SCOPES = 2000;
const SAMPLES = 200;
const say = (line: string) => {
  console.log(line);
};
const hex = () => randomBytes(16).toString("hex");

const median = (values: number[]) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
};
const p95 = (values: number[]) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length * 0.95)] ??
  Number.NaN;
const ms = (value: number) => `${value.toFixed(2)} ms`;

/** Time `step` SAMPLES times in a row. */
const timed = (step: (index: number) => Effect.Effect<unknown, unknown>) =>
  Effect.gen(function* timeSteps() {
    const samples: number[] = [];
    for (let index = 0; index < SAMPLES; index += 1) {
      const started = performance.now();
      yield* step(index);
      samples.push(performance.now() - started);
    }
    return samples;
  });

const record = (id: string) => ({ id, payload: {}, workflow: "Measure" });
const step = { exit: Exit.void };

// The five records a finished order leaves in its scope.
const finishedRun = (journal: Journal) => (id: string) =>
  Effect.gen(function* writeRun() {
    yield* journal.create(tables.executions, slots.execution(id), record(id));
    for (const slot of [
      slots.activity(id, "charge", 1),
      slots.activity(id, "ship", 1),
      slots.deferred(id, "DurableClock/cool-off"),
      slots.deferred(id, "approval"),
    ]) {
      yield* journal.create(tables.steps, slot, step);
    }
  });

const readAndSwap = (journal: Journal, id: string) =>
  Effect.gen(function* measureReads() {
    const slot = slots.execution(id);
    yield* journal.create(tables.executions, slot, record(id));
    const gets = yield* timed(() => journal.get(tables.executions, slot));
    const swaps = yield* timed((index) =>
      journal.swap(
        tables.executions,
        slot,
        { ...record(id), ...(index % 2 === 0 ? {} : { result: index - 1 }) },
        { ...record(id), ...(index % 2 === 0 ? { result: index } : {}) }
      )
    );
    return `get median ${ms(median(gets))} p95 ${ms(p95(gets))}; compare-and-set median ${ms(median(swaps))} p95 ${ms(p95(swaps))}`;
  });

const program = Effect.gen(function* measure() {
  const plain = yield* makeStateJournal({
    base,
    flush: false,
    retryFor: Duration.seconds(5),
    timeout: Duration.seconds(10),
    worker: name,
  });
  const flushed = yield* makeStateJournal({
    base,
    flush: true,
    retryFor: Duration.seconds(5),
    timeout: Duration.seconds(10),
    worker: name,
  });

  const probe = hex();
  yield* plain.create(tables.steps, slots.deferred(probe, "probe"), step);
  const back = yield* plain.get(tables.steps, slots.deferred(probe, "probe"));
  say(
    `scope ${slots.ofExecution(probe)}: written and read back: ${Option.isSome(back)}`
  );

  say(`before: ${yield* readAndSwap(plain, hex())}`);

  say(`writing ${SCOPES} execution scopes of 5 keys each`);
  const started = performance.now();
  yield* Effect.forEach(
    Array.from({ length: SCOPES }, hex),
    finishedRun(plain),
    {
      concurrency: 50,
    }
  );
  say(`written in ${ms(performance.now() - started)}`);
  // Every one of those scopes is dirty until the next periodic save: only older state releases flush them together.
  const first = performance.now();
  const firstSlot = slots.deferred(hex(), "first");
  yield* flushed.create(tables.steps, firstSlot, step);
  say(
    `one flushed write while ${SCOPES} scopes are dirty: ${ms(performance.now() - first)}`
  );
  say(`right after: ${yield* readAndSwap(plain, hex())}`);
  yield* Effect.sleep("7 seconds");
  say(`after the periodic save: ${yield* readAndSwap(plain, hex())}`);

  yield* flushed.remove(firstSlot);
  const id = hex();
  const without = yield* timed((index) =>
    plain.create(tables.steps, slots.activity(id, "w", index), step)
  );
  const privateId = hex();
  const withFlush = yield* timed((index) =>
    flushed.create(tables.steps, slots.activity(privateId, "f", index), step)
  );
  for (let index = 0; index < SAMPLES; index += 1) {
    yield* flushed.remove(slots.activity(privateId, "f", index));
  }
  say(
    `journal write (set-if-absent), ${SAMPLES} each: without flush median ${ms(median(without))} p95 ${ms(p95(without))}; with flush median ${ms(median(withFlush))} p95 ${ms(p95(withFlush))}`
  );
});

const scope = Effect.runSync(Scope.make());
const context = await Effect.runPromise(
  Layer.buildWithScope(
    layer({
      description: "Measures the workflow journal.",
      name,
      url,
      version: "0.0.0-live",
    }),
    scope
  )
);
const runIn = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
  await Effect.runPromise(effect.pipe(Effect.provideContext(context)));
let failed = false;
try {
  await runIn(program);
} catch (error) {
  failed = true;
  say(`FAIL ${String(error)}`);
} finally {
  await Effect.runPromise(Scope.close(scope, Exit.void));
  const driver = await connect(`${name}-driver`, url);
  const removed = await clearJournal(driver, name);
  say(
    `removed ${removed.keys} keys from ${removed.scopes} scopes, ${removed.left.length} left (${scopes({ worker: name }).attention} and ${base}/…)`
  );
  await driver.close();
  process.exit(failed || removed.left.length > 0 ? 1 : 0);
}
