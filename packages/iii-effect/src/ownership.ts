// Whether the engine took the functions a worker registered. The SDK keeps a refused function
// (FUNCTION_NAMESPACE_CONFLICT: another worker exports the id) to itself, logged only to the
// OpenTelemetry log, so a worker whose functions were all refused would look healthy. This asks
// the engine after each connection and makes a refusal one failed wide event.
import { Data, Effect, Predicate, Schedule, Stream } from "effect";

import type { IIIWorker } from "./service.ts";
import { asUnit } from "./wide-event.ts";

class FunctionsRefused extends Data.TaggedError("FunctionsRefused")<{
  readonly message: string;
}> {}

const LIST = "engine::functions::list";

/** `function id → worker name` from the engine's function listing. */
const owners = (listing: unknown): Map<string, string> => {
  const functions = Predicate.hasProperty(listing, "functions")
    ? listing.functions
    : listing;
  const out = new Map<string, string>();
  if (Array.isArray(functions)) {
    for (const entry of functions as unknown[]) {
      if (
        Predicate.hasProperty(entry, "function_id") &&
        Predicate.hasProperty(entry, "worker_name") &&
        typeof entry.function_id === "string" &&
        typeof entry.worker_name === "string"
      ) {
        out.set(entry.function_id, entry.worker_name);
      }
    }
  }
  return out;
};

const checkOnce = (
  worker: IIIWorker["Service"],
  self: string,
  ids: readonly string[]
) =>
  worker
    .invoke({
      dispatch: undefined,
      functionId: LIST,
      metadata: undefined,
      namespace: undefined,
      // Internal functions too: a worker's own hooks (`on-config-change`, `ui-read`) are internal.
      payload: { include_internal: true },
      timeout: undefined,
    })
    .pipe(
      // Not reachable yet (a reconnect in progress): try again; an engine without the listing
      // (the test layer) has nothing to say.
      Effect.retry({
        schedule: Schedule.spaced("5 seconds"),
        times: 12,
        while: (error) => error.code !== "function_not_found",
      }),
      Effect.flatMap((listing) => {
        const held = owners(listing);
        const refused = ids.filter((id) => {
          const owner = held.get(id);
          return owner !== undefined && owner !== self;
        });
        if (refused.length === 0) {
          return Effect.void;
        }
        const message = refused
          .map((id) => `${id} is served by ${held.get(id)}`)
          .join("; ");
        return Effect.fail(
          new FunctionsRefused({
            message: `the engine refused ${refused.length} of this worker's functions: ${message}`,
          })
        ).pipe(
          asUnit("iii-effect::serve", {
            iii: { refused, worker: self },
          }),
          Effect.tapError((refusal) => Effect.logError(refusal.message))
        );
      }),
      Effect.ignore
    );

/**
 * Check after the first connection and after every reconnect, for as long as the scope lives.
 * `self` is the name the engine knows this process by (`engineName`).
 */
export const checkOwnership = (
  worker: IIIWorker["Service"],
  self: string,
  ids: readonly string[]
) =>
  Stream.concat(Stream.make(undefined), worker.reconnects).pipe(
    Stream.runForEach(() => checkOnce(worker, self, ids))
  );
