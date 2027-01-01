// Routing: which library a call goes to, and the call to its backend. A caller names a library
// at most; the backend behind it and its account come from settings, never from the caller.
import { Effect, Record } from "effect";
import { call, CallFailed, EvlogLogger } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { backend } from "./backend.ts";
import type { Backend } from "./backend.ts";
import { UnknownLibrary } from "./contracts.ts";
import { settings } from "./settings.ts";
import {
  BackendFailed,
  LibraryRefused,
  LibraryUnavailable,
  NotFound,
  OutcomeUnknown,
} from "./shapes.ts";
import { spoken } from "./versions.ts";

export interface Route {
  readonly name: string;
  readonly worker: string;
  readonly account: string | undefined;
  readonly functions: Backend;
  readonly timeout: number;
}

// One set of contracts per backend worker, made once.
const made = new Map<string, Backend>();
const functionsOf = (worker: string) => {
  const known = made.get(worker);
  if (known !== undefined) {
    return known;
  }
  const fresh = backend(worker);
  made.set(worker, fresh);
  return fresh;
};

/** The library named, or the default, as settings describe it. */
export const routeTo = (name: string | undefined) =>
  Effect.gen(function* route() {
    // Until the stored settings are read the worker runs on its defaults, which could send a
    // photo to the wrong library or account: wait for the real ones instead.
    if (!(yield* settings.loaded)) {
      return yield* new LibraryUnavailable({
        reason:
          "photos has no settings it accepted yet: they may still be loading, or the stored ones were refused (photos::on-config-change shows why, such as a default that is not one of the libraries); calls answer this until settings it accepts are read",
      });
    }
    const current = yield* settings.get;
    const chosen = name ?? current.default;
    const entry = Object.hasOwn(current.libraries, chosen)
      ? current.libraries[chosen]
      : undefined;
    if (entry === undefined) {
      return yield* new UnknownLibrary({
        known: Record.keys(current.libraries),
        library: chosen,
      });
    }
    const log = yield* EvlogLogger;
    log.set({ photos: { backend: entry.backend, library: chosen } });
    return {
      account: entry.account,
      functions: functionsOf(entry.backend),
      name: chosen,
      timeout: current.callSeconds * 1000,
      worker: entry.backend,
    } satisfies Route;
  });

/** The layer's id for one of the backend's own ids (ids.ts reads them back). */
export const idOf = (route: Route, own: string) =>
  `${route.name}:${route.worker}:${route.account ?? "-"}:${own}`;

// What the engine's codes mean for the caller. For a change, only the codes known to stop a call
// before the backend acts are safe; any other code, known or not, leaves the outcome unknown.
// A rule saying no is a refusal: sending it again does not help.
const REFUSED = new Set(["denied", "held", "FORBIDDEN"]);
const NEVER_RAN = new Set([
  // The engine did not say who called: nothing ran, and a moment later it may.
  "caller_unanswered",
  "function_not_found",
  "invalid_input",
  // The rules could not be read: nothing ran, and later it may.
  "rules_unavailable",
  ...REFUSED,
]);
// For a read: no answer in time, or a stop on the way; asking again may help.
const PASSING = new Set([
  "TIMEOUT",
  "caller_unanswered",
  "interrupted",
  "invocation_stopped",
]);

/** A backend's call that ended in the engine, as one of the contract's failures. */
const failureOf = (
  route: Route,
  contract: {
    readonly byNameOnly?: string | undefined;
    readonly id: string;
    readonly readOnly?: boolean | undefined;
  },
  code: string,
  message: string
) => {
  const write = contract.readOnly !== true && contract.byNameOnly === undefined;
  if (code === "function_not_found") {
    return new LibraryUnavailable({
      reason: `${route.worker} is not running, or does not serve ${contract.id}`,
    });
  }
  if (code === "invalid_input") {
    // The layer checked the input against its own copy of the contract, so the backend most
    // likely runs another version of it.
    return new LibraryRefused({
      reason: `${route.worker} refused the input, most likely serving another version of the photos backend contract: ${message}`,
    });
  }
  if (REFUSED.has(code)) {
    return new LibraryRefused({
      reason: `the call to ${contract.id} was not allowed (${code}): ${message}`,
    });
  }
  if (write && !NEVER_RAN.has(code)) {
    return new OutcomeUnknown({
      reason:
        code === "TIMEOUT"
          ? `${route.worker} did not answer within ${route.timeout / 1000} seconds`
          : `${route.worker} failed with ${code}: ${message}`,
    });
  }
  if (code === "rules_unavailable" || PASSING.has(code)) {
    return new LibraryUnavailable({
      reason:
        code === "TIMEOUT"
          ? `${route.worker} did not answer within ${route.timeout / 1000} seconds`
          : `the call to ${contract.id} ended with ${code}: ${message}`,
    });
  }
  // Any other code on a read (an answer too large, one the layer cannot read, a crash, a code
  // the layer does not know) is passed on as it came.
  return new BackendFailed({
    code: /^[a-z][a-z0-9_]{0,63}$/u.test(code.toLowerCase())
      ? code.toLowerCase()
      : "engine_failure",
    reason: `${route.worker}: ${message}`,
  });
};

/**
 * Call a backend function, once the backend has said it speaks the layer's version of the
 * contract. Its own failures (LibraryFailure) pass through as it answered them; a call that ended
 * in the engine becomes one of them (see failureOf).
 */
export const ask = <I, O, E>(
  route: Route,
  contract: FunctionSpec<I, O, E>,
  input: I
) =>
  spoken(route).pipe(
    Effect.andThen(call(contract, input, { timeout: route.timeout })),
    Effect.catchIf(
      (failure): failure is CallFailed => failure instanceof CallFailed,
      (failure) =>
        Effect.fail(failureOf(route, contract, failure.code, failure.message))
    ),
    // A backend names what it did not find by its own id; the caller knows the layer's.
    Effect.mapError((failure) =>
      failure instanceof NotFound
        ? new NotFound({ id: idOf(route, failure.id), what: failure.what })
        : failure
    )
  );
