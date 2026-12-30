// Whether approval-gate is in place, so that a call the person decides on goes on only with the gate
// there to ask. A gate that is only just starting doesn't count yet.
import { Clock, Config, Duration, Effect, Option, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

const PRE_CALL = "harness::hook::on-pre-call";
export const HARNESS = "harness";
const GATE = "approval::gate";
const DEFAULT_NAMESPACE = "default";

/** How long the gate's hook, its connection and the harness's must have been in place. */
export const SETTLED_MS = 5000;

const NullishString = Schema.optionalKey(Schema.NullOr(Schema.String));

const HookSchema = Schema.Struct({
  args: Schema.optionalKey(Schema.Unknown),
  created_at_ms: Schema.optionalKey(Schema.Finite),
  filters: Schema.optionalKey(Schema.Unknown),
  namespace: NullishString,
  state: Schema.String,
  target: Schema.Struct({
    function_id: Schema.String,
    namespace: NullishString,
  }),
  worker: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ worker_id: Schema.String }))
  ),
});
type Hook = typeof HookSchema.Type;
const decodeHook = Schema.decodeUnknownOption(HookSchema);

/** The engine's own list of observers. Each is read by itself: anyone may register an odd one. */
const listObservers = defineFunction({
  description: "Observers, optionally of one function.",
  id: "engine::observers::list",
  input: Schema.Struct({ function_id: Schema.String }),
  output: Schema.Struct({ observers: Schema.Array(Schema.Unknown) }),
});

/**
 * How long the engine may take to answer here, both questions being asked at once: a quarter of the
 * 8 seconds the guard's own hook has. A busy machine answers late, and a gate that is there must not
 * look away for it. No answer by then still counts as away.
 */
const timeout = Duration.millis(1900);

/** The harness's pre-call hooks, as the engine has them now. */
export const hooksNow = call(
  listObservers,
  { function_id: PRE_CALL },
  { timeout }
).pipe(
  Effect.map(({ observers }) =>
    observers.flatMap((each) => Option.toArray(decodeHook(each)))
  )
);

/** Who is connected, and since when. */
const listConnections = defineFunction({
  description: "The workers connected to the engine.",
  id: "engine::workers::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    workers: Schema.Array(
      Schema.Struct({
        connected_at_ms: Schema.optionalKey(Schema.Finite),
        id: Schema.optionalKey(Schema.String),
        name: NullishString,
        namespace: NullishString,
      })
    ),
  }),
});

/** Where the guard runs, and the harness and the gate it stands beside. */
const ownNamespace = Config.String("III_NAMESPACE").pipe(
  Config.withDefault(""),
  Effect.map((named) =>
    named.trim() === "" ? DEFAULT_NAMESPACE : named.trim()
  ),
  Effect.orElseSucceed(() => DEFAULT_NAMESPACE)
);

/** Nothing the hook is narrowed to: the engine lists `{}` for a hook without filters. */
const Unnarrowed = Schema.NullishOr(Schema.Record(Schema.String, Schema.Never));
const isUnnarrowed = Schema.is(Unnarrowed);

/** The arguments of a hook on every function and chat that refuses when it gets no answer. */
const isOnEveryCall = Schema.is(
  Schema.NullishOr(
    Schema.Struct({
      functions: Schema.optionalKey(
        Schema.NullOr(
          Schema.Array(Schema.String).check(
            Schema.makeFilter((globs) => globs.includes("*"))
          )
        )
      ),
      on_error: Schema.optionalKey(
        Schema.NullOr(Schema.Literal("fail_closed"))
      ),
      sessions: Schema.optionalKey(Schema.Null),
    })
  )
);

/** The gate's hook on every call of every chat, refusing when the gate does not answer. */
const asksAboutAll = (hook: Hook, namespace: string) =>
  hook.state === "active" &&
  hook.target.function_id === GATE &&
  (hook.target.namespace ?? DEFAULT_NAMESPACE) === namespace &&
  (hook.namespace ?? DEFAULT_NAMESPACE) === namespace &&
  isUnnarrowed(hook.filters) &&
  isOnEveryCall(hook.args);

/** `away`: no such hook, or the engine does not say. `settling`: too new to count on. */
export type Standing = "standing" | "settling" | "away";

/** Where the gate's hook stands now, as the engine has it. */
export const gateStanding = Effect.gen(function* standing() {
  const [hooks, { workers }, namespace] = yield* Effect.all(
    [hooksNow, call(listConnections, {}, { timeout }), ownNamespace],
    { concurrency: 2 }
  );
  const now = yield* Clock.currentTimeMillis;
  // A time the engine does not give counts as now.
  const harness = workers
    .filter(
      (each) =>
        each.name === HARNESS &&
        (each.namespace ?? DEFAULT_NAMESPACE) === namespace
    )
    .map((each) => each.connected_at_ms ?? now);
  const ages = hooks
    .filter((hook) => asksAboutAll(hook, namespace))
    .map((hook) => {
      const gate = workers.find(({ id }) => id === hook.worker?.worker_id);
      return (
        now -
        Math.max(
          hook.created_at_ms ?? now,
          gate?.connected_at_ms ?? now,
          ...harness
        )
      );
    });
  if (ages.length === 0) {
    return "away";
  }
  return Math.max(...ages) >= SETTLED_MS ? "standing" : "settling";
}).pipe(Effect.orElseSucceed((): Standing => "away"));
