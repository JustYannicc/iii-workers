// A lost answer at each write to the attention scope (run, clock and parent rows), at the failure
// counters and at the interrupt signal: the store applied the call, the journal saw a timeout.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Cause, Effect, Exit, Layer, Option, Schema } from "effect";
import { Activity, DurableDeferred, Workflow } from "effect/workflow";
import { memoryState } from "iii-effect";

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
} from "./harness.ts";
import { creating, deleting, field, loseFirst, swapping } from "./lost.ts";
import type { Loss } from "./lost.ts";
import { Approval, Child, ChildLive, Parent, ParentLive } from "./workflows.ts";

const is = (key: string) => (seen: string) => seen === key;
const startsWith = (prefix: string) => (seen: string) =>
  seen.startsWith(prefix);
const retried = (loss: Loss) => () => loss.answers.length >= 2;
const completed = (value: unknown) =>
  field(field(value, "result"), "_tag") === "Complete";
const quiet = { clocks: 0, parents: 0, runs: 0, stuck: 0 };

const Once = Workflow.make("Once", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
  success: Schema.String,
});
const OnceLive = Once.toLayer(() =>
  Effect.gen(function* once() {
    yield* bump("once body");
    yield* Activity.make({ execute: bump("step"), name: "step" });
    return "done";
  })
);

await test("run row written, answer lost: the retry finds its own row; the run starts once and the row goes", async () => {
  ran.clear();
  const state = memoryState();
  const loss = loseFirst(creating(startsWith("run/")));
  const worker = await boot(OnceLive, { intercept: loss.intercept, state });
  assert.equal(await worker.run(Once.execute({ id: "r1" })), "done");
  assert.ok(loss.lost());
  assert.equal(count("once body"), 1);
  assert.equal(count("step"), 1);
  await until("no rows left", () => keysIn(state, attention).length === 0);
  assert.deepEqual(await worker.sweep(), quiet);
  await worker.close();
});

const approveChild = (executionId: string, value: string) =>
  DurableDeferred.succeed(Approval, {
    token: DurableDeferred.tokenFromExecutionId(Approval, {
      executionId,
      workflow: Child,
    }),
    value,
  });

await test("run row and deferred both written, answers lost: the completer succeeds and the run completes without a sweep", async () => {
  const state = memoryState();
  const armed = { on: false };
  const run = loseFirst(
    (sent) => armed.on && creating(startsWith("run/"))(sent)
  );
  const def = loseFirst(creating(is("def/approval")));
  const worker = await boot(ChildLive, {
    intercept: (made, proceed) =>
      run.intercept(made, def.intercept(made, proceed)),
    state,
  });
  const id = await worker.run(Child.execute({ id: "r2" }, { discard: true }));
  await until("the run to park", () => keysIn(state, attention).length === 0);
  armed.on = true;
  await worker.run(approveChild(id, "landed"));
  assert.ok(run.lost() && def.lost());
  await until("the run to complete", () =>
    completed(recordAt(state, execution(id), "exec"))
  );
  assert.equal(await worker.run(Child.execute({ id: "r2" })), "landed");
  await until("no rows left", () => keysIn(state, attention).length === 0);
  await worker.close();
});

await test("parent row written, answer lost: the retry finds its own row; the child wakes the parent and the row goes", async () => {
  const state = memoryState();
  const loss = loseFirst(creating(startsWith("parent/")));
  const worker = await boot(Layer.mergeAll(ParentLive, ChildLive), {
    intercept: loss.intercept,
    state,
  });
  await worker.run(Parent.execute({ id: "pa1" }, { discard: true }));
  const childId = await worker.run(Child.executionId({ id: "child-of-pa1" }));
  await until("both to park", () =>
    keysIn(state, attention).every((key) => key.startsWith("parent/"))
  );
  assert.ok(loss.lost());
  await worker.run(approveChild(childId, "first"));
  assert.equal(
    await worker.run(Parent.execute({ id: "pa1" })),
    'parent got "first"'
  );
  await until("no rows left", () => keysIn(state, attention).length === 0);
  assert.deepEqual(await worker.sweep(), quiet);
  await worker.close();
});

await test("parent row deleted after the wake, answer lost: the retried delete answers null; no sweep wakes the parent again", async () => {
  const state = memoryState();
  const loss = loseFirst(deleting(startsWith("parent/")));
  const worker = await boot(Layer.mergeAll(ParentLive, ChildLive), {
    intercept: loss.intercept,
    state,
  });
  await worker.run(Parent.execute({ id: "pa2" }, { discard: true }));
  const childId = await worker.run(Child.executionId({ id: "child-of-pa2" }));
  await until("both to park", () =>
    keysIn(state, attention).every((key) => key.startsWith("parent/"))
  );
  await worker.run(approveChild(childId, "first"));
  assert.equal(
    await worker.run(Parent.execute({ id: "pa2" })),
    'parent got "first"'
  );
  await until("the retry", retried(loss));
  assert.equal(loss.answers[1], null);
  await until("no rows left", () => keysIn(state, attention).length === 0);
  assert.deepEqual(await worker.sweep(), quiet);
  await worker.close();
});

await test("run row of a completion for no execution deleted by a sweep, answer lost: the retry answers null; the next sweep finds nothing", async () => {
  const state = memoryState();
  const loss = loseFirst(deleting(startsWith("run/")));
  const worker = await boot(ChildLive, { intercept: loss.intercept, state });
  const id = await worker.run(Child.executionId({ id: "never-started" }));
  await worker.run(approveChild(id, "early"));
  assert.deepEqual(keysIn(state, attention), [`run/${id}`]);
  assert.deepEqual(await worker.sweep(), quiet);
  assert.ok(loss.lost());
  await until("the retry", retried(loss));
  assert.equal(loss.answers[1], null);
  assert.deepEqual(keysIn(state, attention), []);
  assert.deepEqual(await worker.sweep(), quiet);
  await worker.close();
});

// The first activity waits for the test, so an interrupt arrives while the run is in flight.
const gate = {
  entered: Promise.withResolvers<undefined>(),
  open: Promise.withResolvers<undefined>(),
};
const Gated = Workflow.make("Gated", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
  success: Schema.String,
});
const GatedLive = Gated.toLayer(() =>
  Effect.gen(function* gated() {
    yield* Activity.make({
      execute: bump("first").pipe(
        Effect.andThen(
          Effect.promise(async () => {
            gate.entered.resolve(undefined);
            await gate.open.promise;
          })
        )
      ),
      name: "first",
    });
    yield* Activity.make({ execute: bump("second"), name: "second" });
    return "done";
  })
);

/** Interrupt `Gated` mid-activity with `loss` on: it must end interrupted, `second` never run. */
const interruptInFlight = async (loss: Loss, name: string) => {
  ran.clear();
  gate.entered = Promise.withResolvers();
  gate.open = Promise.withResolvers();
  const state = memoryState();
  const worker = await boot(GatedLive, { intercept: loss.intercept, state });
  const id = await worker.run(Gated.execute({ id: name }, { discard: true }));
  await gate.entered.promise;
  await worker.run(Gated.interrupt(id));
  assert.ok(loss.lost());
  gate.open.resolve(undefined);
  await until("the execution to complete", () =>
    completed(recordAt(state, execution(id), "exec"))
  );
  const polled = await worker.run(Gated.poll(id));
  assert.ok(Option.isSome(polled) && polled.value._tag === "Complete");
  const { exit } = polled.value;
  assert.ok(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
  assert.equal(count("first"), 1);
  assert.equal(count("second"), 0);
  await until("no rows left", () => keysIn(state, attention).length === 0);
  await worker.close();
};

await test("interrupt signal recorded while the run is in flight, answer lost: the run still stops; the next activity never runs", async () => {
  await interruptInFlight(
    loseFirst(creating(is("def/Workflow/InterruptSignal"))),
    "i1"
  );
});

await test("run row turned explicit by an interrupt, answer lost: the run still stops; the next activity never runs", async () => {
  await interruptInFlight(
    loseFirst(
      swapping(
        startsWith("run/"),
        (value) => field(value, "mode") === "explicit"
      )
    ),
    "i2"
  );
});

const Poisoned = Workflow.make("Poisoned", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
  success: Schema.String,
});
const PoisonedLive = Poisoned.toLayer(() =>
  Effect.gen(function* poisoned() {
    yield* Activity.make({ execute: bump("poisoned step"), name: "step" });
    return "done";
  })
);

/** `Poisoned` with its activity's record refused until `fault.on` is false, and `loss` on top. */
const poisoned = async (loss: Loss, fault: { on: boolean }) => {
  ran.clear();
  const real = memoryState();
  const state = stateWith(
    real,
    (seen) =>
      !(fault.on && seen.fn === "compare-and-set" && seen.key === "act/step/1")
  );
  const worker = await boot(PoisonedLive, {
    engine: { retryJournalFor: "300 millis", stuckAfter: 3, sweep: false },
    intercept: loss.intercept,
    state,
  });
  const id = await worker.run(
    Poisoned.execute({ id: "s1" }, { discard: true })
  );
  const row = () => recordAt(real, attention, `run/${id}`);
  const failures = (n: number) => () => field(row(), "failures") === n;
  return { failures, id, real, row, worker };
};

await test("failed run counted, answer lost: counted once, not twice; stuck only at the limit", async () => {
  const fault = { on: true };
  const loss = loseFirst(
    swapping(startsWith("run/"), (value) => field(value, "failures") === 1)
  );
  const { failures, id, row, worker } = await poisoned(loss, fault);
  await until("the first failed run to be counted", failures(1));
  await until("the retry", retried(loss));
  assert.equal(field(row(), "failures"), 1);
  assert.equal(field(row(), "stuck"), undefined);
  for (const n of [2, 3]) {
    // oxlint-disable-next-line no-await-in-loop -- each sweep replays the previous failure
    const swept = await worker.sweep();
    assert.equal(swept.runs, 1);
    // oxlint-disable-next-line no-await-in-loop -- the run settles before the next sweep
    await until(`failed run ${n} to be counted`, failures(n));
  }
  assert.deepEqual(row(), {
    error: "function_not_found",
    failures: 3,
    id,
    kind: "run",
    mode: "automatic",
    stuck: true,
    workflow: "Poisoned",
  });
  assert.equal(count("poisoned step"), 3);
  await worker.close();
});

await test("run marked stuck, answer lost: marked once; the sweep skips it and resume still clears it", async () => {
  const fault = { on: true };
  const loss = loseFirst(
    swapping(startsWith("run/"), (value) => field(value, "stuck") === true)
  );
  const { failures, real, row, worker } = await poisoned(loss, fault);
  await until("the first failed run to be counted", failures(1));
  for (const n of [2, 3]) {
    // oxlint-disable-next-line no-await-in-loop -- each sweep replays the previous failure
    await worker.sweep();
    // oxlint-disable-next-line no-await-in-loop -- the run settles before the next sweep
    await until(`failed run ${n} to be counted`, failures(n));
  }
  await until("the retry", retried(loss));
  assert.ok(loss.lost());
  assert.equal(field(row(), "failures"), 3);
  assert.equal(field(row(), "stuck"), true);
  assert.deepEqual(await worker.sweep(), { ...quiet, stuck: 1 });

  fault.on = false;
  const id = String(field(row(), "id"));
  await worker.run(Poisoned.resume(id));
  assert.equal(await worker.run(Poisoned.execute({ id: "s1" })), "done");
  assert.equal(count("poisoned step"), 4);
  await until("no rows left", () => keysIn(real, attention).length === 0);
  await worker.close();
});

// Fails its journal once, then parks on an approval with a wake queued: the park clears the count.
const recoverGate = { open: Promise.withResolvers<undefined>() };
const Nudge = DurableDeferred.make("nudge");
const Recovers = Workflow.make("Recovers", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
  success: Schema.String,
});
const RecoversLive = Recovers.toLayer(() =>
  Effect.gen(function* recovers() {
    yield* Activity.make({
      execute: bump("recovers step").pipe(
        Effect.andThen(
          Effect.promise(async () => {
            if (count("recovers step") > 1) {
              await recoverGate.open.promise;
            }
          })
        )
      ),
      name: "step",
    });
    return yield* DurableDeferred.await(Approval);
  })
);

await test("failure count cleared, answer lost: the row is clean, parks once and goes; the approval completes it", async () => {
  ran.clear();
  const real = memoryState();
  const fault = { on: true };
  const state = stateWith(
    real,
    (seen) =>
      !(fault.on && seen.fn === "compare-and-set" && seen.key === "act/step/1")
  );
  const loss = loseFirst(
    swapping(
      startsWith("run/"),
      (value) => field(value, "failures") === undefined
    )
  );
  const worker = await boot(RecoversLive, {
    engine: { retryJournalFor: "300 millis", sweep: false },
    intercept: loss.intercept,
    state,
  });
  const id = await worker.run(
    Recovers.execute({ id: "c1" }, { discard: true })
  );
  const row = () => recordAt(real, attention, `run/${id}`);
  await until(
    "the failed run to be counted",
    () => field(row(), "failures") === 1
  );
  fault.on = false;
  const swept = await worker.sweep();
  assert.equal(swept.runs, 1);
  await until(
    "the replay to reach the step",
    () => count("recovers step") === 2
  );
  // A wake while the run is in flight: the run parks, clears its count and replays.
  await worker.run(
    DurableDeferred.succeed(Nudge, {
      token: DurableDeferred.tokenFromExecutionId(Nudge, {
        executionId: id,
        workflow: Recovers,
      }),
      value: undefined,
    })
  );
  recoverGate.open.resolve(undefined);
  await until("the row to go", () => row() === undefined);
  assert.ok(loss.lost());
  await worker.run(
    DurableDeferred.succeed(Approval, {
      token: DurableDeferred.tokenFromExecutionId(Approval, {
        executionId: id,
        workflow: Recovers,
      }),
      value: "back",
    })
  );
  assert.equal(await worker.run(Recovers.execute({ id: "c1" })), "back");
  assert.equal(count("recovers step"), 2);
  await until("no rows left", () => keysIn(real, attention).length === 0);
  await worker.close();
});
