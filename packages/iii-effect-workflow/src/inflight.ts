// What this process has in flight: the workflows it serves, its runs, the wakes on their way and
// the run rows being deleted. Each decision a wake must not interleave with is one synchronous step.
import { Context, Deferred, Effect, Exit, Fiber, Scope } from "effect";
import { Workflow, WorkflowEngine } from "effect/workflow";
import type { CallFailed } from "iii-effect/contract";

import type { Execution, Step, WakeMode } from "./records.ts";
import { makeServing } from "./serving.ts";
import type { Registered } from "./serving.ts";

export type { Registered } from "./serving.ts";

/** One run (a start or a replay) of an execution, from its start until it settles. */
export interface Run {
  readonly instance: WorkflowEngine.WorkflowInstance["Service"];
  readonly done: Deferred.Deferred<Workflow.Result<unknown, unknown>>;
  /** The `exec` record the run started from: its result's first compare-and-set expects it. */
  readonly read: Execution;
  /** A fired clock `scheduleClock` read, kept for the `deferredResult` that follows it. */
  firedClock: { readonly name: string; readonly step: Step } | undefined;
  fiber: Fiber.Fiber<Workflow.Result<unknown, unknown>> | undefined;
  /** A wake that arrived while the run was in flight, applied when it settles. */
  resumeRequested: WakeMode | undefined;
  /** An interrupt is recorded: new activities suspend instead of running. */
  interruptRequested: boolean;
  /** The journal call that stayed failing: the run ends without a result and replays later. */
  journalError: CallFailed | undefined;
}

/** A recorded interrupt applies once the run would suspend, as in Effect's own engines. */
export const applyInterrupt = (run: Run, exit: Exit.Exit<unknown, unknown>) => {
  const { instance } = run;
  const suspendOnFailure = Context.get(
    instance.workflow.annotations,
    Workflow.SuspendOnFailure
  );
  if (
    !run.interruptRequested ||
    instance.abandoned ||
    (!instance.suspended && !(suspendOnFailure && Exit.isFailure(exit)))
  ) {
    return Effect.void;
  }
  instance.suspended = false;
  instance.interrupted = true;
  return Effect.withFiber((fiber) =>
    Effect.interruptible(Fiber.interrupt(fiber))
  );
};

const strongest = (current: WakeMode | undefined, mode: WakeMode) =>
  current === "explicit" ? current : mode;

/** The in-memory side of one engine. Closing its scope abandons the runs in flight. */
export const makeInflight = Effect.gen(function* buildInflight() {
  const serving = makeServing();
  const runs = new Map<string, Run>();
  // Wakes between writing their run row and starting the run; a parking run keeps the row.
  const wakes = new Map<string, number>();
  // Run rows being deleted after a run parked; a wake writes its row only once that is done.
  const removals = new Map<string, Deferred.Deferred<undefined>>();
  const completions = new Map<string, Deferred.Deferred<undefined>>();
  // Parent of every run's scope, as in Effect's own engines: compensations registered by a run
  // that suspended live until the execution completes. Memory only; a replay rebuilds them.
  const executionScopes = new Map<string, Scope.Closeable>();
  const runScope = yield* Scope.fork(yield* Effect.scope);
  // The layer's own context, with no invocation in it: a run outlives the invocation that
  // started it, and evlog drops what is logged to an invocation's event after it was emitted.
  const outside = yield* Effect.context();
  // Runs cut short by shutdown replay later, so their compensations must not run now. A caller
  // waiting on one is interrupted: its run settles nowhere.
  yield* Effect.addFinalizer(() =>
    Effect.forEach(
      [...runs.values()],
      (run) => {
        run.instance.abandoned = true;
        return Deferred.interrupt(run.done);
      },
      { discard: true }
    )
  );

  const holdWake = (id: string) =>
    Effect.sync(() => {
      wakes.set(id, (wakes.get(id) ?? 0) + 1);
    });
  const dropWake = (id: string) =>
    Effect.sync(() => {
      const left = (wakes.get(id) ?? 1) - 1;
      if (left === 0) {
        wakes.delete(id);
      } else {
        wakes.set(id, left);
      }
    });

  const track = (
    registered: Registered,
    id: string,
    read: Execution,
    interruptRequested: boolean
  ) => {
    let parent = executionScopes.get(id);
    if (parent === undefined) {
      parent = Scope.makeUnsafe();
      executionScopes.set(id, parent);
    }
    const run: Run = {
      done: Deferred.makeUnsafe(),
      fiber: undefined,
      firedClock: undefined,
      instance: WorkflowEngine.WorkflowInstance.initial(
        registered.workflow,
        id,
        { scope: Scope.forkUnsafe(parent) }
      ),
      interruptRequested,
      journalError: undefined,
      read,
      resumeRequested: undefined,
    };
    runs.set(id, run);
    return run;
  };

  const completionOf = (id: string) => {
    const existing = completions.get(id);
    if (existing !== undefined) {
      return existing;
    }
    const created = Deferred.makeUnsafe<undefined>();
    completions.set(id, created);
    return created;
  };

  return {
    ...serving,

    /** Run the engine's own logging in the layer's context, so it reaches the worker's output. */
    detached: <A, E>(effect: Effect.Effect<A, E>) =>
      Effect.updateContext(effect, (_: Context.Context<never>) => outside),

    /** Wait until a run row being deleted is gone, so a new one is not deleted with it. */
    awaitRemoval: (id: string) =>
      Effect.suspend(() => {
        const removal = removals.get(id);
        return removal === undefined ? Effect.void : Deferred.await(removal);
      }),

    /** Start tracking a run of `id`, started from its `exec` record `read`, unless one is in flight. */
    claim: (
      registered: Registered,
      id: string,
      read: Execution,
      interruptRequested: boolean
    ) =>
      Effect.sync(() =>
        runs.has(id)
          ? undefined
          : track(registered, id, read, interruptRequested)
      ),

    /** Close the scopes of every run of a completed execution. */
    closeExecution: (id: string) =>
      Effect.suspend(() => {
        const scope = executionScopes.get(id);
        executionScopes.delete(id);
        return scope === undefined
          ? Effect.void
          : Scope.close(scope, Exit.void);
      }),

    completionOf,

    /** Effect's tracker of live runs, so a completion preempts the run waiting on it. */
    deferredState: WorkflowEngine.makeDeferredState(),

    /** Let `awaitComplete` callers go. */
    completed: (id: string) =>
      Effect.suspend(() => {
        const completion = completionOf(id);
        completions.delete(id);
        return Deferred.succeed(completion, undefined);
      }),

    /** Finish deleting a run row. */
    endRemoval: (id: string, removal: Deferred.Deferred<undefined>) =>
      Effect.suspend(() => {
        if (removals.get(id) === removal) {
          removals.delete(id);
        }
        return Deferred.succeed(removal, undefined);
      }),

    /** Run `effect` as a wake of `id`: from writing its run row until its run started. */
    holding: <A, E, R>(id: string, effect: Effect.Effect<A, E, R>) =>
      holdWake(id).pipe(Effect.andThen(effect), Effect.ensuring(dropWake(id))),

    /**
     * A run that suspended leaves the in-flight map. With a wake queued it replays; otherwise,
     * with no wake on its way, its run row is deleted under a removal later wakes wait for.
     */
    park: (run: Run, failed: boolean) =>
      Effect.sync(() => {
        const id = run.instance.executionId;
        const requested = run.resumeRequested;
        const replay =
          requested === "explicit" || (requested === "automatic" && !failed)
            ? requested
            : undefined;
        const removal =
          replay === undefined && !wakes.has(id)
            ? Deferred.makeUnsafe<undefined>()
            : undefined;
        if (removal !== undefined) {
          removals.set(id, removal);
        }
        if (runs.get(id) === run) {
          runs.delete(id);
        }
        return { removal, replay };
      }),

    /**
     * Start deleting the run row of an execution with nothing left to do, unless a run is in
     * flight or a wake other than the caller's is on its way: then the row is theirs.
     */
    removalIfAlone: (id: string) =>
      Effect.sync(() => {
        const alone = !runs.has(id) && (wakes.get(id) ?? 0) <= 1;
        const removal = alone ? Deferred.makeUnsafe<undefined>() : undefined;
        if (removal !== undefined) {
          removals.set(id, removal);
        }
        return removal;
      }),

    /** Queue a wake on the run of `id` in flight; false when there is none. */
    queue: (id: string, mode: WakeMode) =>
      Effect.sync(() => {
        const run = runs.get(id);
        if (run !== undefined) {
          run.resumeRequested = strongest(run.resumeRequested, mode);
        }
        return run !== undefined;
      }),

    /** Leave the in-flight map and hand `result` to callers waiting on the run. */
    release: (run: Run, result: Workflow.Result<unknown, unknown>) =>
      Effect.sync(() => {
        if (runs.get(run.instance.executionId) === run) {
          runs.delete(run.instance.executionId);
        }
      }).pipe(Effect.andThen(Deferred.succeed(run.done, result))),

    runScope,
    runs,
  };
});

/** The in-memory side of one engine. */
export type Inflight = Effect.Success<typeof makeInflight>;
