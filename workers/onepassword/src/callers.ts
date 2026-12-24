// Who is calling. The engine writes the calling connection's id into every object payload as
// `_caller_worker_id`, over whatever the caller sent, so a caller cannot claim another's id.
// A function here answers one worker by name, and `engine::workers::info` says which connection
// holds that name in this worker's namespace. Only that worker is asked about, so no other
// worker's entry can fail a read. The id is remembered, and asked for again when another id calls,
// since a worker that reconnects has a new one.
import {
  Cache,
  Config,
  Context,
  Effect,
  Layer,
  Predicate,
  Ref,
  Schema,
} from "effect";
import { call, defineFunction } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

/** The engine's own answer about one worker, with only the fields read here. */
const workerInfo = defineFunction({
  description: "One worker connected to the engine.",
  id: "engine::workers::info",
  input: Schema.Struct({ name: Schema.String, namespace: Schema.String }),
  output: Schema.Struct({
    worker: Schema.Struct({
      id: Schema.String,
      namespace: Schema.optionalKey(Schema.NullOr(Schema.String)),
      pid: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
    }),
  }),
});

/** The engine's namespace for a worker that declares none. */
const DEFAULT_NAMESPACE = "default";

/** The engine's code for a name no worker holds in that namespace. */
const NOT_CONNECTED = "NOT_FOUND";

/**
 * When the engine names another connection than the caller's, it is asked once more after this
 * long: a worker that starts again takes its name while the engine still removes the connection
 * it had, and either may be named until then. That takes a moment; past it the call is refused and
 * the next one is not.
 */
const ASKED_AGAIN_AFTER = "50 millis";

export interface CallerCheck {
  /**
   * Whether the call came from the worker of that name in this worker's namespace (or from the one
   * the engine names without a namespace). Fails only when the engine could not be asked.
   */
  readonly isWorker: (
    name: string,
    callerId: string | undefined
  ) => Effect.Effect<boolean, CallFailed, IIIWorker>;
}

export class Callers extends Context.Service<Callers, CallerCheck>()(
  "onepassword/Callers"
) {}

export const callersLayer = Layer.effect(
  Callers,
  Effect.gen(function* callers() {
    // `III_NAMESPACE` places the worker, as the SDK reads it.
    const own = yield* Config.String("III_NAMESPACE").pipe(
      Config.withDefault(""),
      Effect.map((named) => named.trim() || DEFAULT_NAMESPACE),
      Effect.orElseSucceed(() => DEFAULT_NAMESPACE)
    );
    /** The one connection remembered: who held the name the engine was last asked about. */
    const known = yield* Ref.make<{ id?: string; name: string }>({ name: "" });

    /**
     * The connection that holds the name now; undefined when none does in this namespace. One that
     * reports no process id is left out, as the engine leaves it out of its list of workers.
     * Remembered at every answer, about either name, so one that lost its name is forgotten.
     */
    const holderOf = (name: string) =>
      call(workerInfo, { name, namespace: own }).pipe(
        Effect.map(({ worker }) =>
          (worker.namespace ?? own) === own &&
          Predicate.isNotNullish(worker.pid)
            ? worker.id
            : undefined
        ),
        Effect.catchIf(
          (failed) => failed.code === NOT_CONNECTED,
          () => Effect.void
        ),
        Effect.tap((id) =>
          Ref.set(known, id === undefined ? { name } : { id, name })
        )
      );

    // Calls of one connection at the same moment share one question, so it has one open at most.
    // Nothing is kept here once it is answered: an accepted id is in `known`, and a refused one
    // may hold the name at its next call.
    const asked = yield* Cache.make({
      capacity: Number.POSITIVE_INFINITY,
      lookup: ([name, id]: readonly [name: string, id: string]) =>
        Effect.gen(function* ask() {
          const named = yield* holderOf(name);
          const holder =
            named === undefined || named === id
              ? named
              : yield* holderOf(name).pipe(Effect.delay(ASKED_AGAIN_AFTER));
          return holder === id;
        }),
      // Asked as the call that is waiting, not as the worker when it started.
      requireServicesAt: "lookup",
      timeToLive: 0,
    });

    return {
      isWorker: (name, callerId) => {
        const id = callerId?.trim() ?? "";
        if (id === "") {
          return Effect.succeed(false);
        }
        return Effect.flatMap(Ref.get(known), (last) =>
          last.name === name && last.id === id
            ? Effect.succeed(true)
            : Cache.get(asked, [name, id])
        );
      },
    };
  })
);
