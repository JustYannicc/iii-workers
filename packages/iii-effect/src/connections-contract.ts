// What a worker needs to be connected, as schemas and the contract of `<worker>::connections`,
// with nothing that needs Node: a worker's page (connect's Connections page) imports it through
// `iii-effect/contract`. The layer that serves it is in connections.ts.
import * as Schema from "effect/Schema";

import { defineFunction } from "./contract.ts";
import { connectionsId } from "./ids.ts";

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
