// What a worker needs to be connected, as schemas and the contract of `<worker>::connections`,
// with nothing that needs Node: `iii-effect/connections-contract`, an entry of its own, since only
// connect's Connections page draws it and every other page would carry it along with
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

/** How connect finds out whether the worker's own key works. */
export const Works = Schema.Struct({
  not_set: Schema.Array(Schema.NonEmptyString).annotate({
    description: "The tags of its failures that mean it has no usable key.",
  }),
  read: Schema.NonEmptyString.annotate({
    description:
      "A read-only function of the worker's own that takes no input and succeeds only while its key works.",
  }),
  refused: Schema.Array(Schema.NonEmptyString).annotate({
    description: "The tags of its failures that mean the key was refused.",
  }),
});

const settingsField = Schema.optionalKey(Schema.NonEmptyString);

/** What a worker declares in its manifest, with [] for no needs. */
export const Connections = Schema.Struct({
  limits_page: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*$/u)),
      label: Schema.NonEmptyString,
    }).annotate({
      description:
        "The worker’s console page for usage limits, by page id and link text.",
    })
  ),
  name: Schema.optionalKey(Schema.NonEmptyString),
  needs: Schema.Array(Need),
  settings: Schema.optionalKey(Schema.Struct({ field: settingsField })),
  works: Schema.optionalKey(Works),
});

/** The running worker adds the actual configuration entry to its settings link. */
export const ConnectionDeclaration = Schema.Struct({
  ...Connections.fields,
  settings: Schema.optionalKey(
    Schema.Struct({
      configuration_id: Schema.NonEmptyString,
      field: settingsField,
    })
  ),
});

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
    output: ConnectionDeclaration,
    readOnly: true,
  });
