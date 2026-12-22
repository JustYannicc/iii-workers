// The worker the live proof starts and kills: one order workflow (an activity, a durable sleep,
// a slow activity, an approval) and functions to start, approve and read it.
//   WORKFLOW_WORKER=<name> WORKFLOW_COUNTS=<file> [WORKFLOW_FLUSH=0] node order-worker.ts
// Every activity run is appended to WORKFLOW_COUNTS, outside the journal, so it survives kills.
// Each activity also logs with Effect.log, to show where a run's logs go.
import { appendFileSync } from "node:fs";

import { Duration, Effect, Exit, Layer, Option, Schema } from "effect";
import {
  Activity,
  DurableClock,
  DurableDeferred,
  Workflow,
} from "effect/workflow";
import { implement, layer as workerLayer, runMain, serve } from "iii-effect";

import * as IIIWorkflow from "../src/index.ts";
import { makeStateJournal } from "../src/journal.ts";
import { slotsOf, tables } from "../src/records.ts";
import { orderFunctions } from "./order-contracts.ts";

const name = process.env.WORKFLOW_WORKER ?? "signalbox-live-workflow";
const counts = process.env.WORKFLOW_COUNTS ?? `${name}.counts`;
const functions = orderFunctions(name);

const record = (id: string, step: string) =>
  Effect.sync(() => {
    appendFileSync(
      counts,
      `${JSON.stringify({ at: Date.now(), id, pid: process.pid, step })}\n`
    );
  });

const Approval = DurableDeferred.make("approval", { success: Schema.String });

const Order = Workflow.make("Order", {
  idempotencyKey: ({ id }) => id,
  payload: {
    coolOffSeconds: Schema.Finite,
    id: Schema.String,
    shipSeconds: Schema.Finite,
  },
  success: Schema.String,
});

const OrderLive = Order.toLayer(({ coolOffSeconds, id, shipSeconds }) =>
  Effect.gen(function* order() {
    const charged = yield* Activity.make({
      // Long enough that the start function has returned by the time it logs.
      execute: Effect.sleep("300 millis").pipe(
        Effect.andThen(record(id, "charge")),
        Effect.andThen(Effect.log(`charged ${id}`)),
        Effect.as(42)
      ),
      name: "charge",
      success: Schema.Int,
    });
    yield* DurableClock.sleep({
      duration: Duration.seconds(coolOffSeconds),
      name: "cool-off",
    });
    yield* Activity.make({
      execute: record(id, "ship-start").pipe(
        Effect.andThen(Effect.sleep(Duration.seconds(shipSeconds))),
        Effect.andThen(record(id, "ship-done")),
        Effect.andThen(Effect.log(`shipped ${id}`))
      ),
      name: "ship",
    });
    const approver = yield* DurableDeferred.await(Approval);
    return `${id}: charged ${charged}, shipped, approved by ${approver}`;
  })
);

const start = implement(functions.start, (payload) =>
  Order.execute(payload, { discard: true }).pipe(
    Effect.map((executionId) => ({ executionId }))
  )
);

// A DurableDeferred completed by a plain function call: typed input, named by the author.
const approve = implement(functions.approve, ({ by, executionId }) =>
  DurableDeferred.succeed(Approval, {
    token: DurableDeferred.tokenFromExecutionId(Approval, {
      executionId,
      workflow: Order,
    }),
    value: by,
  }).pipe(Effect.as({ executionId }))
);

const status = implement(functions.status, ({ executionId }) =>
  Order.poll(executionId).pipe(
    Effect.map((polled) => {
      if (Option.isNone(polled)) {
        return { state: "none" as const };
      }
      if (polled.value._tag === "Suspended") {
        return { state: "suspended" as const };
      }
      const { exit } = polled.value;
      return Exit.isSuccess(exit)
        ? { result: exit.value, state: "complete" as const }
        : { state: "failed" as const };
    })
  )
);

// Only the owner can read a claimed scope. Check the rows independently of Order.poll.
const base = `workflow.${name}`;
const slots = slotsOf(base);
const journal = implement(functions.journal, ({ executionId }) =>
  Effect.gen(function* readJournal() {
    const store = yield* makeStateJournal({
      base,
      flush: process.env.WORKFLOW_FLUSH !== "0",
      retryFor: "5 seconds",
      timeout: "5 seconds",
      worker: name,
    });
    const approval = yield* store.get(
      tables.steps,
      slots.deferred(executionId, "approval")
    );
    const clock = yield* store.get(
      tables.clocks,
      slots.clock(executionId, "cool-off")
    );
    const approved = Option.isSome(approval);
    return Option.isSome(clock)
      ? { approved, wakeUp: clock.value.wakeUp }
      : { approved };
  }).pipe(Effect.orDie)
);

// flush stays at its default (on) unless WORKFLOW_FLUSH=0.
const engine = IIIWorkflow.layer({
  ...(process.env.WORKFLOW_FLUSH === "0" ? { flush: false } : {}),
  sweep: process.env.WORKFLOW_SWEEP ?? "* * * * * *",
  worker: name,
});

const worker = workerLayer({
  description: "Live proof of the iii workflow engine.",
  name,
  version: "0.0.0-live",
});

runMain(
  serve(start, approve, status, journal).pipe(
    Layer.provide(OrderLive),
    Layer.provide(engine),
    Layer.provide(worker)
  )
);
