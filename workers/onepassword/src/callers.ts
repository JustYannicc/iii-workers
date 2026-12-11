// Who is calling. The engine writes the calling connection's id into every object payload as
// `_caller_worker_id`, over whatever the caller sent, so a caller cannot claim another's id.
// `engine::workers::list` maps that id to the worker's name and namespace, as iii's secrets
// worker checks its own consumers. The map is cached and read again on a miss, since a worker
// that reconnects has a new id.
import { Config, Context, Effect, Layer, Option, Ref, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

const Listed = Schema.Struct({
  workers: Schema.Array(
    Schema.Struct({
      id: Schema.optionalKey(Schema.NullOr(Schema.String)),
      name: Schema.optionalKey(Schema.NullOr(Schema.String)),
      namespace: Schema.optionalKey(Schema.NullOr(Schema.String)),
    })
  ),
});

/** The engine's own listing, with only the fields read here. */
export const workersList = defineFunction({
  description: "The workers connected to the engine.",
  id: "engine::workers::list",
  input: Schema.Struct({}),
  output: Listed,
});

interface Identity {
  readonly name: string;
  /** Undefined when the engine reports none. */
  readonly namespace: string | undefined;
}

/** The engine's namespace for a worker that declares none. */
const DEFAULT_NAMESPACE = "default";

const identities = (
  listed: typeof Listed.Type
): ReadonlyMap<string, Identity> =>
  new Map(
    listed.workers.flatMap(({ id, name, namespace }) => {
      const named = name?.trim() ?? "";
      return id === undefined || id === null || id === "" || named === ""
        ? []
        : [[id, { name: named, namespace: namespace ?? undefined }] as const];
    })
  );

export interface CallersShape {
  /**
   * The calling worker's name, when the engine stamped an id, the id is a connected worker, and
   * that worker is in this worker's namespace (or the engine reports no namespace). Fails only
   * when the engine could not be asked.
   */
  readonly nameOf: (
    callerId: string | undefined
  ) => Effect.Effect<Option.Option<string>, CallFailed, IIIWorker>;
}

export class Callers extends Context.Service<Callers, CallersShape>()(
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
    const cache = yield* Ref.make<ReadonlyMap<string, Identity>>(new Map());
    const admitted = (identity: Identity | undefined) =>
      identity === undefined ||
      (identity.namespace !== undefined && identity.namespace !== own)
        ? Option.none()
        : Option.some(identity.name);
    return {
      nameOf: (callerId) =>
        Effect.gen(function* nameOf() {
          const id = callerId?.trim() ?? "";
          if (id === "") {
            return Option.none();
          }
          const cached = (yield* Ref.get(cache)).get(id);
          if (cached !== undefined) {
            return admitted(cached);
          }
          // Replacing the map, not merging, also forgets workers that went away.
          const fresh = identities(yield* call(workersList, {}));
          yield* Ref.set(cache, fresh);
          return admitted(fresh.get(id));
        }),
    };
  })
);
