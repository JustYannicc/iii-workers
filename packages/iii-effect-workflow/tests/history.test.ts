// Deleting an execution's history: only once it has ended, every record of it, and safe to ask
// again after a crash in the middle.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { Activity, DurableDeferred, Workflow } from "effect/workflow";
import { CallFailed, memoryState } from "iii-effect";
import { stateTake } from "iii-effect/state";
import { test } from "vitest";

import { History } from "../src/index.ts";
import type { StepNames } from "../src/index.ts";
import {
  attention,
  boot,
  bump,
  count,
  execution,
  keysIn,
  ran,
  until,
} from "./harness.ts";
import {
  Approval,
  Child,
  ChildLive,
  Order,
  OrderLive,
  Sleeper,
  SleeperLive,
} from "./workflows.ts";

const forget = (id: string, steps: StepNames) =>
  History.use((history) => history.forget(id, steps));

const isRun = (key: string) => key.startsWith("run/");

const ORDER = {
  activities: ["charge"],
  clocks: ["cool-off"],
  deferreds: ["approval"],
};
const SLEEPER = { activities: ["after nap"], clocks: ["nap"] };

const Held = Workflow.make("Held", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
});
/** Does one thing, which lasts until `over`. */
const heldUntil = (over: Effect.Effect<void>) =>
  Held.toLayer(() =>
    Activity.make({
      execute: bump("held").pipe(Effect.andThen(over)),
      name: "held",
    })
  );
const running = (id: string) => History.use((history) => history.isRunning(id));
const begun = (id: string) => History.use((history) => history.hasBegun(id));

test("an execution runs until it has settled, a process that died in between included", async () => {
  ran.clear();
  const state = memoryState();
  const first = await boot(heldUntil(Effect.never), { state });
  const id = await first.run(Held.execute({ id: "r1" }, { discard: true }));
  await until("it to begin", () => count("held") === 1);
  assert.equal(await first.run(running(id)), true);
  await first.close();
  // Its run row says a sweep will start it again.
  const second = await boot(heldUntil(Effect.void), { state });
  assert.equal(await second.run(running(id)), true);
  await second.sweep();
  await until("it to finish", () => keysIn(state, attention).length === 0);
  assert.equal(await second.run(running(id)), false);
  await second.close();
});

test("an execution has begun once its run was asked for, and stays so; one cut off before that begins when executed again", async () => {
  ran.clear();
  const state = memoryState();
  const worker = await boot(SleeperLive, { state });
  const nap = { id: "b1", nap: 3_600_000 };
  const id = await worker.run(Sleeper.executionId(nap));
  assert.equal(await worker.run(begun(id)), false);
  // What a crash leaves that comes after the `exec` record and before the run row.
  const slot = { key: "exec", scope: execution(id) };
  state("state::set", {
    ...slot,
    value: { id, payload: nap, workflow: Sleeper._tag },
  });
  await worker.sweep();
  assert.equal(await worker.run(begun(id)), false);

  await worker.run(Sleeper.execute(nap, { discard: true }));
  assert.equal(await worker.run(begun(id)), true);
  await until(
    "the sleep to begin",
    () =>
      keysIn(state, attention).some((key) => key.startsWith("clock/")) &&
      !keysIn(state, attention).some(isRun)
  );
  // Nothing of it is in flight now, and it waits all the same.
  assert.equal(await worker.run(running(id)), false);
  assert.equal(await worker.run(begun(id)), true);
  await worker.close();
});

test("a finished execution leaves nothing; one still waiting is left whole", async () => {
  ran.clear();
  const state = memoryState();
  const worker = await boot(OrderLive, { state });
  const id = await worker.run(Order.execute({ id: "h1" }, { discard: true }));
  await until(
    "the run to park on the approval",
    () =>
      keysIn(state, attention).length === 0 &&
      keysIn(state, execution(id)).includes("def/DurableClock/cool-off")
  );
  const before = keysIn(state, execution(id));
  assert.equal(await worker.run(forget(id, ORDER)), "not_ended");
  assert.deepEqual(keysIn(state, execution(id)), before);

  await worker.run(
    DurableDeferred.succeed(Approval, {
      token: DurableDeferred.tokenFromExecutionId(Approval, {
        executionId: id,
        workflow: Order,
      }),
      value: "ada",
    })
  );
  await worker.run(Order.execute({ id: "h1" }));
  await until("no rows left", () => keysIn(state, attention).length === 0);
  assert.equal(await worker.run(forget(id, ORDER)), "gone");
  assert.deepEqual(keysIn(state, execution(id)), []);
  // Nothing there any more is as good as gone.
  assert.equal(await worker.run(forget(id, ORDER)), "gone");
  await worker.close();
});

test("a cancelled sleep's clock goes too, so nothing of it is written when it would have rung", async () => {
  ran.clear();
  const state = memoryState();
  const worker = await boot(SleeperLive, { state });
  const id = await worker.run(
    Sleeper.execute({ id: "h2", nap: 300 }, { discard: true })
  );
  await until(
    "the sleep to begin",
    () =>
      keysIn(state, attention).some((key) => key.startsWith("clock/")) &&
      !keysIn(state, attention).some(isRun)
  );
  await worker.run(Sleeper.interrupt(id));
  await until(
    "the interrupt to settle",
    () => !keysIn(state, attention).some(isRun)
  );
  assert.equal(await worker.run(forget(id, SLEEPER)), "gone");
  // Past the time it would have rung: the timer's own sweep, and one more.
  await Effect.runPromise(Effect.sleep("500 millis"));
  await worker.sweep();
  assert.deepEqual(keysIn(state, attention), []);
  assert.deepEqual(keysIn(state, execution(id)), []);
  assert.equal(count("after nap"), 0);
  await worker.close();
});

test("a delete cut short is finished by asking again", async () => {
  ran.clear();
  const state = memoryState();
  let failing = false;
  const worker = await boot(SleeperLive, {
    engine: { retryJournalFor: "1 millis" },
    intercept: (made, proceed) =>
      failing &&
      made.functionId === stateTake.id &&
      JSON.stringify(made.payload).includes("DurableClock/nap")
        ? Effect.fail(
            new CallFailed({
              code: "function_not_found",
              functionId: made.functionId,
              message: "state is away",
            })
          )
        : proceed,
    state,
  });
  const id = await worker.run(
    Sleeper.execute({ id: "h3", nap: 1 }, { discard: true })
  );
  await worker.run(Sleeper.execute({ id: "h3", nap: 1 }).pipe(Effect.ignore));
  await until(
    "the sleeper to finish",
    () => count("after nap") === 1 && keysIn(state, attention).length === 0
  );
  failing = true;
  const cut = await worker.run(Effect.result(forget(id, SLEEPER)));
  assert.equal(cut._tag, "Failure");
  assert.ok(keysIn(state, execution(id)).includes("exec"));
  failing = false;
  assert.equal(await worker.run(forget(id, SLEEPER)), "gone");
  assert.deepEqual(keysIn(state, execution(id)), []);
  await worker.close();
});

test("an execution's history cannot go while it waits for its deferred", async () => {
  const state = memoryState();
  const worker = await boot(ChildLive, { state });
  const id = await worker.run(Child.execute({ id: "h4" }, { discard: true }));
  assert.equal(
    await worker.run(forget(id, { deferreds: ["approval"] })),
    "not_ended"
  );
  assert.ok(keysIn(state, execution(id)).includes("exec"));
  await worker.close();
});

test("with a step's name left out nothing is said to be gone, and the right names finish it", async () => {
  ran.clear();
  const state = memoryState();
  const worker = await boot(SleeperLive, { state });
  const id = await worker.run(
    Sleeper.execute({ id: "h5", nap: 1 }, { discard: true })
  );
  await until(
    "the sleeper to finish",
    () => count("after nap") === 1 && keysIn(state, attention).length === 0
  );
  assert.equal(await worker.run(forget(id, { clocks: ["nap"] })), "steps_left");
  assert.deepEqual(keysIn(state, execution(id)).toSorted(), [
    "act/after nap/1",
    "exec",
  ]);
  assert.equal(await worker.run(forget(id, SLEEPER)), "gone");
  assert.deepEqual(keysIn(state, execution(id)), []);
  await worker.close();
});
