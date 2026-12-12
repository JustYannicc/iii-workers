// Which version of the backend contract a library's backend speaks: asked before the layer calls
// it, held for a minute (it changes only when the backend's worker is updated), and refused with
// ContractMismatch when it is not the layer's own.
import { Effect, Schema } from "effect";
import { call, CallFailed } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { CONTRACT } from "./backend.ts";
import { ContractMismatch } from "./contracts.ts";
import type { Route } from "./route.ts";
import { LibraryUnavailable } from "./shapes.ts";

/** The version the layer speaks, as a backend says it. */
export const EXPECTED = `${CONTRACT.contract}/${CONTRACT.version}`;

// The engine's own description of functions: whether one is registered, and how many observe it.
export const functionsInfo = defineFunction({
  description: "Describe functions: their owner and how many observe them.",
  id: "engine::functions::info",
  input: Schema.Struct({ function_ids: Schema.Array(Schema.String) }),
  output: Schema.Struct({
    functions: Schema.Array(
      Schema.Struct({
        // Set, such as not_found, when the function is not registered.
        error: Schema.optionalKey(Schema.String),
        function_id: Schema.String,
        observer_count: Schema.optionalKey(Schema.Int),
      })
    ),
  }),
});

const HOLDS_MS = 60_000;
// A backend's answer, by worker, and when it was read.
const heard = new Map<string, { readonly at: number; readonly ok: boolean }>();

/** Forget every version read: for tests that serve one backend at two versions in a row. */
export const forgetVersions = () => {
  heard.clear();
};

const mismatch = (route: Route, speaks: string | null) =>
  new ContractMismatch({
    backend: route.worker,
    expected: EXPECTED,
    library: route.name,
    speaks,
  });

/** Whether `worker` serves anything of the contract at all: running but on no version, or not running. */
const servesAny = (route: Route) =>
  call(
    functionsInfo,
    { function_ids: [route.functions.list.id] },
    { timeout: "2 seconds" }
  ).pipe(
    Effect.map(({ functions }) =>
      functions.some(
        (each) =>
          each.function_id === route.functions.list.id &&
          each.error === undefined
      )
    ),
    Effect.orElseSucceed(() => false)
  );

/**
 * Succeeds when the library's backend speaks the layer's version of the contract. Asking takes a
 * quarter of `callSeconds` at most, and at most 2 seconds, so photos::add stays within a caller's
 * 30 seconds; a backend that speaks it is not asked again for a minute, one that does not is
 * asked on every call.
 */
export const spoken = (route: Route) =>
  Effect.gen(function* asked() {
    const held = heard.get(route.worker);
    if (held !== undefined && Date.now() - held.at < HOLDS_MS && held.ok) {
      return yield* Effect.void;
    }
    const answer = yield* call(
      route.functions.version,
      {},
      { timeout: Math.min(2000, Math.max(1000, route.timeout / 4)) }
    ).pipe(
      Effect.map((said) => ({ said }) as const),
      Effect.catchIf(
        (failure): failure is CallFailed => failure instanceof CallFailed,
        (failure) => Effect.succeed({ failure } as const)
      )
    );
    if ("said" in answer) {
      const speaks = `${answer.said.contract}/${answer.said.version}`;
      if (speaks !== EXPECTED) {
        heard.delete(route.worker);
        return yield* mismatch(route, speaks);
      }
      heard.set(route.worker, { at: Date.now(), ok: true });
      return yield* Effect.void;
    }
    if (answer.failure.code === "function_not_found") {
      return yield* (yield* servesAny(route))
        ? mismatch(route, null)
        : new LibraryUnavailable({
            reason: `${route.worker} is not running`,
          });
    }
    if (answer.failure.code === "invalid_output") {
      return yield* mismatch(route, "unreadable");
    }
    return yield* new LibraryUnavailable({
      reason: `${route.worker} did not say which version of the photos backend contract it speaks (${answer.failure.code}): ${answer.failure.message}`,
    });
  });
