// Runs: start a replay of an execution, then record what it settled on and decide whether it
// replays again, parks, or wakes its parents. A run row exists in the journal for every run.
import { Cause, Context, Effect, Exit, Fiber, Option } from "effect";
import type { Deferred, Duration } from "effect";
import { constUndefined } from "effect/Function";
import { DurableClock, Workflow, WorkflowEngine } from "effect/workflow";
import type { CallFailed } from "iii-effect/contract";

import { counted, makeFailures } from "./failures.ts";
import { applyInterrupt } from "./inflight.ts";
import type { Inflight, Registered, Run } from "./inflight.ts";
import type { Journal } from "./journal.ts";
import {
  decodePayload,
  isComplete,
  isFailedSuspension,
  tables,
} from "./records.ts";
import type { ParentRow, Slots, WakeMode } from "./records.ts";
import { makeResults } from "./results.ts";

/** The name Effect's cluster and Cloudflare engines give the deferred behind `interrupt`. */
export const InterruptSignal = "Workflow/InterruptSignal";

// The `Activity.retry` region a fiber is in. Effect keeps it internal; a reference is found by its
// key. A run started or woken from inside another run's retry must not inherit it.
const RetryingExecution = Context.Reference<string | undefined>(
  "effect/workflow/Activity/RetryingExecution",
  { defaultValue: constUndefined }
);

/** What `startRun` did. */
export type Started =
  | "started"
  | "queued"
  | "finished"
  | "missing"
  | "unregistered";

/** Starting and settling runs, over one journal and one in-flight map. */
export const makeRuns = (options: {
  readonly journal: Journal;
  readonly slots: Slots;
  readonly inflight: Inflight;
  readonly inMemoryThreshold: Duration.Duration;
  readonly stuckAfter: number;
  readonly engine: () => WorkflowEngine.WorkflowEngine["Service"];
}) => {
  const { inflight, journal, slots } = options;
  const { clearFailures, recordFailure } = makeFailures({
    ...options,
    detached: inflight.detached,
  });

  /**
   * Record that a run is wanted, before anything that needs it. True when this call wrote the
   * row. An explicit wake (`resume`, `interrupt`) also clears a stuck row's failures.
   */
  const requestRun = (id: string, workflow: string, mode: WakeMode) =>
    Effect.gen(function* writeRunRow() {
      yield* inflight.awaitRemoval(id);
      const row = { id, kind: "run" as const, mode, workflow };
      const existing = yield* journal.create(tables.runs, slots.run(id), row);
      if (
        Option.isSome(existing) &&
        mode === "explicit" &&
        (existing.value.mode === "automatic" || counted(existing.value))
      ) {
        yield* journal.swap(tables.runs, slots.run(id), existing.value, row);
      }
      // The journal reports a retried write that had landed as written. An equal row that was
      // there before is another wake's: the run in flight, or a completion delivered twice.
      return Option.isNone(existing);
    });

  const results = makeResults(journal, slots, inflight.detached);

  // Delete the run row under a removal later wakes wait for.
  const removeRunRow = (id: string, removal: Deferred.Deferred<undefined>) =>
    journal
      .remove(slots.run(id))
      .pipe(Effect.ensuring(inflight.endRemoval(id, removal)));

  const releaseSuspended = (run: Run) =>
    inflight.release(run, new Workflow.Suspended({}));

  /**
   * Wake the parent of a completed child, then forget the link. False while the child runs.
   * `completed` says the caller has just seen the child's `exec` record complete.
   */
  const wakeParent = (row: ParentRow, completed = false) =>
    Effect.gen(function* wakeParentOf() {
      const child = completed
        ? Option.some(true)
        : (yield* journal.get(
            tables.executions,
            slots.execution(row.child)
          )).pipe(Option.map((stored) => isComplete(stored.result)));
      if (Option.isSome(child) && !child.value) {
        return false;
      }
      if (Option.isSome(child)) {
        yield* wake(row.parent, row.workflow, "automatic");
      }
      yield* journal.remove(slots.parent(row.child, row.parent));
      return Option.isSome(child);
    });

  const complete = (
    run: Run,
    workflow: Workflow.Any,
    result: Workflow.Complete<unknown, unknown>
  ) =>
    Effect.gen(function* completeRun() {
      const id = run.instance.executionId;
      // Close retained scopes before saving: a recorded completion has no finalizers left. A
      // finalizer that dies, or a result its schema refuses, ends the execution with the defect.
      const closed = yield* Effect.exit(inflight.closeExecution(id));
      const final = Exit.isSuccess(closed)
        ? result
        : new Workflow.Complete({ exit: Exit.failCause(closed.cause) });
      const [saved, found] = yield* results.saveCompletion(
        id,
        workflow,
        final,
        run.read
      );
      yield* inflight.release(run, saved);
      yield* inflight.completed(id);
      for (const row of yield* journal.list(tables.parents, slots.attention)) {
        if (row.child === id) {
          // A present `exec` holds a complete result now: this one, or one recorded before it.
          yield* wakeParent(row, found);
        }
      }
      yield* journal.remove(slots.run(id));
    });

  const park = (run: Run, workflow: Workflow.Any, result: Workflow.Suspended) =>
    Effect.gen(function* parkRun() {
      const id = run.instance.executionId;
      yield* results.save(id, workflow, result, run.read);
      const { removal, replay } = yield* inflight.park(
        run,
        result.failed === true
      );
      yield* inflight.release(run, result);
      if (replay !== undefined) {
        yield* clearFailures(id);
        yield* inflight.holding(id, startRun(id, replay));
      } else if (removal !== undefined) {
        yield* removeRunRow(id, removal);
      }
    });

  const settle = (
    run: Run,
    workflow: Workflow.Any,
    exit: Exit.Exit<Workflow.Result<unknown, unknown>>
  ) =>
    Effect.gen(function* settleRun() {
      // Nothing is stored for a run the journal or a shutdown cut short: its run row stays and
      // a sweep replays it. A waiting caller sees a suspension and asks again.
      const failed = run.journalError;
      if (failed !== undefined) {
        yield* releaseSuspended(run);
        return yield* recordFailure(run.instance.executionId, failed);
      }
      if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) {
        yield* releaseSuspended(run);
        // `interruptUnsafe` queued a replay that records the interrupt; a shutdown abandoned the
        // run and leaves its row to the next process.
        const queued = run.resumeRequested;
        return yield* queued === undefined || run.instance.abandoned
          ? Effect.void
          : inflight.holding(
              run.instance.executionId,
              Effect.asVoid(startRun(run.instance.executionId, queued))
            );
      }
      // A defect with CaptureDefects off ends the execution, as Effect's Cloudflare engine does.
      const result = Exit.isSuccess(exit)
        ? exit.value
        : new Workflow.Complete({ exit: Exit.failCause(exit.cause) });
      return yield* result._tag === "Complete"
        ? complete(run, workflow, result)
        : park(run, workflow, result);
    }).pipe(
      Effect.catchTag("CallFailed", (failed) =>
        results
          .notSaved(failed)
          .pipe(
            Effect.andThen(releaseSuspended(run)),
            Effect.andThen(recordFailure(run.instance.executionId, failed))
          )
      )
    );

  const forkRun = (run: Run, registered: Registered) =>
    Effect.gen(function* forkRunFiber() {
      const { execute, workflow } = registered;
      const { instance } = run;
      const id = instance.executionId;
      const body = decodePayload(workflow, run.read.payload).pipe(
        Effect.flatMap((decoded) => execute(decoded, id)),
        Effect.onExit((exit) => applyInterrupt(run, exit)),
        // Inside intoResult, so a completion preempts only the body and the run reports Suspended.
        (effect) => inflight.deferredState.trackRun(instance, effect),
        Workflow.intoResult,
        Effect.provideService(RetryingExecution, undefined),
        Effect.provideService(WorkflowEngine.WorkflowInstance, instance),
        Effect.provideService(WorkflowEngine.WorkflowEngine, options.engine()),
        Effect.provideService(
          DurableClock.InMemoryThreshold,
          options.inMemoryThreshold
        ),
        Effect.withSpan(`workflow ${workflow._tag}`, {
          attributes: { executionId: id },
        })
      );
      run.fiber = yield* Effect.forkIn(body, inflight.runScope);
      yield* Fiber.await(run.fiber).pipe(
        Effect.flatMap((exit) => settle(run, workflow, exit)),
        Effect.forkIn(inflight.runScope)
      );
    });

  /**
   * Start a replay of `id`, or queue the wake on its run in flight. The run row must exist, and
   * the caller holds `id` as a wake (`inflight.holding`). `interrupted` says the caller has just
   * seen the interrupt signal recorded.
   */
  const startRun = (
    id: string,
    mode: WakeMode,
    interrupted = false
  ): Effect.Effect<Started, CallFailed> =>
    Effect.gen(function* startReplay() {
      if (yield* inflight.queue(id, mode)) {
        return "queued";
      }
      const execution = yield* journal.get(
        tables.executions,
        slots.execution(id)
      );
      if (Option.isNone(execution)) {
        return "missing";
      }
      const read = execution.value;
      const { result, workflow } = read;
      if (
        isComplete(result) ||
        (mode === "automatic" && isFailedSuspension(result))
      ) {
        // The caller's wake holds `id`; a wake or run of someone else's keeps the row.
        const removal = yield* inflight.removalIfAlone(id);
        if (removal !== undefined) {
          yield* removeRunRow(id, removal);
        }
        return "finished";
      }
      const registered = inflight.registry.get(workflow);
      if (registered === undefined) {
        return "unregistered";
      }
      // Step records are never removed, so a signal the caller saw is still there.
      const signalled =
        interrupted ||
        Option.isSome(
          yield* journal.get(tables.steps, slots.deferred(id, InterruptSignal))
        );
      // One step: a caller cut off between the two would leave a claimed run with no fiber.
      const run = yield* inflight.claim(registered, id, read, signalled).pipe(
        Effect.tap((claimed) =>
          claimed === undefined ? Effect.void : forkRun(claimed, registered)
        ),
        Effect.uninterruptible
      );
      if (run === undefined) {
        yield* inflight.queue(id, mode);
        return "queued";
      }
      return "started";
    });

  /** Ask for a run and start it, holding `id` as a wake from the run row until the start. */
  const wake = (id: string, workflow: string, mode: WakeMode) =>
    inflight.holding(
      id,
      requestRun(id, workflow, mode).pipe(Effect.andThen(startRun(id, mode)))
    );

  return { requestRun, startRun, wake, wakeParent };
};

/** Starting and settling runs. */
export type Runs = ReturnType<typeof makeRuns>;
