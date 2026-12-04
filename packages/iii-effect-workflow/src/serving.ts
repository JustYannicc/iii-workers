// The workflows this process serves, and their callers: a caller waiting on a workflow whose layer
// closes ends interrupted wherever it is, even halfway through starting an execution.
import { Deferred, Effect } from "effect";
import type { Workflow, WorkflowEngine } from "effect/workflow";

type Execute = Parameters<WorkflowEngine.Encoded["register"]>[1];

/** A workflow served by this process. */
export interface Registered {
  readonly workflow: Workflow.Any;
  readonly execute: Execute;
  /** Done when the layer that registered it closes. */
  readonly closed: Deferred.Deferred<undefined>;
}

/** The registry of served workflows, and how a caller is cut off when one stops being served. */
export const makeServing = () => {
  const registry = new Map<string, Registered>();
  // Workflows whose layer closed: a caller still asking for one is cut off, not failed.
  const retired = new Set<string>();
  return {
    /** Serve `workflow` until the calling layer's scope closes, which ends its callers. */
    register: (workflow: Workflow.Any, execute: Execute) =>
      Effect.gen(function* registerWorkflow() {
        const served: Registered = {
          closed: Deferred.makeUnsafe<undefined>(),
          execute,
          workflow,
        };
        registry.set(workflow._tag, served);
        retired.delete(workflow._tag);
        yield* Effect.addFinalizer(() =>
          Effect.suspend(() => {
            if (registry.get(workflow._tag) === served) {
              registry.delete(workflow._tag);
              retired.add(workflow._tag);
            }
            return Deferred.succeed(served.closed, undefined);
          })
        );
      }),

    registry,

    /**
     * Run a caller's `effect` while `tag` is served here. When its layer closes the caller ends
     * interrupted, wherever `effect` is: a start halfway through its journal calls goes no further.
     */
    whileServed: <A, E, R>(tag: string, effect: Effect.Effect<A, E, R>) =>
      Effect.suspend(() => {
        const served = registry.get(tag);
        if (served === undefined) {
          return retired.has(tag)
            ? Effect.interrupt
            : Effect.die(new Error(`Workflow ${tag} is not registered here`));
        }
        return Effect.raceFirst(
          effect,
          Deferred.await(served.closed).pipe(Effect.andThen(Effect.interrupt))
        );
      }),
  };
};
