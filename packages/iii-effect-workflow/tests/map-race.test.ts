// DurableDeferred.raceAll, Activity.raceAll and DurableDeferred.into on this engine: a race's
// winner is a deferred record, so an approval can race a durable timeout and a replay in another
// process reads the winner back without running the arms.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import {
  Activity,
  DurableClock,
  DurableDeferred,
  Workflow,
} from "effect/workflow";
import { memoryState } from "iii-effect";
import type { MemoryState } from "iii-effect";

import {
  attention,
  boot,
  bump,
  count,
  execution,
  keysIn,
  ran,
  recordAt,
  until,
} from "./harness.ts";
import { field } from "./lost.ts";
import { Approval } from "./workflows.ts";

const Id = { id: Schema.String };

const approve = (workflow: Workflow.Any, id: string, value: string) =>
  Effect.gen(function* approveRun() {
    const executionId = yield* workflow.executionId({ id });
    const token = DurableDeferred.tokenFromExecutionId(Approval, {
      executionId,
      workflow,
    });
    yield* DurableDeferred.succeed(Approval, { token, value });
  });

const settledWith = (state: MemoryState, executionId: string) => () =>
  field(recordAt(state, execution(executionId), "exec"), "result") !==
    undefined && !keysIn(state, attention).includes(`run/${executionId}`);

/** The stored exit of a deferred, as `{ _tag, value }`. */
const deferredExit = (state: MemoryState, executionId: string, name: string) =>
  field(recordAt(state, execution(executionId), `def/${name}`), "exit");

// An approval raced against a one-hour durable timeout.
const Gate = Workflow.make("Gate", {
  idempotencyKey: ({ id }) => id,
  payload: Id,
  success: Schema.String,
});
const GateLive = Gate.toLayer(() =>
  Effect.gen(function* gate() {
    const winner = yield* DurableDeferred.raceAll({
      effects: [
        DurableDeferred.await(Approval),
        DurableClock.sleep({ duration: "1 hour", name: "timeout" }).pipe(
          Effect.as("timed out")
        ),
      ],
      error: Schema.Never,
      name: "approval-or-timeout",
      success: Schema.String,
    });
    yield* bump(`after race: ${winner}`);
    return winner;
  })
);

const clockOf = (executionId: string) => `clock/${executionId}/timeout`;

await test("DurableDeferred.raceAll: an approval beats a durable timeout and is recorded as the winner", async () => {
  ran.clear();
  const state = memoryState();
  const worker = await boot(GateLive, { state });
  const executionId = await worker.run(
    Gate.execute({ id: "g1" }, { discard: true })
  );
  await until("both arms to park", settledWith(state, executionId));
  assert.deepEqual(keysIn(state, attention), [clockOf(executionId)]);

  await worker.run(approve(Gate, "g1", "ada"));
  assert.equal(await worker.run(Gate.execute({ id: "g1" })), "ada");
  assert.deepEqual(
    deferredExit(state, executionId, "raceAll/approval-or-timeout"),
    {
      _tag: "Success",
      value: "ada",
    }
  );
  // The losing timeout's clock row stays until its deadline: nothing removes it at completion.
  await until("the run row to go", settledWith(state, executionId));
  assert.deepEqual(keysIn(state, attention), [clockOf(executionId)]);
  const wakeUp = Number(
    field(recordAt(state, attention, clockOf(executionId)), "wakeUp")
  );
  await worker.close();

  // At its deadline the sweep fires it into the completed execution, which runs nothing.
  const later = await boot(GateLive, { state, testClock: true });
  await later.run(TestClock.setTime(wakeUp));
  const swept = await later.sweep();
  assert.equal(swept.clocks, 1);
  await until("no rows left", () => keysIn(state, attention).length === 0);
  assert.equal(await later.run(Gate.execute({ id: "g1" })), "ada");
  assert.equal(count("after race: ada"), 1);
  assert.equal(count("after race: timed out"), 0);
  await later.close();
});

await test("DurableDeferred.raceAll: a timeout fired by the next process's sweep wins, and a late approval changes nothing", async () => {
  ran.clear();
  const state = memoryState();
  const first = await boot(GateLive, { state });
  const executionId = await first.run(
    Gate.execute({ id: "g2" }, { discard: true })
  );
  await until("both arms to park", settledWith(state, executionId));
  const wakeUp = Number(
    field(recordAt(state, attention, clockOf(executionId)), "wakeUp")
  );
  await first.close();

  const second = await boot(GateLive, { state, testClock: true });
  await second.run(TestClock.setTime(wakeUp));
  const swept = await second.sweep();
  assert.equal(swept.clocks, 1);
  assert.equal(await second.run(Gate.execute({ id: "g2" })), "timed out");
  await second.run(approve(Gate, "g2", "too late"));
  await until("the approval's wake to settle", settledWith(state, executionId));
  assert.equal(await second.run(Gate.execute({ id: "g2" })), "timed out");
  assert.deepEqual(
    deferredExit(state, executionId, "raceAll/approval-or-timeout"),
    {
      _tag: "Success",
      value: "timed out",
    }
  );
  assert.equal(count("after race: timed out"), 1);
  assert.equal(count("after race: too late"), 0);
  await until("no rows left", () => keysIn(state, attention).length === 0);
  await second.close();
});

// Two activities raced; the slow one never finishes. Then a wait, so a later process replays.
const Fastest = Workflow.make("Fastest", {
  idempotencyKey: ({ id }) => id,
  payload: Id,
  success: Schema.String,
});
const FastestLive = Fastest.toLayer(() =>
  Effect.gen(function* fastest() {
    const winner = yield* Activity.raceAll("lookup", [
      Activity.make({
        execute: bump("quick").pipe(Effect.as("quick")),
        name: "quick",
        success: Schema.String,
      }),
      Activity.make({
        execute: bump("slow").pipe(Effect.andThen(Effect.never)),
        name: "slow",
        success: Schema.String,
      }),
    ]);
    const approver = yield* DurableDeferred.await(Approval);
    return `${winner}, approved by ${approver}`;
  })
);

await test("Activity.raceAll records the winner, and a replay in a new process runs neither arm", async () => {
  ran.clear();
  const state = memoryState();
  const first = await boot(FastestLive, { state });
  const executionId = await first.run(
    Fastest.execute({ id: "f1" }, { discard: true })
  );
  await until(
    "the run to park on its approval",
    settledWith(state, executionId)
  );
  assert.deepEqual(
    deferredExit(state, executionId, "raceAll/Activity/lookup"),
    {
      _tag: "Success",
      value: "quick",
    }
  );
  // The loser was cut off before it recorded anything.
  assert.equal(
    recordAt(state, execution(executionId), "act/slow/1"),
    undefined
  );
  await first.close();

  const runs = { quick: count("quick"), slow: count("slow") };
  const second = await boot(FastestLive, { state });
  await second.run(approve(Fastest, "f1", "ada"));
  assert.equal(
    await second.run(Fastest.execute({ id: "f1" })),
    "quick, approved by ada"
  );
  assert.deepEqual({ quick: count("quick"), slow: count("slow") }, runs);
  await second.close();
});

// `into` records an effect's exit in a deferred; the effect is not an activity.
const Made = DurableDeferred.make("made", { success: Schema.String });
const Into = Workflow.make("Into", {
  idempotencyKey: ({ id }) => id,
  payload: Id,
  success: Schema.String,
});
const IntoLive = Into.toLayer(() =>
  Effect.gen(function* into() {
    const fresh = yield* bump("produce").pipe(
      Effect.andThen(Effect.sync(() => `made ${count("produce")}`)),
      DurableDeferred.into(Made)
    );
    const recorded = yield* DurableDeferred.await(Made);
    const approver = yield* DurableDeferred.await(Approval);
    return `into gave ${fresh}, the record holds ${recorded}, approved by ${approver}`;
  })
);

await test("DurableDeferred.into runs its effect again on every replay; the deferred keeps the first exit", async () => {
  ran.clear();
  const state = memoryState();
  const worker = await boot(IntoLive, { state });
  const executionId = await worker.run(
    Into.execute({ id: "i1" }, { discard: true })
  );
  await until(
    "the run to park on its approval",
    settledWith(state, executionId)
  );
  assert.deepEqual(deferredExit(state, executionId, "made"), {
    _tag: "Success",
    value: "made 1",
  });
  await worker.run(approve(Into, "i1", "ada"));
  const result = await worker.run(Into.execute({ id: "i1" }));
  const produced = count("produce");
  assert.ok(produced >= 2);
  assert.equal(
    result,
    `into gave made ${produced}, the record holds made 1, approved by ada`
  );
  await worker.close();
});
