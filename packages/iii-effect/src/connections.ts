// What a worker needs to be connected, declared in its package.json (`connections.needs`) and served
// as `<worker>::connections`, read-only and internal, so the Connections overview on the engine can
// read it: an account through connect, a key of its own (by its secret:// setting, or an
// environment variable with why), a sign-in by hand through web-sessions, or nothing ([]).
import { Effect, Layer, Schema } from "effect";

import { defineFunction } from "./contract.ts";
import { connectionsId } from "./ids.ts";
import { implement, serve } from "./serve.ts";
import { IIIWorker } from "./service.ts";

/** One thing a worker needs. */
export const Need = Schema.Union([
  Schema.Literal("account").annotate({
    description: "An account signed in or a key linked through connect.",
  }),
  Schema.Literal("sign_in_by_hand").annotate({
    description: "A site signed in by hand in a browser, through web-sessions.",
  }),
  Schema.Struct({
    key: Schema.Union([
      Schema.Struct({
        setting: Schema.String.annotate({
          description:
            "The worker's setting that names the key, as secret://NAME.",
        }),
      }),
      Schema.Struct({
        env: Schema.String.annotate({
          description: "The environment variable holding the key.",
        }),
        why: Schema.String.annotate({
          description: "Why it is not a secret:// setting.",
        }),
      }),
    ]),
  }).annotate({
    description: "A key or token of the worker's own, outside connect.",
  }),
]);

/** What a worker needs to be connected: [] for nothing. */
export const Connections = Schema.Struct({ needs: Schema.Array(Need) });

/** The contract of a worker's `<worker>::connections`. */
export const connectionsContract = (worker: string) =>
  defineFunction({
    description: `What ${worker} needs to be connected: an account through connect, a key of its own, a sign-in by hand, or nothing. Read by the Connections overview.`,
    guard: {
      unguarded:
        "It says only what kind of credential the worker needs, never one: public by design.",
    },
    id: connectionsId(worker),
    input: Schema.Struct({}),
    internal: true,
    output: Connections,
    readOnly: true,
  });

const decodeConnections = Schema.decodeUnknownEffect(Connections);

/** A key of the worker's own, as package.json gives it. */
interface KeyGiven {
  readonly key:
    | { readonly setting: string }
    | { readonly env: string; readonly why: string };
}

/** A worker's package.json `connections` as a JSON import types it: decoded at start. */
export interface ConnectionsGiven {
  readonly needs: readonly (string | KeyGiven)[];
}

/**
 * Serves `<worker>::connections` with the declaration given (the worker's package.json
 * `connections`), checked at start: a declaration that is not one stops the worker.
 */
export const servedConnections = (given: ConnectionsGiven) =>
  Layer.unwrap(
    Effect.gen(function* connectionsLayer() {
      const worker = yield* IIIWorker;
      const declared = yield* decodeConnections(given);
      return serve(
        implement(connectionsContract(worker.name), () =>
          Effect.succeed(declared)
        )
      );
    })
  );
