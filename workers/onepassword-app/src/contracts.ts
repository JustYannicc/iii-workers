// What iii's `browser` worker asks its `login_provider`: the logins that fit the page a person is
// looking at, and the parts of the one they picked. A failure is a reply, with words for the person.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

const Failed = Schema.Struct({
  error: Schema.Struct({
    code: Schema.String.annotate({
      description:
        "LOGINS_FORBIDDEN, NOT_UNLOCKED, or another code of the README's list.",
    }),
    message: Schema.String.annotate({
      description: "What went wrong, for the person. Never a value.",
    }),
  }),
});

// The engine writes the calling connection's id into every object payload, over whatever the
// caller sent; the worker compares it with the one engine::workers::info names.
const stamped = {
  _caller_worker_id: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Stamped by the engine: the calling connection's id. Whatever a caller sends here is overwritten.",
    })
  ),
};

const origin = Schema.String.annotate({
  description:
    "The origin of the page the form is in, as the browser itself reports it, such as https://shop.example.com",
});
const loginId = Schema.String.annotate({
  description: "The login's id, as `find` gave it. Opaque to the browser.",
});
const LoginPart = Schema.Literals(["username", "password", "code"]);

export const AskedParts = Schema.Array(LoginPart).annotate({
  description: "Only what the form on the page asks for.",
});

/** The logins of one page. */
export const Listed = Schema.Struct({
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
            "For a login without a password: the account it is signed in with, where the item says so.",
        })
      ),
      title: Schema.String,
      username: Schema.optionalKey(Schema.String),
    })
  ),
});

/** What was asked for of one login. */
export const Released = Schema.Struct({
  code: Schema.optionalKey(Schema.String),
  password: Schema.optionalKey(Schema.String),
  username: Schema.optionalKey(Schema.String),
});

const logins = {
  internal: true,
  // An observer would receive the person's logins.
  observable: false,
  readOnly: true,
} as const;

export const findLogins = defineFunction({
  callerBound: true,
  ...logins,
  description:
    "The browser worker's login provider: the person's logins whose item names the site at `origin`, once they unlocked 1Password for it. Without `unlock` it only says that they have to. Names and usernames, never a password or a code. Answers only the browser worker.",
  id: "onepassword-app::logins::find",
  input: Schema.Struct({
    origin,
    unlock: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "The person asked to see their logins: 1Password asks them to unlock it on this computer, and the call waits up to 70 seconds.",
      })
    ),
    ...stamped,
  }),
  output: Schema.Union([
    Failed,
    Schema.Struct({
      locked: Schema.Struct({
        message: Schema.String.annotate({
          description: "What will be asked of the person.",
        }),
        title: Schema.String.annotate({
          description: "The button that asks for it.",
        }),
      }),
    }),
    Listed,
  ]),
});

export const releaseLogin = defineFunction({
  callerBound: true,
  ...logins,
  description:
    "The browser worker's login provider: the asked parts of one login `find` just offered for `origin`, to type into its form now. The item is read again and must still name that site. A one-time code is the current one, never its seed. Answers only the browser worker.",
  id: "onepassword-app::logins::release",
  input: Schema.Struct({
    id: loginId,
    origin,
    parts: AskedParts,
    ...stamped,
  }),
  output: Schema.Union([
    // First: every part of the other is optional, so it would take a refusal for an answer.
    Failed,
    Released,
  ]),
  returnsCredential:
    "the browser worker, which types it into the page's own form and returns it to nobody; never an agent, and this function answers no caller but browser",
});
