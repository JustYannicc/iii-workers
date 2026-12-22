/* oxlint-disable max-classes-per-file -- the contracts' typed failures read best beside the contracts. */
// What client-auth offers. rbac-proxy calls `client-auth::authenticate` once per connection; a
// signed-in client reads its own grant with `client-auth::self`; a worker that serves clients asks
// `client-auth::check` at each call whether the calling client may still call that function.
// Callers import this file (`import { check } from "client-auth/contracts"`).
import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";

/**
 * Every refusal, whatever its reason: an unknown key, a key that is known but not allowed here, a
 * caller that may not ask. The answer never says which. For authenticate that includes a client
 * list it cannot read; self and check say that as CallFailed.
 */
export class NotAllowed extends Schema.TaggedError<NotAllowed>()(
  "NotAllowed",
  {}
) {}

const FunctionIds = Schema.Array(Schema.String);

export const authenticate = defineFunction({
  description:
    "rbac-proxy's auth function: checks the connection's bearer against connect's engine clients and answers the functions that client may call. Only the proxy may call it.",
  error: NotAllowed,
  id: "client-auth::authenticate",
  input: Schema.Struct({
    endpoint: Schema.optionalKey(
      Schema.String.annotate({
        description: "The path being opened; only / is answered.",
      })
    ),
    headers: Schema.Record(Schema.String, Schema.String).annotate({
      description: "The upgrade request's headers, names in lower case.",
    }),
    ip_address: Schema.optionalKey(Schema.String),
    query_params: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.Array(Schema.String))
    ),
    registration_namespace: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "The proxy holds a session to the namespace the answer names; without it, nobody is admitted.",
      })
    ),
  }),
  internal: true,
  // The input carries the bearer: the engine refuses every observer of it.
  observable: false,
  output: Schema.Struct({
    allow_function_registration: Schema.Boolean,
    allowed_functions: FunctionIds,
    context: Schema.Struct({ client: Schema.String }),
    forbidden_functions: FunctionIds,
    namespaces: Schema.Record(Schema.String, FunctionIds),
    registration_namespace: Schema.String,
  }),
  readOnly: true,
});

export const self = defineFunction({
  description:
    "The calling client's own grant: its id and the functions it may call. Answers a client signed in through rbac-proxy only.",
  error: Schema.Union([NotAllowed, CallFailed]),
  id: "client-auth::self",
  input: Schema.Struct({}),
  // Every client holds this one, and a client may observe what it holds: another's answer included.
  observable: false,
  output: Schema.Struct({
    client: Schema.String,
    functions: FunctionIds,
  }),
  readOnly: true,
});

export const check = defineFunction({
  description:
    "Whether the connection a call came from is a client that may call that function now: read fresh at each call, so a client removed or narrowed is refused at once. Fails with NotAllowed otherwise, and with CallFailed when connect or the engine cannot answer: refuse the call on both.",
  error: Schema.Union([NotAllowed, CallFailed]),
  id: "client-auth::check",
  input: Schema.Struct({
    function_id: Schema.String.annotate({
      description: "The function the client called.",
    }),
    worker_id: Schema.String.annotate({
      description:
        "The `_caller_worker_id` the engine stamped on that call's payload. A connection that declared no process id is never found.",
    }),
  }),
  internal: true,
  output: Schema.Struct({
    client: Schema.String.annotate({
      description:
        "The client's id, the same across its connections and new keys.",
    }),
  }),
  readOnly: true,
});

export const status = defineFunction({
  description:
    "Whether client-auth can answer, how many functions a client may be given, and which engine clients it refuses and why. Names clients by id only.",
  error: CallFailed,
  id: "client-auth::status",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({
    grantable: Schema.Int,
    proxy: Schema.Boolean.annotate({
      description: "The proxy's worker name is set.",
    }),
    refused: Schema.Array(
      Schema.Struct({
        client: Schema.String,
        reason: Schema.Literals([
          "malformed",
          "duplicate",
          "above_ceiling",
          "scoped",
        ]),
      })
    ),
  }),
  readOnly: true,
});
