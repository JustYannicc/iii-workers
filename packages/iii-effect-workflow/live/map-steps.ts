// Live proof, on the engine in III_URL, of the workflow steps the tests prove on the test layer:
// Activity.retry on a durable schedule (its clock's timer calls the sweep through the engine),
// DurableDeferred.raceAll of an approval against a durable timeout, and Workflow.SuspendOnFailure
// parked through a sweep until resume. The worker runs in this process under a name of its own,
// with flush off and no cron observer, and deletes every journal key it wrote.
//   pnpm --filter iii-effect-workflow live live/map-steps.ts
import { inspect } from "node:util";

import { Effect, Exit, Layer, Schedule, Schema, Scope } from "effect";
import {
  Activity,
  DurableClock,
  DurableDeferred,
  Workflow,
} from "effect/workflow";
import type { WorkflowEngine } from "effect/workflow";
import { layer as workerLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateGet } from "iii-effect/state";

import * as IIIWorkflow from "../src/index.ts";
import { clearJournal, connect, poll } from "./driver.ts";

const url = process.env.III_URL;
const name = `effx-workflows-${process.pid}`;
const { attention, execution } = IIIWorkflow.scopes({ worker: name });
const failed: string[] = [];
const check = (what: string, ok: boolean, detail: unknown = "") => {
  console.log(
    `${ok ? "ok  " : "FAIL"} ${what} ${detail === "" ? "" : JSON.stringify(detail)}`
  );
  if (!ok) {
    failed.push(what);
  }
};

const Approval = DurableDeferred.make("approval", { success: Schema.String });
const Id = { id: Schema.String };

const attempts: number[] = [];
const Patient = Workflow.make("Patient", {
  error: Schema.String,
  idempotencyKey: ({ id }) => id,
  payload: Id,
  success: Schema.Int,
});
const PatientLive = Patient.toLayer(() =>
  Activity.make({
    error: Schema.String,
    execute: Effect.gen(function* attempt() {
      const current = yield* Activity.CurrentAttempt;
      attempts.push(current);
      return current === 1 ? yield* Effect.fail("not yet") : current;
    }),
    name: "patient",
    success: Schema.Int,
  }).pipe(Activity.retry({ schedule: Schedule.spaced("2 seconds"), times: 2 }))
);

const Gate = Workflow.make("Gate", {
  idempotencyKey: ({ id }) => id,
  payload: { ...Id, timeoutSeconds: Schema.Int },
  success: Schema.String,
});
const GateLive = Gate.toLayer(({ timeoutSeconds }) =>
  DurableDeferred.raceAll({
    effects: [
      DurableDeferred.await(Approval),
      DurableClock.sleep({
        duration: `${timeoutSeconds} seconds`,
        name: "timeout",
      }).pipe(Effect.as("timed out")),
    ],
    error: Schema.Never,
    name: "approval-or-timeout",
    success: Schema.String,
  })
);

class Broken extends Schema.TaggedError<Broken>()("Broken", {}) {}
const fault = { on: true };
let fragileBodies = 0;
const Fragile = Workflow.make("Fragile", {
  error: Broken,
  idempotencyKey: ({ id }) => id,
  payload: Id,
  success: Schema.String,
}).annotate(Workflow.SuspendOnFailure, true);
const FragileLive = Fragile.toLayer(() =>
  Effect.suspend(() => {
    fragileBodies += 1;
    return fault.on ? Effect.fail(new Broken()) : Effect.succeed("mended");
  })
);

const app = Layer.mergeAll(PatientLive, GateLive, FragileLive).pipe(
  Layer.provideMerge(
    IIIWorkflow.layer({ flush: false, sweep: false, worker: name })
  ),
  Layer.provideMerge(
    workerLayer({
      description: "Live proof of workflow steps.",
      name,
      version: "0.0.0-live",
      ...(url === undefined ? {} : { url }),
    })
  )
);
const scope = Effect.runSync(Scope.make());
const context = await Effect.runPromise(Layer.buildWithScope(app, scope));
const run = async <A, E>(
  effect: Effect.Effect<A, E, WorkflowEngine.WorkflowEngine | IIIWorker>
) =>
  await Effect.runPromise(
    effect.pipe(Effect.provideContext(context), Effect.timeout("30 seconds"))
  );
const driver = await connect(`${name}-driver`, url);
const sweep = IIIWorkflow.sweepFunction(name);
const approve = (executionId: string, value: string) =>
  DurableDeferred.succeed(Approval, {
    token: DurableDeferred.tokenFromExecutionId(Approval, {
      executionId,
      workflow: Gate,
    }),
    value,
  });

try {
  // 1. A failed attempt waits two seconds on a durable clock; its timer calls the sweep.
  const started = Date.now();
  const patient = await run(Patient.execute({ id: "p" }));
  const took = Date.now() - started;
  check(
    "Activity.retry on a schedule completes on its second attempt",
    patient === 2 && attempts.join(",") === "1,2",
    { attempts, ms: took, result: patient }
  );
  check("the retry waited at least its two seconds", took >= 2000, took);

  // 2. An approval beats a one-hour timeout; a timeout of one second beats a missing approval.
  const gateApproved = await run(
    Gate.execute({ id: "g1", timeoutSeconds: 3600 }, { discard: true })
  );
  await run(Effect.sleep("500 millis"));
  await run(approve(gateApproved, "ada"));
  const approved = await run(Gate.execute({ id: "g1", timeoutSeconds: 3600 }));
  check("raceAll: the approval wins", approved === "ada", approved);
  const gateTimedOut = await run(
    Gate.execute({ id: "g2", timeoutSeconds: 1 }, { discard: true })
  );
  const timedOut = await run(Gate.execute({ id: "g2", timeoutSeconds: 1 }));
  await run(approve(gateTimedOut, "too late"));
  const still = await run(Gate.execute({ id: "g2", timeoutSeconds: 1 }));
  check(
    "raceAll: the timeout wins and a late approval changes nothing",
    timedOut === "timed out" && still === "timed out",
    { still, timedOut }
  );
  const winner = await driver.invoke(stateGet, {
    key: "def/raceAll/approval-or-timeout",
    scope: execution(gateTimedOut),
  });
  check(
    "the winner is the deferred record def/raceAll/approval-or-timeout",
    JSON.stringify(winner).includes("timed out"),
    winner
  );
  const lingering = await poll(async () => {
    const row = await driver.invoke(stateGet, {
      key: `clock/${gateApproved}/timeout`,
      scope: attention,
    });
    return row === null ? undefined : row;
  }, 2000);
  check(
    "the losing one-hour timeout's clock row stays until its deadline",
    lingering !== undefined
  );

  // 3. A failure parks the run; a sweep called through the engine leaves it; resume completes it.
  const fragile = await run(Fragile.execute({ id: "f" }, { discard: true }));
  const parked = await poll(async () => {
    const exec = await driver.invoke(stateGet, {
      key: "exec",
      scope: execution(fragile),
    });
    return JSON.stringify(exec).includes('"failed":true') ? exec : undefined;
  }, 10_000);
  check(
    "SuspendOnFailure parks the run with failed: true",
    parked !== undefined,
    parked
  );
  const swept = await driver.invoke(sweep, {});
  check(
    "a sweep through the engine leaves it alone",
    swept.runs === 0 && fragileBodies === 1,
    { fragileBodies, swept }
  );
  fault.on = false;
  await run(Fragile.resume(fragile));
  const mended = await run(Fragile.execute({ id: "f" }));
  check(
    "resume replays it to completion",
    mended === "mended" && fragileBodies === 2,
    { fragileBodies, mended }
  );
} catch (error) {
  check("the proof ran to the end", false, inspect(error, { depth: 4 }));
} finally {
  await Effect.runPromise(Scope.close(scope, Exit.void));
  const cleared = await clearJournal(driver, name);
  check(
    "every journal key removed, no scope left",
    cleared.left.length === 0,
    cleared
  );
  await driver.close();
}
if (failed.length > 0) {
  console.error(`failed: ${failed.join("; ")}`);
  process.exitCode = 1;
}
