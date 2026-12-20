// What the worker offers: the three functions iii's secrets worker calls when its vault backend
// is this worker (`backend: {provider: worker, worker: onepassword}`), and a status.
//
// The three are the secrets worker's backend contract, as it calls `<worker>::secrets::<op>`: a
// failure is a reply, `{ error: { code, message } }`, never a thrown error, and no message
// quotes a value. Only `get`'s reply carries one.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

/** A failure, as the secrets worker reads it from the reply. */
export const ErrorReply = Schema.Struct({
  error: Schema.Struct({
    code: Schema.String.annotate({
      description:
        "SECRET_FORBIDDEN, SECRET_NOT_FOUND, BACKEND_AUTH_FAILED, or another code of this worker's.",
    }),
    message: Schema.String.annotate({
      description: "What went wrong, in words. Never a value.",
    }),
  }),
});

// The engine writes the calling connection's id into every object payload, over whatever the
// caller sent; the worker maps it to a worker name with engine::workers::list.
const stamped = {
  _caller_worker_id: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Stamped by the engine: the calling connection's id. Whatever a caller sends here is overwritten.",
    })
  ),
};

const name = Schema.String.annotate({
  description: "The secret's name in the secrets worker; the item's title.",
});
const reference = Schema.String.annotate({
  description:
    "Where the value is: this worker's own id for the item, as `put` returned it. Opaque to the secrets worker.",
});

const backend = {
  // Not in the engine's default listings: only the secrets worker calls these.
  internal: true,
  // Nobody may observe them: an observer would receive the value.
  observable: false,
} as const;

export const put = defineFunction({
  ...backend,
  description:
    "The secrets worker's vault backend: stores a secret's value as a new 1Password item, always a new one, so the item a record points at stays live until the secrets worker has saved the switch. Answers only the secrets worker.",
  id: "onepassword::secrets::put",
  // A new item in the person's own vault, for the person's own secrets worker.
  onBehalf: "nobody_else",
  input: Schema.Struct({
    name,
    value: Schema.String.annotate({ description: "The value to store." }),
    ...stamped,
  }),
  output: Schema.Union([Schema.Struct({ reference }), ErrorReply]),
});

export const get = defineFunction({
  ...backend,
  description:
    "The secrets worker's vault backend: reads a secret's value from the 1Password item at `reference`. Answers only the secrets worker.",
  id: "onepassword::secrets::get",
  readOnly: true,
  returnsCredential:
    "the secrets worker, which hands a value only to that secret's readers; never an agent, and this function answers no caller but secrets",
  input: Schema.Struct({ name, reference, ...stamped }),
  output: Schema.Union([
    Schema.Struct({
      value: Schema.String.annotate({ description: "The stored value." }),
    }),
    ErrorReply,
  ]),
});

export const remove = defineFunction({
  ...backend,
  description:
    "The secrets worker's vault backend: deletes the 1Password item at `reference`. Answers only the secrets worker.",
  id: "onepassword::secrets::delete",
  // An item of the person's own vault this worker created.
  onBehalf: "nobody_else",
  input: Schema.Struct({ name, reference, ...stamped }),
  output: Schema.Union([
    Schema.Struct({
      deleted: Schema.Boolean.annotate({
        description: "Whether an item was deleted; false when it was gone.",
      }),
    }),
    ErrorReply,
  ]),
});

export const items = defineFunction({
  internal: true,
  observable: false,
  readOnly: true,
  id: "onepassword::items",
  description:
    "For the console and iii call. List this worker's items in its configured vault that no current secret references. Include referenced items on request. Never reads item fields.",
  input: Schema.Struct({
    includeReferenced: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Also list items that a current secret references. Defaults to false.",
      })
    ),
  }),
  output: Schema.Union([
    Schema.Struct({
      items: Schema.Array(
        Schema.Struct({
          createdAt: Schema.Int.annotate({
            description: "Creation time in milliseconds since the Unix epoch.",
          }),
          id: Schema.String,
          referenced: Schema.Boolean,
          removableAt: Schema.optionalKey(
            Schema.Int.annotate({
              description:
                "Earliest removal time in Unix milliseconds, shown in the console.",
            })
          ),
          title: Schema.String,
          updatedAt: Schema.Int.annotate({
            description: "Last change in milliseconds since the Unix epoch.",
          }),
        })
      ),
    }),
    ErrorReply,
  ]),
});

export class RemovalFailed extends Schema.TaggedError<RemovalFailed>()(
  "RemovalFailed",
  { code: Schema.String }
) {}

export const removeOrphan = defineFunction({
  internal: true,
  observable: false,
  onBehalf: "nobody_else",
  id: "onepassword::items::remove",
  description:
    "Remove one unreferenced item by exact id after its safety interval. Only the console and the secrets worker may ask.",
  input: Schema.Struct({
    id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9]+$/u)).annotate({
      description: "One exact 1Password item id in the configured vault.",
    }),
    ...stamped,
  }),
  output: Schema.Struct({
    count: Schema.Int,
    ids: Schema.Array(Schema.String),
  }),
  error: RemovalFailed,
});

/** Why the worker can or cannot reach its vault, as a fixed code. */
export const StatusReason = Schema.Literals([
  "ok",
  "token_missing",
  "token_file_exposed",
  "vault_not_set",
  "auth_failed",
  "vault_not_found",
  "vault_ambiguous",
  "permission_denied",
  "rate_limited",
  "unreachable",
]);

export const status = defineFunction({
  description:
    "Whether the worker can keep secrets in 1Password: a service account token is set, a vault is configured, and that vault is reachable with the token. Never a value or an item's title.",
  id: "onepassword::status",
  input: Schema.Struct({
    fresh: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Look the vault up again now, past the answers kept for a few minutes: one 1Password request, at most once every 30 seconds; a fresh call within that gets the last fresh answer. Defaults to false.",
      })
    ),
  }),
  output: Schema.Struct({
    checked_at: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "With fresh, and a token there: when 1Password was asked, as an ISO 8601 instant, at most 30 seconds ago.",
      })
    ),
    reachable: Schema.Boolean.annotate({
      description: "The vault was found with the token, just now.",
    }),
    reason: StatusReason.annotate({
      description:
        "ok, or why not: token_missing, token_file_exposed, vault_not_set, auth_failed, vault_not_found, vault_ambiguous, permission_denied, rate_limited, unreachable.",
    }),
    token: Schema.Boolean.annotate({
      description:
        "A usable token is there: OP_SERVICE_ACCOUNT_TOKEN, or the first line of an owner-only file OP_SERVICE_ACCOUNT_TOKEN_FILE names.",
    }),
    vault: Schema.Boolean.annotate({
      description: "The `vault` setting is set.",
    }),
  }),
  readOnly: true,
});

/**
 * The name the caller check tries: reserved, never a real secret. `callerCheck` refuses to try
 * while anything is stored under it.
 */
export const PROBE_NAME = "IIIVERIFY_CALLER_CHECK_PROBE";

export const callerCheck = defineFunction({
  description:
    "Proves the secrets worker refuses a worker that is not one of its managers: asks secrets::access to share a reserved name no secret has, and reports what secrets answered. A secrets worker that checks callers refuses (SECRET_FORBIDDEN); a secrets worker without this check answers SECRET_NOT_FOUND. Nothing is written either way, and nothing is tried while that name exists.",
  id: "onepassword::caller-check",
  input: Schema.Struct({}),
  output: Schema.Struct({
    code: Schema.String.annotate({
      description:
        "What secrets answered: SECRET_FORBIDDEN, SECRET_NOT_FOUND, ACCEPTED (it shared it), PROBE_NAME_TAKEN (nothing tried), or the engine's code when secrets could not be asked.",
    }),
    refused: Schema.Boolean.annotate({
      description: "secrets refused this worker (SECRET_FORBIDDEN).",
    }),
  }),
  readOnly: true,
});

/**
 * How the probe secrets `roundTrip` writes, reads, rotates and deletes are named: this, then `_`
 * and a random part of the run's own, so no run ever touches a secret it did not make.
 */
export const ROUND_TRIP_PREFIX = "IIIVERIFY_ONEPASSWORD_ROUND_TRIP";

export const roundTrip = defineFunction({
  description:
    "Proves the secrets worker keeps values in 1Password, end to end: as a worker of its own, this creates a probe secret of the run's own, IIIVERIFY_ONEPASSWORD_ROUND_TRIP_ and a random part, with itself as its only reader (compare-and-set), checks the record says this worker keeps it, reads it back (resolve), rotates it and reads it back again, deletes it, and waits until every 1Password item made for it is gone. Answers which step failed, never a value; a run that fails part way deletes the probe it made before it answers, and touches no other secret, so a probe an interrupted run left stays for a person to delete. Each run spends about six 1Password requests, so only `iii call` (a caller named iii-cli:…) runs it, refused otherwise (step caller, code CALLER_REFUSED), and one at a time (step busy while another runs).",
  id: "onepassword::round-trip",
  input: Schema.Struct({}),
  // It writes and deletes one item of the person's own vault: its own probe.
  onBehalf: "nobody_else",
  output: Schema.Struct({
    code: Schema.optionalKey(
      Schema.String.annotate({
        description: "The code the failing step got, when it got one.",
      })
    ),
    itemsLeft: Schema.Int.annotate({
      description:
        "1Password items made for the probe that are still there afterwards; 0 when all is well.",
    }),
    ok: Schema.Boolean.annotate({ description: "Every step held." }),
    step: Schema.String.annotate({
      description:
        "done, or the first step that failed: clear, create, kept-by, read, rotate, read-rotated, delete, items-gone; caller when the caller is not iii call, busy while another run is going.",
    }),
  }),
});
