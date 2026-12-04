// The engine in one process: steps are recorded once, replays read them, a deferred keeps its
// first value, an interrupt compensates, a child wakes its parent.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Cause, Effect, Exit, Layer, Option } from "effect";
import { DurableDeferred } from "effect/workflow";
import { memoryState } from "iii-effect";
import type { MemoryState } from "iii-effect";

import {
  attention,
  boot,
  count,
  execution,
  keysIn,
  ran,
  recordAt,
  until,
} from "./harness.ts";
import {
  Approval,
  Booking,
  BookingLive,
  Child,
  ChildLive,
  Order,
  OrderLive,
  Parent,
  ParentLive,
} from "./workflows.ts";

const approve = (
  workflow: typeof Order | typeof Child | typeof Booking,
  id: string,
  value: string
) =>
  Effect.gen(function* approveRun() {
    const executionId = yield* workflow.executionId({ id });
    const token = DurableDeferred.tokenFromExecutionId(Approval, {
      executionId,
      workflow,
    });
    yield* DurableDeferred.succeed(Approval, { token, value });
  });

const parkedOnApproval = (state: MemoryState, executionId: string) => () => {
  const exec = recordAt(state, execution(executionId), "exec");
  return (
    typeof exec === "object" &&
    exec !== null &&
    "result" in exec &&
    keysIn(state, attention).length === 0 &&
    recordAt(state, execution(executionId), "def/DurableClock/cool-off") !==
      undefined
  );
};

await test("an activity, a durable sleep and a deferred complete the workflow", async () => {
  ran.clear();
  const state = memoryState();
  const worker = await boot(OrderLive, { state });
  const payload = { id: "o1" };
  const executionId = await worker.run(
    Order.execute(payload, { discard: true })
  );
  await until(
    "the run to park on the approval",
    parkedOnApproval(state, executionId)
  );
  assert.equal(count("charge"), 1);

  await worker.run(approve(Order, "o1", "ada"));
  const result = await worker.run(Order.execute(payload));
  assert.equal(result, "o1: charged 42, approved by ada");
  // The body replayed on every wake; the activity ran once and was read back since.
  assert.ok(count("order body") >= 3);
  assert.equal(count("charge"), 1);
  await until("no rows left", () => keysIn(state, attention).length === 0);
  assert.deepEqual(keysIn(state, execution(executionId)).toSorted(), [
    "act/charge/1",
    "def/DurableClock/cool-off",
    "def/approval",
    "exec",
  ]);

  // Executing again joins the completed execution and runs nothing.
  const bodies = count("order body");
  assert.equal(await worker.run(Order.execute(payload)), result);
  assert.equal(count("order body"), bodies);
  await worker.close();
});

await test("a second completion keeps the first value; the same payload joins the same execution", async () => {
  ran.clear();
  const state = memoryState();
  const worker = await boot(OrderLive, { state });
  const payload = { id: "o2" };
  const first = await worker.run(Order.execute(payload, { discard: true }));
  const second = await worker.run(Order.execute(payload, { discard: true }));
  assert.equal(second, first);
  await until("the run to park", parkedOnApproval(state, first));

  await worker.run(approve(Order, "o2", "first"));
  await worker.run(approve(Order, "o2", "second"));
  const result = await worker.run(Order.execute(payload));
  assert.equal(result, "o2: charged 42, approved by first");
  assert.equal(count("charge"), 1);
  await until("no rows left", () => keysIn(state, attention).length === 0);
  await worker.close();
});

await test("interrupt runs the compensation and ends the execution interrupted", async () => {
  ran.clear();
  const state = memoryState();
  const worker = await boot(BookingLive, { state });
  const executionId = await worker.run(
    Booking.execute({ id: "b1" }, { discard: true })
  );
  await until(
    "the run to park",
    () => count("reserve") === 1 && keysIn(state, attention).length === 0
  );

  await worker.run(Booking.interrupt(executionId));
  await until("the interrupt to complete", () =>
    JSON.stringify(recordAt(state, execution(executionId), "exec")).includes(
      '"Complete"'
    )
  );
  const polled = await worker.run(Booking.poll(executionId));
  assert.ok(Option.isSome(polled) && polled.value._tag === "Complete");
  const { exit } = polled.value;
  assert.ok(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
  assert.equal(count("reserve"), 1);
  assert.equal(count("compensate reserve"), 1);
  await until("no rows left", () => keysIn(state, attention).length === 0);
  await worker.close();
});

await test("a child's completion wakes its parent", async () => {
  ran.clear();
  const state = memoryState();
  const worker = await boot(Layer.mergeAll(ParentLive, ChildLive), { state });
  const parentId = await worker.run(
    Parent.execute({ id: "p1" }, { discard: true })
  );
  const childId = await worker.run(Child.executionId({ id: "child-of-p1" }));
  await until("the parent link", () =>
    keysIn(state, attention).includes(`parent/${childId}/${parentId}`)
  );
  await until("both to park", () =>
    keysIn(state, attention).every((key) => key.startsWith("parent/"))
  );

  await worker.run(approve(Child, "child-of-p1", "first"));
  const result = await worker.run(Parent.execute({ id: "p1" }));
  assert.equal(result, 'parent got "first"');
  await until(
    "the parent link to go",
    () => keysIn(state, attention).length === 0
  );
  await worker.close();
});

await test("each execution's records live in a scope of its own", async () => {
  ran.clear();
  const state = memoryState();
  const worker = await boot(OrderLive, { state });
  const first = await worker.run(
    Order.execute({ id: "s1" }, { discard: true })
  );
  const second = await worker.run(
    Order.execute({ id: "s2" }, { discard: true })
  );
  await until("both to park", () =>
    [first, second].every((id) => parkedOnApproval(state, id)())
  );
  for (const id of [first, second]) {
    assert.match(execution(id), /^workflow\.test\/[0-9a-f]{32}$/u);
    assert.deepEqual(keysIn(state, execution(id)).toSorted(), [
      "act/charge/1",
      "def/DurableClock/cool-off",
      "exec",
    ]);
  }
  // Nothing in the base scope itself: a run's history is one scope, read on its own.
  assert.deepEqual(keysIn(state, "workflow.test"), []);
  await worker.close();
});
