// approval-gate's hook on the harness as the engine lists it, as a stand-in: the shape iii 0.28.0
// answers with approval-gate 1.2.6 connected. A gate that died is listed as suspended for 30
// seconds, and is not among the workers.
import { Effect, Ref, Schema } from "effect";
import type { Duration } from "effect";
import { defineFunction, implement } from "iii-effect";

export const MINUTE = 60_000;

const GATE_CONNECTION = "gate-1";

export interface Hook {
  readonly args: Schema.Json;
  readonly created_at_ms: number;
  readonly filters: Schema.Json;
  readonly namespace: string;
  readonly state: string;
  readonly target: Schema.Json;
  readonly worker: { readonly worker_id: string };
}

/** `ageMs` old, and different in the fields `over` names. */
export const hookOf = (
  ageMs: number,
  over: Partial<Hook> = {}
): Hook & Record<string, Schema.Json> => ({
  args: { functions: ["*"], on_error: "fail_closed", timeout_ms: 5000 },
  created_at_ms: Date.now() - ageMs,
  filters: {},
  namespace: "default",
  state: "active",
  target: { function_id: "approval::gate", namespace: "default" },
  worker: { worker_id: GATE_CONNECTION },
  ...over,
});

/** What the engine lists: hooks, and whatever else anyone registered. */
export type Hooks = Ref.Ref<readonly Schema.Json[] | undefined>;

const observersList = defineFunction({
  description: "Stand-in for engine::observers::list.",
  id: "engine::observers::list",
  input: Schema.Struct({ function_id: Schema.String }),
  output: Schema.Struct({ observers: Schema.Array(Schema.Json) }),
});

/** The engine's list; `undefined`: it does not answer. */
export const hooksList = (hooks: Hooks) =>
  implement(observersList, () =>
    Ref.get(hooks).pipe(
      Effect.flatMap((observers) =>
        observers === undefined
          ? Effect.die(new Error("the engine does not answer"))
          : Effect.succeed({ observers })
      )
    )
  );

/** A list the engine takes `duration` to give. */
export const slowHooksList = (hooks: Hooks, duration: Duration.Input) =>
  implement(observersList, () =>
    Ref.get(hooks).pipe(
      Effect.delay(duration),
      Effect.map((observers) => ({ observers: observers ?? [] }))
    )
  );

/** The gate among the engine's workers, connected `ageMs` ago. */
export const gateWorker = (ageMs = MINUTE) => ({
  connected_at_ms: Date.now() - ageMs,
  id: GATE_CONNECTION,
  name: "approval-gate",
  namespace: "default",
  version: "1.2.6",
});
interface Worker {
  readonly connected_at_ms: number;
  readonly id: string;
  readonly name: string | null;
  readonly namespace: string;
  readonly version: string;
}

export const harnessWorker = (ageMs = MINUTE): Worker => ({
  connected_at_ms: Date.now() - ageMs,
  id: "harness-1",
  name: "harness",
  namespace: "default",
  version: "1.27.3",
});

/** The engine's list of who is connected. */
export const workersList = (workers: readonly Worker[]) =>
  implement(
    defineFunction({
      description: "Stand-in for engine::workers::list.",
      id: "engine::workers::list",
      input: Schema.Struct({}),
      output: Schema.Struct({
        workers: Schema.Array(
          Schema.Struct({
            connected_at_ms: Schema.Finite,
            id: Schema.String,
            name: Schema.NullOr(Schema.String),
            namespace: Schema.String,
            version: Schema.String,
          })
        ),
      }),
    }),
    () => Effect.succeed({ workers })
  );

/** Of one or more hooks, or none. */
export const hooksOf = (...all: readonly Schema.Json[]): Hooks =>
  Ref.makeUnsafe<readonly Schema.Json[] | undefined>(all);

/** A gate that has been there for a minute. */
export const standingGate = () => hooksList(hooksOf(hookOf(MINUTE)));
