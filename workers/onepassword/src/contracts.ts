// What the worker offers: the three functions iii's secrets worker calls when its vault backend
// is this worker (`backend: {provider: worker, worker: onepassword}`), and a status.
//
// The three are the secrets worker's backend contract, as it calls `<worker>::secrets::<op>`: a
// failure is a reply, `{ error: { code, message } }`, never a thrown error, and no message
// quotes a value. Only `get`'s reply carries one.
import { Schema } from "effect";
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
  title: "Keep a secret in 1Password",
  callerBound: true,
  ...backend,
  description:
    "The secrets worker's vault backend: stores a secret's value as a new 1Password item, always a new one, so the item a record points at stays live until the secrets worker has saved the switch. Answers only the secrets worker.",
  id: "onepassword::secrets::put",
  // A new item in the person's own vault, for the person's own secrets worker.
  onBehalf: "nobody_else",
  input: Schema.Struct({
    name,
    value: Schema.String.annotate({ description: "The value to store." }),
  }),
  output: Schema.Union([Schema.Struct({ reference }), ErrorReply]),
});

export const get = defineFunction({
  title: "Read a kept secret from 1Password",
  callerBound: true,
  ...backend,
  description:
    "The secrets worker's vault backend: reads a secret's value from the 1Password item at `reference`. Answers only the secrets worker.",
  id: "onepassword::secrets::get",
  readOnly: true,
  returnsCredential:
    "the secrets worker, which hands a value only to that secret's readers; never an agent, and this function answers no caller but secrets",
  input: Schema.Struct({ name, reference }),
  output: Schema.Union([
    Schema.Struct({
      value: Schema.String.annotate({ description: "The stored value." }),
    }),
    ErrorReply,
  ]),
});

export const remove = defineFunction({
  title: "Delete a kept secret from 1Password",
  callerBound: true,
  ...backend,
  description:
    "The secrets worker's vault backend: deletes the 1Password item at `reference`. Answers only the secrets worker.",
  id: "onepassword::secrets::delete",
  // An item of the person's own vault this worker created.
  calledBy:
    "The secrets worker, for a secret it was told to delete; it answers no other caller, and agents are denied it",
  onBehalf: "deletes_for_good",
  input: Schema.Struct({ name, reference }),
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
  callerBound: true,
  internal: true,
  observable: false,
  readOnly: true,
  id: "onepassword::items",
  description:
    "For iii call only. List this worker's items in its configured vault that no current secret references. Include referenced items on request. Never reads item fields.",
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
  "not_understood",
  "connect_server_address_invalid",
  "connect_server_unreachable",
]);

export const status = defineFunction({
  title: "Check whether 1Password can keep secrets",
  description:
    "Whether the worker can keep secrets in 1Password: a token is set, a vault is configured, and that vault is reachable with the token, as a service account or through a 1Password Connect server (then through says so). Never a value or an item's title.",
  id: "onepassword::status",
  input: Schema.Struct({
    fresh: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Look the vault up again now, past the answers kept for a few minutes: one 1Password request, at most once every 30 seconds as a service account, where a fresh call within that gets the last fresh answer, and every time through a Connect server. As a service account all status calls together look 20 times at once, then once every 5 minutes; after that the last answer is repeated with next_check_at. A rate limit takes precedence. Defaults to false.",
      })
    ),
  }),
  output: Schema.Struct({
    checked_at: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "With fresh and a token there, and beside next_check_at: when 1Password was asked, as an ISO 8601 instant. During a cooldown this can be the earlier rate refusal.",
      })
    ),
    next_check_at: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "There only when 1Password was not asked because no look was left: the answer is the last one, from checked_at, and a status looks again from this ISO 8601 instant on.",
      })
    ),
    reachable: Schema.Boolean.annotate({
      description:
        "The vault was found with the token: just now, or at checked_at when that is there.",
    }),
    reason: StatusReason.annotate({
      description:
        "ok, or why not: token_missing, token_file_exposed, vault_not_set, auth_failed, vault_not_found, vault_ambiguous, permission_denied, rate_limited, unreachable, not_understood (1Password answered in words this worker does not know, most likely a refusal), or, through a Connect server, connect_server_address_invalid (OP_CONNECT_HOST may not be used) or connect_server_unreachable.",
    }),
    through: Schema.optionalKey(
      Schema.Literal("connect_server").annotate({
        description:
          "connect_server when OP_CONNECT_HOST is set: every request goes through that 1Password Connect server and none as the service account. Absent otherwise.",
      })
    ),
    token: Schema.Boolean.annotate({
      description:
        "A usable token is there: OP_SERVICE_ACCOUNT_TOKEN, or the first line of an owner-only file OP_SERVICE_ACCOUNT_TOKEN_FILE names; through a Connect server, OP_CONNECT_TOKEN or OP_CONNECT_TOKEN_FILE, with an OP_CONNECT_HOST it may be sent to.",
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
  title: "Test that other workers are refused",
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
  title: "Test keeping a secret in 1Password",
  callerBound: true,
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

// iii's `browser` worker asks its `login_provider` for the logins that fit a page a person is
// looking at, as `<worker>::logins::find`, and for the parts of the one they picked, as
// `<worker>::logins::release`. A failure is a reply, as for the secrets backend.
const origin = Schema.String.annotate({
  description:
    "The origin of the page or frame the form is in, as the browser itself reports it, such as https://shop.example.com",
});
const loginId = Schema.String.annotate({
  description: "The login's id, as `find` gave it. Opaque to the browser.",
});

export const LoginPart = Schema.Literals(["username", "password", "code"]);

const logins = {
  internal: true,
  // An observer would receive the person's logins.
  observable: false,
  readOnly: true,
} as const;

export const findLogins = defineFunction({
  title: "Find logins for a website",
  callerBound: true,
  ...logins,
  description:
    "The browser worker's login provider: the logins in the person's logins vault whose item names the site at `origin`, for the person to pick one. Names and usernames, never a password or a code. Answers only the browser worker.",
  id: "onepassword::logins::find",
  input: Schema.Struct({ origin }),
  output: Schema.Union([
    Schema.Struct({
      logins: Schema.Array(
        Schema.Struct({
          id: loginId,
          parts: Schema.Array(LoginPart).annotate({
            description: "What the login holds, and so can be filled.",
          }),
          sign_in_with: Schema.optionalKey(
            Schema.Struct({
              account: Schema.optionalKey(Schema.String),
              provider: Schema.String,
            }).annotate({
              description:
                "For a login without a password: the account it is signed in with, as the person noted it in the item, such as Google and sam@example.com. To show, not to fill.",
            })
          ),
          title: Schema.String,
          username: Schema.optionalKey(Schema.String),
        })
      ),
    }),
    ErrorReply,
  ]),
});

export const releaseLogin = defineFunction({
  title: "Hand over a login for a website",
  callerBound: true,
  ...logins,
  description:
    "The browser worker's login provider: the asked parts of one login, to type into the form at `origin` now. The item is read again and must still name that site. A one-time code is the current one, never its seed. Answers only the browser worker.",
  id: "onepassword::logins::release",
  input: Schema.Struct({
    id: loginId,
    origin,
    parts: Schema.Array(LoginPart).annotate({
      description: "Only what the form on the page asks for.",
    }),
  }),
  output: Schema.Union([
    // First: every part of the other is optional, so it would take a refusal for an answer.
    ErrorReply,
    Schema.Struct({
      code: Schema.optionalKey(Schema.String),
      password: Schema.optionalKey(Schema.String),
      username: Schema.optionalKey(Schema.String),
    }),
  ]),
  returnsCredential:
    "the browser worker, which types it into the page's own form and returns it to nobody; never an agent, and this function answers no caller but browser",
});

export const loginNews = defineFunction({
  description:
    "Runs every minute from iii's cron while a keeper holds the website logins: tells the person what they should know of it, such as a login that went to another program than iii's browser. Calling it runs one round now.",
  id: "onepassword::logins::news",
  input: Schema.Struct({}),
  internal: true,
  onBehalf: "sends_to_person",
  output: Schema.Struct({
    away: Schema.Boolean.annotate({
      description: "Whether the keeper or a vault isn't reached.",
    }),
    said: Schema.Int.annotate({ description: "How many notices went out." }),
  }),
});

// Connect connects a key the person already keeps in the vault, or copies it for another worker,
// asked for by its name (connect::vault-keys::*). A failure is a reply, as for the secrets backend.
const keyId = Schema.String.annotate({
  description: "The item's id, as `list` gave it. Opaque to connect.",
});
const keyFacts = {
  title: Schema.String,
  websites: Schema.Array(Schema.String).annotate({
    description:
      "The websites the item names, as it holds them: addresses, or bare hosts.",
  }),
};

export const listKeys = defineFunction({
  callerBound: true,
  description:
    "The keys a person put in the vault themselves (API Credential and Password items this worker did not make), by title and website. Never a value, a website login or a secret iii keeps. Answers only the connect worker.",
  id: "onepassword::keys::list",
  input: Schema.Struct({
    without_keys: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description:
          "Only what the person turned on: keys is empty, and 1Password is not asked.",
      })
    ),
  }),
  internal: true,
  // An observer would receive the titles of the person's items.
  observable: false,
  output: Schema.Union([
    Schema.Struct({
      copies: Schema.optionalKey(
        Schema.Literal(true).annotate({
          description:
            "The person also lets a key be copied for another worker. Left out while they don't, and by a worker from before that setting: both are a no.",
        })
      ),
      keys: Schema.Array(Schema.Struct({ id: keyId, ...keyFacts })),
    }),
    ErrorReply,
  ]),
  readOnly: true,
});

export const releaseKey = defineFunction({
  callerBound: true,
  description:
    "The value of one key a person put in the vault, with the title and websites the item has now, for connect to check before it keeps the key for a service or copies it for another worker. Answers only the connect worker.",
  id: "onepassword::keys::release",
  input: Schema.Struct({
    for: Schema.optionalKey(
      Schema.Literal("copy").annotate({
        description:
          "To be copied for another worker: refused with COPIES_NOT_OFFERED while the person has not turned that on.",
      })
    ),
    id: keyId,
  }),
  internal: true,
  // An observer would receive the value.
  observable: false,
  output: Schema.Union([
    Schema.Struct({
      ...keyFacts,
      value: Schema.String.annotate({ description: "The key itself." }),
    }),
    ErrorReply,
  ]),
  readOnly: true,
  returnsCredential:
    "the connect worker, which keeps it as its own secret and sends it only to the service the item names, or stores a copy that one worker of its own list alone can read; never an agent, and this function answers no caller but connect",
});
