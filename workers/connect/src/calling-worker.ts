// Which worker is calling, for the doors that put an account's credential to use. The engine writes
// the calling connection's id into every object payload as `_caller_worker_id`, over whatever the
// caller sent, and engine::workers::list says which worker that connection is, by name and
// namespace. A name is one worker's only within a namespace, so a worker counts by its name only in
// connect's own. Known connections are remembered, and the list is read again for a new one.
import {
  Config,
  Context,
  Effect,
  Layer,
  Option,
  Ref,
  Schema,
  Semaphore,
} from "effect";
import { call, CurrentInvocation } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { workersList } from "./callees.ts";

/**
 * Who calls: a worker of connect's namespace by its name; nobody, for a call from no connection,
 * from another namespace, or from one the engine names and does not list, as a tab of the console;
 * or unknown, when the engine did not say or has no name for the connection yet.
 */
export type Calling =
  | { readonly _tag: "worker"; readonly name: string }
  | { readonly _tag: "nobody" }
  | { readonly _tag: "unknown" };

const NOBODY: Calling = { _tag: "nobody" };
const UNKNOWN: Calling = { _tag: "unknown" };

/** The engine's namespace for a worker that declares none. */
const DEFAULT_NAMESPACE = "default";
/** How long the engine has to say who is connected. */
const LISTED_WITHIN = "3 seconds";

export class CallingWorker extends Context.Service<
  CallingWorker,
  { readonly now: Effect.Effect<Calling, never, IIIWorker> }
>()("connect/CallingWorker") {}

const Stamped = Schema.Struct({ _caller_worker_id: Schema.NonEmptyString });
const stampedOn = Schema.decodeUnknownOption(Stamped);

interface Connected {
  readonly name: string;
  readonly namespace: string;
}

/** The connected workers by their connection's id, those without an id or a name left out. */
const byConnection = (
  { workers }: typeof workersList.output.Type,
  own: string
): ReadonlyMap<string, Connected> =>
  new Map(
    workers.flatMap(({ id, name, namespace }) =>
      id === undefined || id === "" || name === null || name === ""
        ? []
        : [[id, { name, namespace: namespace ?? own }] as const]
    )
  );

export const callingWorkerLayer = Layer.effect(
  CallingWorker,
  Effect.gen(function* callingWorker() {
    // III_NAMESPACE places connect, as the SDK reads it.
    const own = yield* Config.String("III_NAMESPACE").pipe(
      Config.withDefault(""),
      Effect.map((named) => named.trim() || DEFAULT_NAMESPACE),
      Effect.orElseSucceed(() => DEFAULT_NAMESPACE)
    );
    const seen = yield* Ref.make<ReadonlyMap<string, Connected>>(new Map());
    // One question to the engine at a time. A call that waited for one asked after the call came
    // takes that answer, so many calls at once from new connections ask once or twice, not each.
    const asking = yield* Semaphore.make(1);
    let asked = 0;
    let answered = false;
    const ask = call(workersList, {}, { timeout: LISTED_WITHIN }).pipe(
      Effect.tapCause((cause) =>
        Effect.logWarning(
          "engine::workers::list did not answer, so connect cannot tell which worker is calling",
          cause
        )
      ),
      Effect.option,
      // Replaced, not merged: workers that went away are forgotten.
      Effect.flatMap((listed) =>
        Option.isSome(listed)
          ? Ref.set(seen, byConnection(listed.value, own)).pipe(Effect.as(true))
          : Effect.succeed(false)
      )
    );
    /**
     * Whether what is remembered answers this call now: it has the connection, or the engine was
     * asked after the call came.
     */
    const askedSince = (
      before: number,
      found: (seen: ReadonlyMap<string, Connected>) => boolean
    ) =>
      Effect.gen(function* askOnce() {
        if (found(yield* Ref.get(seen))) {
          return true;
        }
        if (asked === before) {
          asked += 1;
          answered = false;
          answered = yield* ask;
        }
        return answered;
      }).pipe(asking.withPermits(1));
    const now = Effect.gen(function* callingNow() {
      const invocation = yield* CurrentInvocation;
      const stamped = stampedOn(invocation?.payload);
      if (invocation === undefined || Option.isNone(stamped)) {
        return NOBODY;
      }
      const { _caller_worker_id: id } = stamped.value;
      const given = invocation.caller?.worker;
      // A connection may take another name later: what is remembered stands only while the engine
      // still gives the call that name. One it gives none (a call right after connecting) is
      // looked up by its id alone.
      const agrees = (worker: Connected | undefined): worker is Connected =>
        worker !== undefined &&
        (given === undefined || given === "" || given === worker.name);
      const before = asked;
      let worker = (yield* Ref.get(seen)).get(id);
      if (!agrees(worker)) {
        if (!(yield* askedSince(before, (known) => agrees(known.get(id))))) {
          return UNKNOWN;
        }
        worker = (yield* Ref.get(seen)).get(id);
      }
      if (!agrees(worker)) {
        // One the engine names and leaves out of its list is no worker (a tab of the console), and
        // asking again changes nothing. One without a name yet, or whose name changes right now,
        // may be anyone's, its service's own worker included: that is not knowing.
        const named = given !== undefined && given !== "";
        return named && worker === undefined ? NOBODY : UNKNOWN;
      }
      return worker.namespace === own
        ? ({ _tag: "worker", name: worker.name } as const)
        : NOBODY;
    });
    return CallingWorker.of({ now });
  })
);
