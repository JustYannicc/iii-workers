// The journal answering in an awkward order: a result whose swap keeps losing, a write retried
// after it had landed, a row deleted while a resume runs, a completion while a caller looks away.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Deferred, Effect, Predicate, Schedule, Schema } from "effect";
import { Activity, DurableDeferred, Workflow } from "effect/workflow";
import { implement, memoryState, serve } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { stateGet } from "iii-effect/state";

import {
  attention,
  boot,
  bounded,
  bump,
  count,
  execution,
  keysIn,
  ran,
  recordAt,
  until,
} from "./harness.ts";
import { Approval, Child, ChildLive } from "./workflows.ts";

const approveChild = (id: string, value: string) =>
  Effect.gen(function* approveChildRun() {
    const executionId = yield* Child.executionId({ id });
    const token = DurableDeferred.tokenFromExecutionId(Approval, {
      executionId,
      workflow: Child,
    });
    yield* DurableDeferred.succeed(Approval, { token, value });
  });

const field = (payload: unknown, name: string): unknown =>
  Predicate.hasProperty(payload, name) ? payload[name] : undefined;

const Quick = Workflow.make("Quick", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
  success: Schema.String,
});
const QuickLive = Quick.toLayer(() => Effect.succeed("done"));

await test("a result that keeps losing its swap is a failed run: the row stays and a sweep finishes it", async () => {
  const real = memoryState();
  const fault = { on: true };
  // The stored exec is never what the engine compares with, as a record with extra fields would be.
  const state: MemoryState = (functionId, payload) =>
    fault.on &&
    functionId === "state::compare-and-set" &&
    field(payload, "key") === "exec" &&
    field(payload, "expected") !== undefined
      ? {
          value: {
            current: real(stateGet.id, payload)?.value,
            swapped: false,
          },
        }
      : real(functionId, payload);
  const worker = await boot(QuickLive, { state });
  const id = await worker.run(Quick.execute({ id: "q1" }, { discard: true }));
  await until("the failed run to be counted", () =>
    JSON.stringify(recordAt(real, attention, `run/${id}`)).includes(
      '"failures":1'
    )
  );
  assert.deepEqual(recordAt(real, attention, `run/${id}`), {
    error: "result_not_saved",
    failures: 1,
    id,
    kind: "run",
    mode: "automatic",
    workflow: "Quick",
  });
  assert.equal(
    JSON.stringify(recordAt(real, execution(id), "exec")).includes("result"),
    false
  );

  fault.on = false;
  const swept = await worker.sweep();
  assert.equal(swept.runs, 1);
  assert.equal(await worker.run(Quick.execute({ id: "q1" })), "done");
  await until("the row to go", () => keysIn(real, attention).length === 0);
  await worker.close();
});

await test("a completion whose writes landed but answered with an error still wakes the run", async () => {
  const real = memoryState();
  const armed = { on: false };
  const landed = new Set<string>();
  // The first set-if-absent of the run row and of the deferred is written, then reported as a
  // failure, as a call that timed out after the state worker applied it.
  const state: MemoryState = (functionId, payload) => {
    const key = String(field(payload, "key"));
    const answer = real(functionId, payload);
    const reportFailure =
      armed.on &&
      functionId === "state::compare-and-set" &&
      field(payload, "expected") === undefined &&
      (key.startsWith("run/") || key === "def/approval") &&
      !landed.has(key);
    if (reportFailure) {
      landed.add(key);
    }
    return reportFailure ? undefined : answer;
  };
  const worker = await boot(ChildLive, { state });
  const id = await worker.run(Child.execute({ id: "l1" }, { discard: true }));
  await until("the run to park", () => keysIn(real, attention).length === 0);
  armed.on = true;
  await worker.run(approveChild("l1", "landed"));
  assert.equal(landed.size, 2);
  await until("the run to complete without a sweep", () =>
    JSON.stringify(recordAt(real, execution(id), "exec")).includes("Complete")
  );
  assert.equal(await worker.run(Child.execute({ id: "l1" })), "landed");
  await worker.close();
});

const Twice = Workflow.make("Twice", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
  success: Schema.String,
});
// The work holds until the test lets it finish, so the second completion lands while it runs.
const twiceWork = {
  finish: Promise.withResolvers<undefined>(),
  started: Promise.withResolvers<undefined>(),
};
const TwiceLive = Twice.toLayer(() =>
  Effect.gen(function* twice() {
    const by = yield* DurableDeferred.await(Approval);
    yield* Activity.make({
      execute: bump("work").pipe(
        Effect.andThen(
          Effect.promise(async () => {
            twiceWork.started.resolve(undefined);
            await twiceWork.finish.promise;
          })
        )
      ),
      name: "work",
    });
    return by;
  })
);

await test("a completion repeated with the same value while the run works does not run the work again", async () => {
  ran.clear();
  const state = memoryState();
  const worker = await boot(TwiceLive, { state });
  const id = await worker.run(Twice.execute({ id: "t1" }, { discard: true }));
  await until("the run to park", () => keysIn(state, attention).length === 0);
  const token = DurableDeferred.tokenFromExecutionId(Approval, {
    executionId: id,
    workflow: Twice,
  });
  const approve = DurableDeferred.succeed(Approval, { token, value: "ada" });
  await worker.run(approve);
  await twiceWork.started.promise;
  // A webhook delivered twice: the second completion is a no-op, as in Effect's own engine.
  await worker.run(approve);
  twiceWork.finish.resolve(undefined);
  assert.equal(await worker.run(Twice.execute({ id: "t1" })), "ada");
  await until("no rows left", () => keysIn(state, attention).length === 0);
  assert.equal(count("work"), 1);
  await worker.close();
});

const Waiter = Workflow.make("Waiter", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
  success: Schema.String,
  // Only the engine's own completion wake can let a waiting caller go in time.
  suspendedRetrySchedule: Schedule.spaced("1 hour"),
});
const WaiterLive = Waiter.toLayer(() => DurableDeferred.await(Approval));

await test("a caller waiting on an execution sees a completion that lands while it reads the record", async () => {
  const real = memoryState();
  const hold = { armed: false, held: false };
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  // The caller's read of `exec` answers what was there when it asked, after the completion.
  const state: MemoryState = (functionId, payload) => {
    const passOn =
      hold.armed &&
      !hold.held &&
      functionId === stateGet.id &&
      field(payload, "key") === "exec";
    hold.held ||= passOn;
    return passOn ? undefined : real(functionId, payload);
  };
  const staleRead = serve(
    implement(stateGet, (slot) => {
      const value = real(stateGet.id, slot)?.value;
      return Effect.promise(async () => {
        entered.resolve(undefined);
        await release.promise;
        return value;
      });
    })
  );
  const worker = await boot(WaiterLive, { standIns: staleRead, state });
  const id = await worker.run(Waiter.execute({ id: "w1" }, { discard: true }));
  await until("the run to park", () => keysIn(real, attention).length === 0);
  hold.armed = true;
  const caller = worker.run(Waiter.execute({ id: "w1" }));
  await entered.promise;
  const token = DurableDeferred.tokenFromExecutionId(Approval, {
    executionId: id,
    workflow: Waiter,
  });
  await worker.run(DurableDeferred.succeed(Approval, { token, value: "seen" }));
  await until("the execution to complete", () =>
    JSON.stringify(recordAt(real, execution(id), "exec")).includes("Complete")
  );
  release.resolve(undefined);
  // The caller's own retry is an hour away: only the completion's wake can let it go.
  assert.equal(await bounded("the waiting caller", caller), "seen");
  await worker.close();
});

const Nudge = DurableDeferred.make("nudge");
const pickyRuns = { count: 0, gate: Deferred.makeUnsafe<string>() };
const Picky = Workflow.make("Picky", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
  success: Schema.String,
}).annotate(Workflow.SuspendOnFailure, true);
// Fails on its first run and parks as failed; a resumed run waits for the test, then succeeds.
const PickyLive = Picky.toLayer(() =>
  Effect.gen(function* picky() {
    pickyRuns.count += 1;
    if (pickyRuns.count === 1) {
      return yield* Effect.die("first run fails");
    }
    return yield* Deferred.await(pickyRuns.gate);
  })
);

await test("an automatic wake of a failed execution does not delete the row of a resume running beside it", async () => {
  const real = memoryState();
  const hold = { armed: false, held: false };
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const state: MemoryState = (functionId, payload) => {
    const passOn =
      hold.armed &&
      !hold.held &&
      functionId === stateGet.id &&
      field(payload, "key") === "exec";
    hold.held ||= passOn;
    return passOn ? undefined : real(functionId, payload);
  };
  const heldRead = serve(
    implement(stateGet, (slot) =>
      Effect.promise(async () => {
        entered.resolve(undefined);
        await release.promise;
        return real(stateGet.id, slot)?.value;
      })
    )
  );
  const worker = await boot(PickyLive, { standIns: heldRead, state });
  const id = await worker.run(Picky.execute({ id: "p1" }, { discard: true }));
  await until("the run to park on its failure", () =>
    JSON.stringify(recordAt(real, execution(id), "exec")).includes('"failed"')
  );
  await until("the row to go", () => keysIn(real, attention).length === 0);

  // An automatic wake reads the execution, slowly; a resume starts a run meanwhile.
  hold.armed = true;
  const token = DurableDeferred.tokenFromExecutionId(Nudge, {
    executionId: id,
    workflow: Picky,
  });
  const nudged = worker.run(
    DurableDeferred.succeed(Nudge, { token, value: undefined })
  );
  await entered.promise;
  await worker.run(Picky.resume(id));
  await until("the resumed run to start", () => pickyRuns.count === 2);
  release.resolve(undefined);
  await nudged;
  // The resumed run is in flight: its row must survive the automatic wake that found nothing to do.
  assert.notEqual(recordAt(real, attention, `run/${id}`), undefined);

  Effect.runSync(Deferred.succeed(pickyRuns.gate, "resumed"));
  assert.equal(await worker.run(Picky.execute({ id: "p1" })), "resumed");
  await until("the row to go", () => keysIn(real, attention).length === 0);
  await worker.close();
});
