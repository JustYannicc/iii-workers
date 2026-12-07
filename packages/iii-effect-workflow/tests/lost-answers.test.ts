// A lost answer at each write to an execution's own records, and at the flush: the store applied
// the call, the journal saw a timeout and retried. The retry must find its own write, not run twice.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Option, Schema } from "effect";
import { Activity, DurableDeferred, Workflow } from "effect/workflow";
import { memoryState, testLayer } from "iii-effect";
import type { MemoryState } from "iii-effect";

import { makeStateJournal } from "../src/journal.ts";
import { tables } from "../src/records.ts";
import {
  attention,
  boot,
  bump,
  count,
  execution,
  keysIn,
  ran,
  recordAt,
  slowCalls,
  until,
  WORKER,
} from "./harness.ts";
import { creating, deleting, field, loseFirst, swapping } from "./lost.ts";
import type { Loss } from "./lost.ts";
import { Approval, Sleeper, SleeperLive } from "./workflows.ts";

const is = (key: string) => (seen: string) => seen === key;
const startsWith = (prefix: string) => (seen: string) =>
  seen.startsWith(prefix);
const retried = (loss: Loss) => () => loss.answers.length >= 2;
const resultTag = (tag: string) => (value: unknown) =>
  field(field(value, "result"), "_tag") === tag;

const journalOver = async (state: MemoryState, loss: Loss) =>
  await Effect.runPromise(
    makeStateJournal({
      base: "j",
      flush: false,
      retryFor: "5 seconds",
      timeout: "1 second",
      worker: WORKER,
    }).pipe(
      Effect.provide(
        testLayer({
          intercept: slowCalls(loss.intercept) ?? loss.intercept,
          name: WORKER,
          state,
        })
      )
    )
  );

const row = {
  id: "x",
  kind: "run" as const,
  mode: "automatic" as const,
  workflow: "W",
};
const slot = { key: "run/x", scope: "j.pending" };

await test("journal: a create whose answer is lost finds its own record and reports it wrote it", async () => {
  const state = memoryState();
  const loss = loseFirst(creating(is("run/x")));
  const journal = await journalOver(state, loss);
  const existing = await Effect.runPromise(
    journal.create(tables.runs, slot, row)
  );
  assert.ok(loss.lost());
  assert.deepEqual(existing, Option.none());
});

await test("journal: a swap whose answer is lost finds its own record and reports it swapped", async () => {
  const state = memoryState();
  const loss = loseFirst(swapping(is("run/x")));
  const journal = await journalOver(state, loss);
  await Effect.runPromise(journal.create(tables.runs, slot, row));
  const next = { ...row, failures: 1 };
  const swapped = await Effect.runPromise(
    journal.swap(tables.runs, slot, row, next)
  );
  assert.ok(loss.lost());
  assert.equal(swapped, true);
  assert.deepEqual(recordAt(state, "j.pending", "run/x"), next);
});

await test("journal: an equal record that was there before the call is someone else's", async () => {
  const state = memoryState();
  const loss = loseFirst(() => false);
  const journal = await journalOver(state, loss);
  await Effect.runPromise(journal.create(tables.runs, slot, row));
  const again = await Effect.runPromise(journal.create(tables.runs, slot, row));
  assert.deepEqual(again, Option.some(row));
  const next = { ...row, failures: 1 };
  await Effect.runPromise(journal.swap(tables.runs, slot, row, next));
  const stale = await Effect.runPromise(
    journal.swap(tables.runs, slot, row, next)
  );
  assert.equal(stale, false);
});

await test("journal: a delete whose answer is lost is retried, and the retry answers null", async () => {
  const state = memoryState();
  const loss = loseFirst(deleting(is("run/x")));
  const journal = await journalOver(state, loss);
  await Effect.runPromise(journal.create(tables.runs, slot, row));
  await Effect.runPromise(journal.remove(slot));
  assert.ok(loss.lost());
  assert.deepEqual(loss.answers, [row, null]);
  assert.equal(recordAt(state, "j.pending", "run/x"), undefined);
});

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

/** Run `Once` to its result with `loss` on; assert what every lost answer here must leave. */
const runOnce = async (loss: Loss, id: string) => {
  ran.clear();
  const state = memoryState();
  const worker = await boot(OnceLive, { intercept: loss.intercept, state });
  assert.equal(await worker.run(Once.execute({ id })), "done");
  assert.equal(count("step"), 1);
  // The caller has its result before the run row is deleted, the last write a loss can pick.
  await until("no rows left", () => keysIn(state, attention).length === 0);
  await until("the answer to be lost", loss.lost);
  return { state, worker };
};

await test("exec created, answer lost: the retry finds its own record and the run starts once; the step runs once", async () => {
  const loss = loseFirst(creating(is("exec")));
  const { worker } = await runOnce(loss, "e1");
  assert.equal(count("once body"), 1);
  await worker.close();
});

await test("act recorded, answer lost: the retry finds its own record; the activity does not run again", async () => {
  const loss = loseFirst(creating(is("act/step/1")));
  const { worker } = await runOnce(loss, "e2");
  await worker.close();
});

await test("exec result recorded, answer lost: the retry finds the result recorded and does not write it again", async () => {
  const loss = loseFirst(swapping(is("exec"), resultTag("Complete")));
  const { state, worker } = await runOnce(loss, "e3");
  // One write landed; every retry after it changed nothing.
  assert.equal(
    loss.answers.filter((answer) => field(answer, "swapped") === true).length,
    1
  );
  const id = await worker.run(Once.executionId({ id: "e3" }));
  assert.ok(resultTag("Complete")(recordAt(state, execution(id), "exec")));
  await worker.close();
});

await test("run row deleted at completion, answer lost: the retried delete answers null; nothing is left", async () => {
  const loss = loseFirst(deleting(startsWith("run/")));
  const { worker } = await runOnce(loss, "e4");
  await until("the retry", retried(loss));
  assert.equal(loss.answers.at(-1), null);
  assert.deepEqual(await worker.sweep(), {
    clocks: 0,
    parents: 0,
    runs: 0,
    stuck: 0,
  });
  await worker.close();
});

const Waits = Workflow.make("Waits", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
  success: Schema.String,
});
const WaitsLive = Waits.toLayer(() =>
  Effect.gen(function* waits() {
    yield* bump("waits body");
    yield* Activity.make({ execute: bump("step"), name: "step" });
    return yield* DurableDeferred.await(Approval);
  })
);

const approve = (executionId: string, value: string) =>
  DurableDeferred.succeed(Approval, {
    token: DurableDeferred.tokenFromExecutionId(Approval, {
      executionId,
      workflow: Waits,
    }),
    value,
  });

/** Start `Waits`, let it park, approve it, and assert it completes with the approval. */
const parkThenApprove = async (loss: Loss, name: string) => {
  ran.clear();
  const state = memoryState();
  const worker = await boot(WaitsLive, { intercept: loss.intercept, state });
  const id = await worker.run(Waits.execute({ id: name }, { discard: true }));
  await until(
    "the run to park",
    () =>
      resultTag("Suspended")(recordAt(state, execution(id), "exec")) &&
      keysIn(state, attention).length === 0
  );
  // The completer is told it succeeded: `approve` resolves.
  await worker.run(approve(id, "ada"));
  assert.equal(await worker.run(Waits.execute({ id: name })), "ada");
  assert.ok(loss.lost());
  assert.equal(count("step"), 1);
  await until("no rows left", () => keysIn(state, attention).length === 0);
  return { id, state, worker };
};

await test("exec suspension recorded, answer lost: the run still parks and its row goes; the approval completes it", async () => {
  const loss = loseFirst(swapping(is("exec"), resultTag("Suspended")));
  const { worker } = await parkThenApprove(loss, "p1");
  // Start, then the one wake of the approval.
  assert.equal(count("waits body"), 2);
  await worker.close();
});

await test("deferred recorded, answer lost: the completer succeeds and the run is woken once", async () => {
  const loss = loseFirst(creating(is("def/approval")));
  const { worker } = await parkThenApprove(loss, "p2");
  assert.equal(count("waits body"), 2);
  await worker.close();
});

await test("run row deleted as the run parks, answer lost: the row is gone and a later completion still wakes it", async () => {
  const loss = loseFirst(deleting(startsWith("run/")));
  const { worker } = await parkThenApprove(loss, "p3");
  await until("the retry", retried(loss));
  assert.equal(loss.answers[1], null);
  assert.equal(count("waits body"), 2);
  await worker.close();
});

await test("clock recorded, answer lost: the timer is armed with the first deadline; the sleep ends once", async () => {
  ran.clear();
  const state = memoryState();
  const loss = loseFirst(creating(startsWith("clock/")));
  const worker = await boot(SleeperLive, { intercept: loss.intercept, state });
  await worker.run(Sleeper.execute({ id: "c1" }, { discard: true }));
  await until("the retry", retried(loss));
  const first = field(field(loss.sent[0], "value"), "wakeUp");
  assert.equal(typeof first, "number");
  // The retry wrote nothing: it found the row it had written, with the first deadline.
  assert.equal(field(loss.answers[1], "swapped"), false);
  assert.equal(field(field(loss.answers[1], "current"), "wakeUp"), first);
  await until("the nap to end", () => count("after nap") === 1);
  await until("no rows left", () => keysIn(state, attention).length === 0);
  assert.equal(count("after nap"), 1);
  await worker.close();
});

await test("fired clock's deferred recorded, answer lost: the run is woken and the step after the sleep runs once", async () => {
  ran.clear();
  const state = memoryState();
  const loss = loseFirst(creating(is("def/DurableClock/nap")));
  const worker = await boot(SleeperLive, { intercept: loss.intercept, state });
  await worker.run(Sleeper.execute({ id: "c2" }, { discard: true }));
  await until("the nap to end", () => count("after nap") === 1);
  assert.ok(loss.lost());
  await until("no rows left", () => keysIn(state, attention).length === 0);
  assert.deepEqual(await worker.sweep(), {
    clocks: 0,
    parents: 0,
    runs: 0,
    stuck: 0,
  });
  assert.equal(count("after nap"), 1);
  await worker.close();
});

await test("clock row deleted once fired, answer lost: the retried delete answers null; no sweep fires it again", async () => {
  ran.clear();
  const state = memoryState();
  const loss = loseFirst(deleting(startsWith("clock/")));
  const worker = await boot(SleeperLive, { intercept: loss.intercept, state });
  await worker.run(Sleeper.execute({ id: "c3" }, { discard: true }));
  await until("the nap to end", () => count("after nap") === 1);
  await until("the retry", retried(loss));
  assert.equal(loss.answers[1], null);
  assert.deepEqual(await worker.sweep(), {
    clocks: 0,
    parents: 0,
    runs: 0,
    stuck: 0,
  });
  assert.equal(count("after nap"), 1);
  await worker.close();
});

const FLUSH = `${WORKER}::state::compare-and-set`;

await test("flush after the activity's record, answer lost: the flush is retried and the write counts as done", async () => {
  ran.clear();
  const state = memoryState();
  const calls: string[] = [];
  // The private accessor and the claim are the state worker's; the test layer answers them here.
  const answer = (sent: { functionId: string; key: string }): unknown => {
    if (sent.functionId === "state::claim-namespace") {
      return { claimed: true };
    }
    if (sent.functionId === FLUSH) {
      return { durable: true, swapped: true };
    }
    calls.push(`${sent.functionId} ${sent.key}`);
    return undefined;
  };
  const loss = loseFirst(
    (sent) =>
      sent.functionId === FLUSH &&
      calls.at(-1) === "state::compare-and-set act/step/1",
    answer
  );
  const worker = await boot(OnceLive, {
    defaults: true,
    intercept: loss.intercept,
    state,
  });
  assert.equal(await worker.run(Once.execute({ id: "f1" })), "done");
  assert.ok(loss.lost());
  // The lost flush and its retry; the write before them was sent once, after one read.
  assert.equal(loss.answers.length, 2);
  assert.deepEqual(
    calls.filter((call) => call.endsWith("act/step/1")),
    ["state::get act/step/1", "state::compare-and-set act/step/1"]
  );
  assert.equal(count("step"), 1);
  await until("no rows left", () => keysIn(state, attention).length === 0);
  await worker.close();
});
