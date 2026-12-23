// The engine's functions as the guard knows them: read at start, again each time the engine says
// its set changed (engine::on-functions-changed) and each time the connection comes back. The
// event's own payload is never used: whoever calls the refresh target can only make the guard read
// the engine's list again, never tell it what is registered.
import type { Semaphore } from "effect";
import {
  Clock,
  Deferred,
  Effect,
  Layer,
  Ref,
  Schedule,
  Schema,
  Stream,
} from "effect";
import {
  call,
  defineFunction,
  EvlogLogger,
  implement,
  observe,
  reconnects,
  saidOnce,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { readClasses } from "./classes.ts";
import type { ClassesRef } from "./classes.ts";
import { refresh } from "./contracts.ts";
import { keyOf, SEVERAL_VERSIONS } from "./decide.ts";
import type { Registered, Registry } from "./decide.ts";

/** What the guard reads of each function: who registered it, and its own marks. */
const listFunctions = defineFunction({
  description: "The functions on the engine, internal ones included.",
  id: "engine::functions::list",
  input: Schema.Struct({ include_internal: Schema.Boolean }),
  output: Schema.Struct({
    functions: Schema.Array(
      Schema.Struct({
        function_id: Schema.String,
        namespace: Schema.optionalKey(Schema.NullOr(Schema.String)),
        worker_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
        description: Schema.optionalKey(Schema.NullOr(Schema.String)),
        private: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
        metadata: Schema.optionalKey(
          Schema.NullOr(
            Schema.Struct({
              read_only: Schema.optionalKey(Schema.Unknown),
              on_behalf: Schema.optionalKey(Schema.Unknown),
              called_by: Schema.optionalKey(Schema.Unknown),
            })
          )
        ),
      })
    ),
  }),
});

/** Who is connected, with the version each worker reports. */
const listWorkers = defineFunction({
  description: "The workers connected to the engine.",
  id: "engine::workers::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    workers: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        version: Schema.optionalKey(Schema.NullOr(Schema.String)),
      })
    ),
  }),
});

const DEFAULT_NAMESPACE = "default";
const isText = Schema.is(Schema.String);

const versionsOf = (
  workers: readonly {
    readonly name: string;
    readonly version?: string | null;
  }[]
): ReadonlyMap<string, string | undefined> => {
  const versions = new Map<string, string | undefined>();
  for (const { name, version } of workers) {
    const own = version ?? undefined;
    versions.set(
      name,
      versions.has(name) && versions.get(name) !== own ? SEVERAL_VERSIONS : own
    );
  }
  return versions;
};

/** Reads the engine's lists into a registry. A private function is the engine's to refuse. */
export const readRegistry: Effect.Effect<Registry, unknown, IIIWorker> =
  Effect.all([
    call(listFunctions, { include_internal: true }),
    call(listWorkers, {}),
  ]).pipe(
    Effect.map(([{ functions: listed }, { workers }]) => {
      const versions = versionsOf(workers);
      const registry = new Map<string, Registered>();
      for (const fn of listed) {
        const namespace = fn.namespace ?? DEFAULT_NAMESPACE;
        const onBehalf = fn.metadata?.on_behalf;
        registry.set(keyOf(namespace, fn.function_id), {
          description: fn.description ?? "",
          function_id: fn.function_id,
          marks: {
            // Whatever it holds: a worker that says it badly still says that no agent calls it.
            calledBy: (fn.metadata?.called_by ?? undefined) !== undefined,
            onBehalf: isText(onBehalf) ? onBehalf : undefined,
            readOnly: fn.metadata?.read_only === true,
          },
          namespace,
          version: versions.get(fn.worker_name ?? ""),
          worker: fn.worker_name ?? "",
        });
      }
      return registry;
    })
  );

export type RegistryRef = Ref.Ref<Registry | undefined>;

/**
 * Reads the person's choices and the engine's list, then sets both, holding `lock` so neither a
 * classification nor another load lands in between and is overwritten by an older read. The registry is set last, so
 * until both have been read once the guard refuses every call in mode default_deny. On a failure
 * the last list stays: a function that registered since is not in it, and so is refused.
 */
const load = (
  ref: RegistryRef,
  classes: ClassesRef,
  lock: Semaphore.Semaphore,
  started: Effect.Effect<void> = Effect.void
) =>
  Effect.gen(function* loadBoth() {
    yield* started;
    const chosen = yield* readClasses;
    const registry = yield* readRegistry;
    yield* Ref.set(classes, chosen);
    yield* Ref.set(ref, registry);
    return registry.size;
  }).pipe(lock.withPermits(1));

/** How long after the last read started the read of a new change waits; a failed one's next try too. */
const PAUSE_MS = 1000;

/**
 * One read for the changes of a burst. A change after a quiet moment is read at once, so what it
 * takes away from agents holds as soon as it can. Those that follow within a second share the next
 * read, a second after the last; one that arrives once that read has started may be missing from
 * it, so it starts the next. Reads never overlap: each waits for the lock. A read that fails would
 * leave all its changes unseen until the next one, so it is tried twice more.
 */
const loadOncePerBurst = (
  ref: RegistryRef,
  classes: ClassesRef,
  lock: Semaphore.Semaphore
) => {
  let next: Deferred.Deferred<number, unknown> | undefined;
  let lastRead = Number.NEGATIVE_INFINITY;
  return Effect.suspend(() => {
    if (next !== undefined) {
      return Deferred.await(next);
    }
    const mine = Deferred.makeUnsafe<number, unknown>();
    next = mine;
    // Also when the pause itself is interrupted: the next change then starts its own.
    const taken = Effect.sync(() => {
      if (next === mine) {
        next = undefined;
      }
    });
    const started = Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) => {
        lastRead = now;
        return taken;
      })
    );
    return Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) =>
        // Never longer than the pause, also when the clock was set back meanwhile.
        Effect.sleep(Math.min(PAUSE_MS, Math.max(0, lastRead + PAUSE_MS - now)))
      ),
      Effect.andThen(
        load(ref, classes, lock, started).pipe(
          Effect.retry({ schedule: Schedule.spaced(PAUSE_MS), times: 2 })
        )
      ),
      Effect.onExit((exit) =>
        taken.pipe(Effect.andThen(Deferred.done(mine, exit)))
      )
    );
  });
};

export const refreshLive = (
  ref: RegistryRef,
  classes: ClassesRef,
  lock: Semaphore.Semaphore
) => {
  const read = loadOncePerBurst(ref, classes, lock);
  return implement(refresh, () =>
    Effect.gen(function* reread() {
      const log = yield* EvlogLogger;
      const size = yield* read.pipe(
        Effect.mapError(
          (cause) => new Error(`engine::functions::list: ${String(cause)}`)
        ),
        Effect.orDie
      );
      log.set({ registry: { functions: size } });
      return { functions: size };
    })
  );
};

/**
 * Reads the list now and whenever the engine says it changed, or the connection comes back. Until
 * the first read lands the registry is undefined, and mode default_deny refuses every call.
 */
export const following = (
  ref: RegistryRef,
  classes: ClassesRef,
  lock: Semaphore.Semaphore
) =>
  Layer.effectDiscard(
    Effect.gen(function* follow() {
      yield* observe(
        // Only that something changed: the event holds every function, and the engine would send
        // it whole, twice, for the guard to throw away.
        { capture: [], function_id: "engine::on-functions-changed" },
        refresh,
        { id: "agent-guard-functions-changed" }
      );
      yield* load(ref, classes, lock).pipe(
        saidOnce("agent-guard reading the engine's functions")
      );
      yield* reconnects.pipe(
        Stream.runForEach(() =>
          load(ref, classes, lock).pipe(
            saidOnce("agent-guard reading the engine's functions again")
          )
        ),
        Effect.forkScoped
      );
    })
  );
