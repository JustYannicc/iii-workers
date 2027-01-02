/* oxlint-disable max-classes-per-file -- the contracts' typed failures read best beside the contracts. */
// What client-auth offers. rbac-proxy calls `client-auth::authenticate` once per connection; a
// signed-in client reads its own grant with `client-auth::self`; a worker that serves clients asks
// `client-auth::check` at each call whether the calling client may still call that function.
// Callers import this file (`import { check } from "client-auth/contracts"`).
import { ClientLimit } from "connect/contracts";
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

/**
 * What a function compares its target with before it answers a client: the account, or the
 * account and the repository.
 */
export const Applies = Schema.Literals(["account", "repository"]);
export type LimitKind = typeof Applies.Type;

export const authenticate = defineFunction({
  callerBound: true,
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
  title: "Show what this client may call",
  callerBound: true,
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
  callerBound: true,
  description:
    "Whether the connection a call came from is a client that may call that function now, and the client's limits when the function enforces them: read fresh at each call, so a client removed or narrowed is refused at once. Fails with NotAllowed otherwise, and with CallFailed when connect or the engine cannot answer: refuse the call on both.",
  error: Schema.Union([NotAllowed, CallFailed]),
  id: "client-auth::check",
  input: Schema.Struct({
    applies: Schema.optionalKey(
      Applies.annotate({
        description:
          "What the function compares its target with before it answers: the account, or the account and the repository. Refused unless the deployment lists the function so; left out by one that enforces no limits, and refused if it is listed as one that does.",
      })
    ),
    function_id: Schema.String.annotate({
      description: "The function the client called.",
    }),
    worker_id: Schema.String.annotate({
      description:
        "The `_caller_worker_id` the engine stamped on that call's payload. A connection that declared no process id is never found.",
    }),
  }),
  internal: true,
  // The answer says what the client may read.
  observable: false,
  output: Schema.Struct({
    client: Schema.String.annotate({
      description:
        "The client's id, the same across its connections and new keys.",
    }),
    limits: Schema.optionalKey(
      Schema.Array(ClientLimit).check(Schema.isMinLength(1)).annotate({
        description:
          "There when `applies` was given, never empty: an answer without it is a client-auth that knows no limits, so refuse the call. The target must match one entry whole: service, host, account and, for a repository, its exact path. Without a match, refuse the call.",
      })
    ),
  }),
  readOnly: true,
});

export const refuseObserver = defineFunction({
  description:
    "rbac-proxy's hook for a client that asks to observe a function: always refuses, since it would see what other callers send and get.",
  error: NotAllowed,
  id: "client-auth::refuse-observer",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({}),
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
          "limits_missing",
          "limits_ignored",
        ]),
      })
    ),
  }),
  readOnly: true,
});
