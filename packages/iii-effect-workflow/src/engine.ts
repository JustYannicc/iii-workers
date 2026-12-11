// Effect's WorkflowEngine on iii: `makeUnsafe` does the typed side; this file stores executions,
// steps and clocks in the journal and hands runs and wakes to `runs.ts` and `wakes.ts`.
import { Clock, Deferred, Duration, Effect, Exit, Fiber, Option } from "effect";
import type { Schema } from "effect";
import { Workflow, WorkflowEngine } from "effect/workflow";
import type { CallFailed } from "iii-effect/contract";

import { makeInflight } from "./inflight.ts";
import type { Journal } from "./journal.ts";
import { decodeResult, encodePayload, isComplete, tables } from "./records.ts";
import type { ClockRow, Slots } from "./records.ts";
import { InterruptSignal, makeRuns } from "./runs.ts";
import { makeTimers } from "./sweep.ts";
import { makeWakes } from "./wakes.ts";

type ExecuteRequest = Parameters<WorkflowEngine.Encoded["execute"]>[1];

/** The engine, and what its sweep needs to reach. */
export const makeEngine = (options: {
  readonly journal: Journal;
  readonly slots: Slots;
  readonly inMemoryThreshold: Duration.Duration;
  readonly stuckAfter: number;
  /** What a clock's timer does at its deadline: ask for a sweep. */
  readonly wake: (row: ClockRow) => Effect.Effect<void, CallFailed>;
}) =>
  Effect.gen(function* buildEngine() {
    const { journal, slots } = options;
    const inflight = yield* makeInflight;
    const built: { engine?: WorkflowEngine.WorkflowEngine["Service"] } = {};
    const runs = makeRuns({
      engine: () => {
        if (built.engine === undefined) {
          throw new Error("workflow engine used before it was built");
        }
        return built.engine;
      },
      inMemoryThreshold: options.inMemoryThreshold,
      inflight,
      journal,
      slots,
      stuckAfter: options.stuckAfter,
    });
    const wakes = makeWakes({ inflight, journal, runs, slots });
    const timers = yield* makeTimers(options.wake);
    const { orAbandon } = wakes;

    const start = (workflow: Workflow.Any, request: ExecuteRequest) =>
      Effect.gen(function* startExecution() {
        const id = request.executionId;
        // First write wins: a second execute with the same payload joins the first.
        const existing = yield* journal.create(
          tables.executions,
          slots.execution(id),
          {
            id,
            payload: yield* encodePayload(workflow, request.payload),
            workflow: workflow._tag,
          }
        );
        const stored = Option.isSome(existing)
          ? existing.value.result
          : undefined;
        const { parent } = request;
        if (
          parent !== undefined &&
          request.detached !== true &&
          !isComplete(stored)
        ) {
          yield* journal.create(
            tables.parents,
            slots.parent(id, parent.executionId),
            {
              child: id,
              kind: "parent",
              parent: parent.executionId,
              workflow: parent.workflow._tag,
            }
          );
        }
        if (stored === undefined && !inflight.runs.has(id)) {
          yield* wakes.wake(id, workflow._tag, "automatic");
        }
        return stored;
      });

    const resultOf = (
      workflow: Workflow.Any,
      id: string,
      stored: Schema.Json | undefined
    ) =>
      Effect.gen(function* awaitResult() {
        const running = inflight.runs.get(id);
        if (running !== undefined) {
          return yield* Deferred.await(running.done);
        }
        return stored === undefined
          ? new Workflow.Suspended({})
          : yield* decodeResult(workflow, stored);
      });

    const interrupt = (workflow: Workflow.Any, id: string) =>
      Effect.gen(function* recordInterrupt() {
        const stored = yield* journal.get(
          tables.executions,
          slots.execution(id)
        );
        if (Option.isNone(stored) || isComplete(stored.value.result)) {
          return;
        }
        yield* wakes.completeDeferred(
          {
            deferredName: InterruptSignal,
            executionId: id,
            exit: Exit.void,
            workflowName: workflow._tag,
          },
          "explicit"
        );
      });

    built.engine = WorkflowEngine.makeUnsafe({
      activityExecute: (activity, attempt) =>
        Effect.gen(function* executeActivity() {
          const instance = yield* WorkflowEngine.WorkflowInstance;
          const id = instance.executionId;
          const slot = slots.activity(id, activity.name, attempt);
          const recorded = yield* journal.get(tables.steps, slot);
          if (Option.isSome(recorded)) {
            return new Workflow.Complete({ exit: recorded.value.exit });
          }
          // A recorded interrupt replays only to rebuild compensations; nothing new runs.
          if (
            !instance.interrupted &&
            inflight.runs.get(id)?.interruptRequested === true
          ) {
            instance.suspended = true;
            return new Workflow.Suspended({});
          }
          const own = WorkflowEngine.WorkflowInstance.initial(
            instance.workflow,
            id
          );
          own.interrupted = instance.interrupted;
          const result = yield* activity.executeEncoded.pipe(
            Workflow.intoResult,
            Effect.provideService(WorkflowEngine.WorkflowInstance, own)
          );
          if (result._tag === "Suspended") {
            return result;
          }
          // First recorded result wins, so every replay sees the same one.
          const winner = yield* journal.create(tables.steps, slot, {
            exit: result.exit,
          });
          return Option.isNone(winner)
            ? result
            : new Workflow.Complete({ exit: winner.value.exit });
        }).pipe(orAbandon),

      awaitComplete: (workflow, id) =>
        Effect.gen(function* awaitCompletion() {
          // Wait before reading, so a completion between the two still lets the caller go.
          const done = inflight.completionOf(id);
          const stored = yield* journal.get(
            tables.executions,
            slots.execution(id)
          );
          yield* Option.isSome(stored) && isComplete(stored.value.result)
            ? Effect.asVoid(inflight.completed(id))
            : Deferred.await(done);
          // While the journal is down the caller's retry schedule is the fallback.
        }).pipe(
          Effect.catch(() => Effect.never),
          (waiting) => inflight.whileServed(workflow._tag, waiting)
        ),

      deferredDone: (completion) =>
        orAbandon(
          wakes.completeDeferred(
            completion,
            completion.deferredName === InterruptSignal
              ? "explicit"
              : "automatic"
          )
        ),

      deferredResult: (deferred) =>
        Effect.gen(function* readDeferred() {
          const instance = yield* WorkflowEngine.WorkflowInstance;
          const run = inflight.runs.get(instance.executionId);
          const fired = run?.firedClock;
          if (run !== undefined && fired?.name === deferred.name) {
            run.firedClock = undefined;
            return Option.some(fired.step.exit);
          }
          const recorded = yield* journal.get(
            tables.steps,
            slots.deferred(instance.executionId, deferred.name)
          );
          return recorded.pipe(Option.map((step) => step.exit));
        }).pipe(orAbandon),

      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `Encoded.execute` returns void or a Result by its `discard` type parameter, which one implementation cannot express
      execute: ((workflow, request) =>
        orAbandon(
          inflight.whileServed(
            workflow._tag,
            request.discard
              ? Effect.asVoid(start(workflow, request))
              : start(workflow, request).pipe(
                  Effect.flatMap((stored) =>
                    resultOf(workflow, request.executionId, stored)
                  )
                )
          )
        )) as WorkflowEngine.Encoded["execute"],

      interrupt: (workflow, id) => orAbandon(interrupt(workflow, id)),

      interruptUnsafe: (workflow, id) =>
        Effect.gen(function* interruptNow() {
          const running = inflight.runs.get(id);
          yield* interrupt(workflow, id);
          if (running?.fiber !== undefined) {
            running.instance.interrupted = true;
            yield* Fiber.interrupt(running.fiber);
          }
        }).pipe(orAbandon),

      poll: (workflow, id) =>
        Effect.gen(function* pollResult() {
          const stored = yield* journal.get(
            tables.executions,
            slots.execution(id)
          );
          const result = stored.pipe(
            Option.flatMapNullishOr((row) => row.result)
          );
          return Option.isSome(result)
            ? Option.some(yield* decodeResult(workflow, result.value))
            : Option.none();
        }).pipe(orAbandon),

      register: inflight.register,

      resume: (workflow, id) =>
        orAbandon(Effect.asVoid(wakes.wake(id, workflow._tag, "explicit"))),

      scheduleClock: (workflow, { clock, executionId }) =>
        Effect.gen(function* scheduleDurableClock() {
          // A replay past a fired clock must not schedule it again.
          const fired = yield* journal.get(
            tables.steps,
            slots.deferred(executionId, clock.deferred.name)
          );
          if (Option.isSome(fired)) {
            // `DurableClock.sleep` reads the same record again at once; a step never changes.
            const run = inflight.runs.get(executionId);
            if (run !== undefined) {
              run.firedClock = { name: clock.deferred.name, step: fired.value };
            }
            return;
          }
          const now = yield* Clock.currentTimeMillis;
          const row = {
            deferredName: clock.deferred.name,
            id: executionId,
            kind: "clock" as const,
            name: clock.name,
            wakeUp: now + Math.ceil(Duration.toMillis(clock.duration)),
            workflow: workflow._tag,
          };
          // A replay keeps the first deadline.
          const existing = yield* journal.create(
            tables.clocks,
            slots.clock(executionId, clock.name),
            row
          );
          yield* timers.arm(Option.getOrElse(existing, () => row));
        }).pipe(orAbandon),
    });

    return {
      arm: timers.arm,
      engine: built.engine,
      inflight,
      runs,
      wakes,
    };
  });
