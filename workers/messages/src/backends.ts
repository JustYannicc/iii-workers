// Finding the backends and asking them. A backend is whoever serves
// `messages-<backend>::accounts::list`; the engine's function list says which are running, so a
// new backend needs no change here and no registration that a restart could lose.
import { Effect, Schema } from "effect";
import { call, CallFailed, defineFunction, neverLanded } from "iii-effect";
import type { FunctionSpec, IIIWorker } from "iii-effect";

import { backendContracts, backendWorker } from "./backend.ts";
import type { BackendContracts } from "./backend.ts";
import {
  BACKEND_NAME,
  BackendUnavailable,
  NoSuchBackend,
  OutcomeUnknown,
} from "./model.ts";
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

/** The backend is not running; which ones are, as far as the engine says. */
const notRunning = (backend: string) =>
  running.pipe(
    // Swallowed on purpose: the list only names the running backends in a NoSuchBackend that fails
    // the call anyway.
    Effect.catch(() => Effect.succeed<readonly string[]>([])),
    Effect.flatMap((names) =>
      Effect.fail(new NoSuchBackend({ backend, running: names }))
    )
  );

/**
 * Calls one backend's function. A backend that is not running is `NoSuchBackend`, naming those
 * that are. What the backend says itself passes on as it is.
 */
const reach = <I, O, E>(
  backend: string,
  pick: (contracts: BackendContracts) => FunctionSpec<I, O, E>,
  input: NoInfer<I>,
  seconds: number
) =>
  Effect.gen(function* reaching() {
    return yield* call(pick(backendContracts(backend)), input, {
      timeout: `${seconds} seconds`,
    }).pipe(
      Effect.catch(
        (
          error: E | CallFailed
        ): Effect.Effect<never, E | CallFailed | NoSuchBackend, IIIWorker> =>
          error instanceof CallFailed && error.code === "function_not_found"
            ? notRunning(backend)
            : Effect.fail(error)
      )
    );
  });

const noAnswerIn = (seconds: number) => `no answer in ${seconds} seconds`;

/** Asks a backend to read. One that does not answer in time is `BackendUnavailable`. */
export const ask = <I, O, E>(
  backend: string,
  pick: (contracts: BackendContracts) => FunctionSpec<I, O, E>,
  input: NoInfer<I>
) =>
  Effect.gen(function* asking() {
    const { backendSeconds } = yield* settings.get;
    return yield* reach(backend, pick, input, backendSeconds).pipe(
      Effect.mapError((error) =>
        error instanceof CallFailed && error.code === "TIMEOUT"
          ? new BackendUnavailable({
              backend,
              reason: noAnswerIn(backendSeconds),
            })
          : error
      )
    );
  });

/** The codes of a call that ended before the backend's handler ran, beside what `neverLanded` tells. */
const NEVER_RAN = new Set([
  "denied",
  "held",
  "invalid_input",
  "rules_unavailable",
]);

/**
 * Asks a backend to write. When no answer came that can be read (none in time, a crash, one that
 * does not fit the contract), the backend may have acted: that is `OutcomeUnknown`, since a write
 * said to have failed is made again, and the message goes out twice.
 */
export const askToWrite = <I, O, E>(
  backend: string,
  pick: (contracts: BackendContracts) => FunctionSpec<I, O, E>,
  input: NoInfer<I>
) =>
  Effect.gen(function* asking() {
    const { backendSeconds } = yield* settings.get;
    const asked = pick(backendContracts(backend));
    return yield* reach(backend, pick, input, backendSeconds).pipe(
      Effect.mapError((error) =>
        error instanceof CallFailed &&
        !neverLanded(error, asked) &&
        !NEVER_RAN.has(error.code)
          ? new OutcomeUnknown({
              backend,
              reason:
                error.code === "TIMEOUT"
                  ? noAnswerIn(backendSeconds)
                  : `its answer was lost (${error.code})`,
            })
          : error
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

/** The networks a backend that answered could not ask itself, each said as unanswered. */
export const silentAt = (backend: string, networks: readonly string[] = []) =>
  networks.map((network) => ({
    backend,
    network,
    reason: `${network} did not answer just now, so what is there is missing here`,
  }));

/** The networks on which an account is not connected, each said as unanswered: its chats are old. */
export const unconnectedAt = (
  backend: string,
  networks: readonly string[] = []
) =>
  networks.map((network) => ({
    backend,
    network,
    reason: `an account on ${network} is not connected just now, so what arrived since is missing here: messages::accounts::list shows what it needs, and one missing there needs a new sign-in`,
  }));

/** What an answer says is missing from it, by network. */
export interface SaysMissing {
  readonly silent_networks?: readonly string[];
  readonly unconnected_networks?: readonly string[];
}
export const missingAt = (backend: string, answer: SaysMissing) => [
  ...silentAt(backend, answer.silent_networks),
  ...unconnectedAt(backend, answer.unconnected_networks),
];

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
