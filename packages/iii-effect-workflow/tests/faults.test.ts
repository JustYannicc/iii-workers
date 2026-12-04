// The store misbehaving: a wake racing a run that settles, a state worker that fails for a
// while, and the flush option. Each wraps the in-memory state worker to record, fail or hold calls.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { Effect, Schema } from "effect";
import { Activity, DurableDeferred, Workflow } from "effect/workflow";
import { implement, memoryState, serve } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { stateSwap, stateTake } from "iii-effect/state";

import {
  attention,
  boot,
  bump,
  count,
  execution,
  keysIn,
  ran,
  recordAt,
  stateWith,
  until,
  WORKER,
} from "./harness.ts";
import type { StateCall } from "./harness.ts";
import { Approval, Child, ChildLive, Order, OrderLive } from "./workflows.ts";

const approveChild = (id: string, value: string) =>
  Effect.gen(function* approveChildRun() {
    const executionId = yield* Child.executionId({ id });
    const token = DurableDeferred.tokenFromExecutionId(Approval, {
      executionId,
      workflow: Child,
    });
    yield* DurableDeferred.succeed(Approval, { token, value });
  });

const indexOf = (calls: StateCall[], fn: string, key: string, from = 0) =>
  calls.findIndex(
    (call, at) => at >= from && call.fn === fn && call.key === key
  );

// A state call the wrapper passed on, answered by `real` once `release` resolves.
const holding = (
  real: MemoryState,
  entered: PromiseWithResolvers<undefined>,
  release: PromiseWithResolvers<undefined>
) =>
  serve(
    implement(stateTake, (slot) =>
      Effect.promise(async () => {
        entered.resolve(undefined);
        await release.promise;
        return real(stateTake.id, slot)?.value;
      })
    ),
    implement(stateSwap, (input) =>
      Effect.promise(async () => {
        entered.resolve(undefined);
        await release.promise;
        return Schema.decodeUnknownSync(stateSwap.output)(
          real(stateSwap.id, input)?.value
        );
      })
    )
  );

await test("a wake that arrives while a parked run deletes its row writes the row again after the delete", async () => {
  const real = memoryState();
  const calls: StateCall[] = [];
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  let held = false;
  const state = stateWith(real, (seen) => {
    calls.push(seen);
    if (!held && seen.fn === "delete" && seen.key.startsWith("run/")) {
      held = true;
      return false;
    }
    return true;
  });
  const worker = await boot(ChildLive, {
    standIns: holding(real, entered, release),
    state,
  });
  const id = await worker.run(Child.execute({ id: "r1" }, { discard: true }));
  await entered.promise;

  const approved = worker.run(approveChild("r1", "late"));
  await sleep(20);
  // The wake waits for the delete: its row must not be the one deleted.
  assert.equal(indexOf(calls, "compare-and-set", "def/approval"), -1);
  release.resolve(undefined);
  await approved;
  assert.equal(await worker.run(Child.execute({ id: "r1" })), "late");

  const deleted = indexOf(calls, "delete", `run/${id}`);
  const rewritten = indexOf(calls, "compare-and-set", `run/${id}`, deleted);
  const recorded = indexOf(calls, "compare-and-set", "def/approval");
  assert.ok(deleted < rewritten && rewritten < recorded);
  await until("no rows left", () => keysIn(real, attention).length === 0);
  await worker.close();
});

await test("a wake that arrives while a run records its suspension replays it", async () => {
  const real = memoryState();
  const calls: StateCall[] = [];
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  let writes = 0;
  const state = stateWith(real, (seen) => {
    calls.push(seen);
    if (seen.fn === "compare-and-set" && seen.key === "exec") {
      writes += 1;
      // The first write creates the execution, the second records the suspension.
      return writes !== 2;
    }
    return true;
  });
  const worker = await boot(ChildLive, {
    standIns: holding(real, entered, release),
    state,
  });
  const id = await worker.run(Child.execute({ id: "r2" }, { discard: true }));
  await entered.promise;
  await worker.run(approveChild("r2", "queued"));
  release.resolve(undefined);
  assert.equal(await worker.run(Child.execute({ id: "r2" })), "queued");
  // The row stayed through the replay and went once, at completion.
  const deletes = calls.filter(
    (call) => call.fn === "delete" && call.key === `run/${id}`
  );
  assert.equal(deletes.length, 1);
  await worker.close();
});

const outage = { down: false, failNext: 0, mode: "none" };

const Fragile = Workflow.make("Fragile", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
  success: Schema.String,
});
const FragileLive = Fragile.toLayer(() =>
  Effect.gen(function* fragile() {
    yield* Activity.make({
      // The store goes down just as the step's result is about to be recorded.
      execute: bump("step").pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            outage.failNext = outage.mode === "blip" ? 3 : 0;
            outage.down = outage.mode === "down";
          })
        )
      ),
      name: "step",
    });
    return "done";
  })
);

// A state worker restarting answers function_not_found, as a wrapper passing the call on does.
const flaky = (real: MemoryState) =>
  stateWith(real, () => {
    if (outage.down || outage.failNext > 0) {
      outage.failNext = Math.max(0, outage.failNext - 1);
      return false;
    }
    return true;
  });

await test("a state outage the retries outlast is invisible to the workflow", async () => {
  ran.clear();
  Object.assign(outage, { down: false, failNext: 0, mode: "blip" });
  const worker = await boot(FragileLive, {
    engine: { retryJournalFor: "5 seconds" },
    state: flaky(memoryState()),
  });
  assert.equal(await worker.run(Fragile.execute({ id: "f1" })), "done");
  assert.equal(count("step"), 1);
  await worker.close();
});

await test("a longer state outage stops the run without a result; a sweep finishes it", async () => {
  ran.clear();
  const real = memoryState();
  Object.assign(outage, { down: false, failNext: 0, mode: "down" });
  const worker = await boot(FragileLive, {
    engine: { retryJournalFor: "200 millis" },
    state: flaky(real),
  });
  const id = await worker.run(Fragile.execute({ id: "f2" }, { discard: true }));
  await until("the step to run", () => count("step") === 1);
  await sleep(600);
  // Not a failure of the workflow: no result at all, and the run row waits for a sweep.
  assert.deepEqual(recordAt(real, execution(id), "exec"), {
    id,
    payload: { id: "f2" },
    workflow: "Fragile",
  });
  assert.deepEqual(keysIn(real, attention), [`run/${id}`]);

  Object.assign(outage, { down: false, mode: "none" });
  assert.deepEqual(await worker.sweep(), {
    clocks: 0,
    parents: 0,
    runs: 1,
    stuck: 0,
  });
  assert.equal(await worker.run(Fragile.execute({ id: "f2" })), "done");
  assert.equal(count("step"), 2);
  await worker.close();
});

await test("flush is on by default: it claims a private scope once and flushes after every write", async () => {
  ran.clear();
  const real = memoryState();
  const calls: StateCall[] = [];
  const claims: unknown[] = [];
  let flushes = 0;
  const recorded = stateWith(real, (seen) => {
    calls.push(seen);
    return true;
  });
  const state: MemoryState = (functionId, payload) => {
    if (functionId === "state::claim-namespace") {
      claims.push(payload);
      return { value: { claimed: true } };
    }
    if (functionId === `${WORKER}::state::compare-and-set`) {
      flushes += 1;
      return { value: { durable: true, swapped: true } };
    }
    return recorded(functionId, payload);
  };
  const worker = await boot(OrderLive, { defaults: true, state });
  const executionId = await worker.run(
    Order.execute({ id: "o-flush" }, { discard: true })
  );
  await until(
    "the run to park",
    () =>
      recordAt(real, execution(executionId), "def/DurableClock/cool-off") !==
        undefined && keysIn(real, attention).length === 0
  );
  assert.deepEqual(claims, [
    { functions_prefix: WORKER, scopes: ["workflow.test.flush"] },
  ]);
  const writes = calls.filter((call) =>
    ["compare-and-set", "delete", "set"].includes(call.fn)
  ).length;
  assert.equal(flushes, writes);
  await worker.close();
});
