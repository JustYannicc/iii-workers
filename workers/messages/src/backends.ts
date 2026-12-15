// Finding the backends and asking them. A backend is whoever serves
// `messages-<backend>::accounts::list`; the engine's function list says which are running, so a
// new backend needs no change here and no registration that a restart could lose.
import { Effect, Schema } from "effect";
import { call, CallFailed, defineFunction } from "iii-effect";
import type { FunctionSpec, IIIWorker } from "iii-effect";

import { backendContracts, backendWorker } from "./backend.ts";
import type { BackendContracts } from "./backend.ts";
import { BACKEND_NAME, BackendUnavailable, NoSuchBackend } from "./model.ts";
import { settings } from "./settings.ts";

export const listFunctions = defineFunction({
  description: "The functions on the engine.",
  id: "engine::functions::list",
  input: Schema.Struct({
    include_internal: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Struct({
    functions: Schema.Array(Schema.Struct({ function_id: Schema.String })),
  }),
});

const BACKEND = new RegExp(
  `^${backendWorker(`(?<backend>${BACKEND_NAME})`)}::accounts::list$`,
  "u"
);

/** The backends running now, by name. Their functions are internal, so the listing asks for those. */
export const running: Effect.Effect<readonly string[], CallFailed, IIIWorker> =
  call(listFunctions, { include_internal: true }).pipe(
    Effect.map(({ functions }) =>
      functions
        .map((each) => BACKEND.exec(each.function_id)?.groups?.backend)
        .filter((each): each is string => each !== undefined)
        .toSorted()
    )
  );

/**
 * Calls one backend's function. A backend that is not running is `NoSuchBackend`, naming those
 * that are; one that does not answer in time is `BackendUnavailable`. What the backend says
 * itself passes on as it is.
 */
export const ask = <I, O, E>(
  backend: string,
  pick: (contracts: BackendContracts) => FunctionSpec<I, O, E>,
  input: NoInfer<I>
) =>
  Effect.gen(function* asking() {
    const { backendSeconds } = yield* settings.get;
    const settle = (
      failed: CallFailed
    ): Effect.Effect<
      never,
      CallFailed | NoSuchBackend | BackendUnavailable,
      IIIWorker
    > => {
      if (failed.code === "function_not_found") {
        return running.pipe(
          // Swallowed on purpose: the list only names the running backends in a NoSuchBackend
          // that fails the call anyway.
          Effect.catch(() => Effect.succeed<readonly string[]>([])),
          Effect.flatMap((names) =>
            Effect.fail(new NoSuchBackend({ backend, running: names }))
          )
        );
      }
      if (failed.code === "TIMEOUT") {
        return Effect.fail(
          new BackendUnavailable({
            backend,
            reason: `no answer in ${backendSeconds} seconds`,
          })
        );
      }
      return Effect.fail(failed);
    };
    return yield* call(pick(backendContracts(backend)), input, {
      timeout: `${backendSeconds} seconds`,
    }).pipe(
      Effect.catch(
        (
          error: E | CallFailed
        ): Effect.Effect<
          never,
          E | CallFailed | NoSuchBackend | BackendUnavailable,
          IIIWorker
        > => (error instanceof CallFailed ? settle(error) : Effect.fail(error))
      )
    );
  });

/** What an answer from every backend gave, and which could not answer and why. */
export interface Gathered<A> {
  readonly answers: readonly { readonly backend: string; readonly answer: A }[];
  readonly unanswered: readonly {
    readonly backend: string;
    readonly reason: string;
  }[];
}

/** Asks each of `backends` (every running one unless given) at once; one failing leaves the rest. */
export const gather = <A, E extends { readonly message: string }, R>(
  one: (backend: string) => Effect.Effect<A, E, R>,
  backends?: readonly string[]
): Effect.Effect<Gathered<A>, CallFailed, R | IIIWorker> =>
  Effect.gen(function* gathering() {
    const names = backends ?? (yield* running);
    const results = yield* Effect.forEach(
      names,
      (backend) =>
        one(backend).pipe(
          Effect.result,
          Effect.map((result) => ({ backend, result }))
        ),
      { concurrency: "unbounded" }
    );
    const gathered: Gathered<A> = {
      answers: results.flatMap(({ backend, result }) =>
        result._tag === "Success" ? [{ answer: result.success, backend }] : []
      ),
      unanswered: results.flatMap(({ backend, result }) =>
        result._tag === "Failure"
          ? [{ backend, reason: result.failure.message }]
          : []
      ),
    };
    return gathered;
  });
