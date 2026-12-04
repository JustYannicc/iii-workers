/* oxlint-disable max-classes-per-file, no-redeclare -- the failures are one-line tagged classes callers import from one place; a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. The engine shows the JSON
// Schemas derived from these, and a service worker imports this file to call `connect::request`.
import { Schema } from "effect";
import { defineFunction } from "iii-effect";

const slug = (description: string) =>
  Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/u)).annotate({
    description,
  });

export const ServiceId = slug(
  "The service's id, such as todoist: lowercase letters, digits and dashes."
);
export const AccountLabel = slug(
  "The account's name, such as personal or work: lowercase letters, digits and dashes."
);

/** Where the OAuth client comes from: registered by the worker itself, or one an operator registered. */
export const OAuthClient = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("dynamic").annotate({
      description:
        "The worker registers itself with the service (RFC 7591). Nobody creates an OAuth app.",
    }),
  }),
  Schema.Struct({
    client_id: Schema.String,
    client_secret: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "The name the client secret is stored under in the token store, never the secret itself.",
      })
    ),
    type: Schema.Literal("configured").annotate({
      description: "An OAuth app registered once by whoever runs the engine.",
    }),
  }),
]);

/** How a service signs people in and where its API lives. A service worker registers one. */
export const Service = Schema.Struct({
  api: Schema.Struct({
    base_url: Schema.String.annotate({
      description:
        "The only origin connect::request sends this service's tokens to: https://api.todoist.com for Todoist.",
    }),
    withhold: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description:
          "Field names removed from every answer wherever they appear, for an API that hands out a credential of its own, such as a permanent token in a profile.",
      })
    ),
  }),
  auth: Schema.Struct({
    authorization_endpoint: Schema.optionalKey(Schema.String),
    authorization_params: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.String).annotate({
        description:
          "Extra parameters for the service's consent page, for a service that needs them: Google only returns a refresh token with access_type=offline and prompt=consent.",
      })
    ),
    client: OAuthClient,
    issuer: Schema.String.annotate({
      description:
        "The authorization server. Its endpoints are discovered (RFC 8414) unless authorization_endpoint and token_endpoint are given here.",
    }),
    registration_endpoint: Schema.optionalKey(Schema.String),
    rotating_refresh_tokens: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "The service replaces the refresh token at every renewal. A renewal that returns none then means the old one is spent, and it is not used again.",
      })
    ),
    scope_separator: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "What joins the scopes; a space unless the service differs.",
      })
    ),
    scopes: Schema.Array(Schema.String),
    token_endpoint: Schema.optionalKey(Schema.String),
    type: Schema.Literal("oauth2"),
  }),
  id: ServiceId,
  identity: Schema.Struct({
    id: Schema.String.annotate({
      description: "The response field that identifies the signed-in person.",
    }),
    name: Schema.String.annotate({
      description:
        "The response field a person recognises the account by, such as email.",
    }),
    path: Schema.String.annotate({
      description:
        "A GET path under base_url that returns who is signed in. It doubles as the health check.",
    }),
  }),
  name: Schema.String.annotate({ description: "What people call it." }),
});
export type Service = typeof Service.Type;

export const AccountStatus = Schema.Literals(["connected", "needs_sign_in"]);

/** One sign-in to a service, as anyone may see it. It never holds a token. */
export const Account = Schema.Struct({
  account: AccountLabel,
  checked_at: Schema.optionalKey(Schema.String),
  connected_at: Schema.String,
  default: Schema.Boolean.annotate({
    description: "Whether calls that name no account use this one.",
  }),
  expires_at: Schema.optionalKey(
    Schema.String.annotate({
      description: "When the current access token runs out.",
    })
  ),
  identity: Schema.Struct({ id: Schema.String, name: Schema.String }),
  last_error: Schema.optionalKey(
    Schema.String.annotate({
      description: "Why the last renewal or check did not go through.",
    })
  ),
  reason: Schema.optionalKey(
    Schema.String.annotate({
      description: "Why the account needs a person, when it does.",
    })
  ),
  renewed_at: Schema.optionalKey(Schema.String),
  scopes: Schema.Array(Schema.String),
  service: ServiceId,
  sign_in_url: Schema.String.annotate({
    description: "The link a person opens to sign this account in again.",
  }),
  status: AccountStatus,
});
export type Account = typeof Account.Type;

/** `connect::accounts::on-changed`: an account was connected, needs a person, or was removed. */
export const AccountEvent = Schema.Struct({
  account: AccountLabel,
  at: Schema.String,
  message: Schema.String.annotate({
    description: "One sentence a person can act on.",
  }),
  reason: Schema.optionalKey(Schema.String),
  service: ServiceId,
  sign_in_url: Schema.optionalKey(Schema.String),
  status: Schema.Literals([...AccountStatus.literals, "removed"]),
});
export type AccountEvent = typeof AccountEvent.Type;

export class UnknownService extends Schema.TaggedError<UnknownService>()(
  "UnknownService",
  { known: Schema.Array(Schema.String), service: Schema.String }
) {
  override get message() {
    return `No service called ${this.service} is registered. Registered: ${this.known.join(", ") || "none"}.`;
  }
}

export class AccountNotFound extends Schema.TaggedError<AccountNotFound>()(
  "AccountNotFound",
  {
    account: Schema.optionalKey(Schema.String),
    available: Schema.Array(Schema.String),
    service: Schema.String,
    sign_in_url: Schema.String,
  }
) {
  override get message() {
    const have = this.available.join(", ");
    if (this.account !== undefined) {
      return `No ${this.service} account is called ${this.account}.${have === "" ? "" : ` Connected: ${have}.`} To connect it, open ${this.sign_in_url}`;
    }
    return have === ""
      ? `No ${this.service} account is connected. To connect one, open ${this.sign_in_url}`
      : `No ${this.service} account is the default, so name one: ${have}.`;
  }
}

export class SignInRequired extends Schema.TaggedError<SignInRequired>()(
  "SignInRequired",
  {
    account: Schema.String,
    reason: Schema.String,
    service: Schema.String,
    sign_in_url: Schema.String,
  }
) {
  override get message() {
    return `The ${this.service} account ${this.account} needs a person to sign in again: ${this.reason} Open ${this.sign_in_url}`;
  }
}

export class ServiceUnavailable extends Schema.TaggedError<ServiceUnavailable>()(
  "ServiceUnavailable",
  { reason: Schema.String, service: Schema.String }
) {
  override get message() {
    return `${this.service} could not be reached, and the saved sign-in was kept: ${this.reason}`;
  }
}

export class RequestRefused extends Schema.TaggedError<RequestRefused>()(
  "RequestRefused",
  { reason: Schema.String }
) {
  override get message() {
    return `The request was not sent: ${this.reason}`;
  }
}

/** A sign-in that did not finish. `kind` is for logs; `reason` is written for the person. */
export class SignInFailed extends Schema.TaggedError<SignInFailed>()(
  "SignInFailed",
  {
    kind: Schema.Literals([
      "expired",
      "declined",
      "wrong_person",
      "already_connected",
      "busy",
      "service",
      "store",
    ]),
    reason: Schema.String,
  }
) {
  override get message() {
    return this.reason;
  }
}

export class NameTaken extends Schema.TaggedError<NameTaken>()("NameTaken", {
  account: Schema.String,
  service: Schema.String,
}) {
  override get message() {
    return `A ${this.service} account is already called ${this.account}.`;
  }
}

export class ServiceRejected extends Schema.TaggedError<ServiceRejected>()(
  "ServiceRejected",
  { reason: Schema.String }
) {
  override get message() {
    return `The service was not registered: ${this.reason}`;
  }
}

const AccountRef = Schema.Struct({
  account: Schema.optionalKey(AccountLabel),
  service: ServiceId,
});

export const registerService = defineFunction({
  description:
    "Registers or updates a service: how people sign in to it and where its API lives. Service workers call it when they start. Not for agents.",
  error: ServiceRejected,
  id: "connect::services::register",
  input: Service,
  output: Schema.Struct({ service: ServiceId, sign_in_url: Schema.String }),
});

export const listServices = defineFunction({
  description:
    "Lists the services an account can be connected for, each with the link a person opens to connect one.",
  id: "connect::services::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    services: Schema.Array(
      Schema.Struct({
        accounts: Schema.Array(AccountLabel),
        id: ServiceId,
        name: Schema.String,
        sign_in_url: Schema.String,
      })
    ),
  }),
});

export const listAccounts = defineFunction({
  description:
    "Lists connected accounts with their state, never their tokens. needs_person: true returns only those waiting for someone to sign in again.",
  id: "connect::accounts::list",
  input: Schema.Struct({
    needs_person: Schema.optionalKey(Schema.Boolean),
    service: Schema.optionalKey(ServiceId),
  }),
  output: Schema.Struct({ accounts: Schema.Array(Account) }),
});

export const signIn = defineFunction({
  description:
    "Returns the link a person opens to connect an account or sign one in again. Give the link to the person; nothing is connected until they finish in their browser. Name the account to add another one; without account the link signs the service's default account in again, or connects the first one as main.",
  error: UnknownService,
  id: "connect::accounts::sign-in",
  input: AccountRef,
  output: Schema.Struct({
    account: AccountLabel,
    service: ServiceId,
    url: Schema.String,
  }),
});

export const checkAccount = defineFunction({
  description:
    "Checks one account against its service now, renewing its token when needed, and returns its state. An account whose sign-in was revoked comes back with status needs_sign_in.",
  error: Schema.Union([UnknownService, AccountNotFound]),
  id: "connect::accounts::check",
  input: AccountRef,
  output: Account,
});

export const checkAccounts = defineFunction({
  description:
    "Checks every account that has not been checked for a while. Runs on a schedule; call it to check now with force: true.",
  id: "connect::accounts::check-all",
  input: Schema.Struct({ force: Schema.optionalKey(Schema.Boolean) }),
  output: Schema.Struct({
    checked: Schema.Array(Schema.String),
    needs_sign_in: Schema.Array(Schema.String),
    unreachable: Schema.Array(Schema.String),
  }),
});

export const setDefaultAccount = defineFunction({
  description:
    "Makes one account the service's default: the one calls use when they name no account.",
  error: Schema.Union([UnknownService, AccountNotFound]),
  id: "connect::accounts::set-default",
  input: Schema.Struct({ account: AccountLabel, service: ServiceId }),
  output: Schema.Struct({ account: AccountLabel, service: ServiceId }),
});

export const removeAccount = defineFunction({
  description:
    "Forgets one account and deletes its saved sign-in. The service itself still lists the app as authorised until the person removes it there.",
  error: Schema.Union([UnknownService, AccountNotFound]),
  id: "connect::accounts::remove",
  input: Schema.Struct({ account: AccountLabel, service: ServiceId }),
  output: Schema.Struct({ account: AccountLabel, service: ServiceId }),
});

export const renameAccount = defineFunction({
  description:
    "Gives one account another name. Calls that used the old name have to use the new one; the sign-in itself is untouched.",
  error: Schema.Union([
    UnknownService,
    AccountNotFound,
    NameTaken,
    ServiceUnavailable,
  ]),
  id: "connect::accounts::rename",
  input: Schema.Struct({
    account: AccountLabel,
    service: ServiceId,
    to: AccountLabel.annotate({ description: "The new name." }),
  }),
  output: Schema.Struct({ account: AccountLabel, service: ServiceId }),
});

export const accountChanged = defineFunction({
  description:
    "Called by connect when an account is connected, needs a person, or is removed. Observe it and filter on input.status to react, for example needs_sign_in. Only connect calls it.",
  id: "connect::accounts::on-changed",
  input: AccountEvent,
  output: AccountEvent,
  private: true,
});

export const RequestFailure = Schema.Union([
  UnknownService,
  AccountNotFound,
  SignInRequired,
  ServiceUnavailable,
  RequestRefused,
]);

export const request = defineFunction({
  description:
    "Sends one HTTP request to a service's API as one of its accounts and returns the response. The token is added here and never leaves this worker; an expired one is renewed first. Service workers build their functions on it.",
  error: RequestFailure,
  id: "connect::request",
  input: Schema.Struct({
    account: Schema.optionalKey(AccountLabel),
    body: Schema.optionalKey(
      Schema.Unknown.annotate({ description: "Sent as JSON." })
    ),
    method: Schema.Literals(["GET", "POST", "PUT", "PATCH", "DELETE"]),
    path: Schema.String.annotate({
      description:
        "A path under the service's base_url, such as /api/v1/tasks.",
    }),
    query: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    service: ServiceId,
  }),
  output: Schema.Struct({
    account: AccountLabel.annotate({
      description: "The account the request was made as.",
    }),
    body: Schema.Unknown.annotate({
      description: "Parsed JSON, or text, or null when the response was empty.",
    }),
    status: Schema.Int,
  }),
});

/** One request as iii's http worker hands it to a route's function. */
const HttpRequest = Schema.Struct({
  headers: Schema.Record(Schema.String, Schema.String),
  query_params: Schema.Record(Schema.String, Schema.String),
});
const HttpResponse = Schema.Struct({
  body: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
  status_code: Schema.Int,
});

const page = (id: string, description: string) =>
  defineFunction({
    description: `${description} Served by iii's http worker; not for agents.`,
    id,
    input: HttpRequest,
    output: HttpResponse,
  });

export const homePage = page(
  "connect::pages::home",
  "The page that lists services and accounts with a button to connect each (GET /connect)."
);
export const startPage = page(
  "connect::pages::start",
  "Starts a sign-in and sends the browser to the service (GET /connect/start)."
);
export const callbackPage = page(
  "connect::pages::callback",
  "Where the service sends the browser back; finishes the sign-in (GET /connect/callback)."
);

export const storeChanged = defineFunction({
  description:
    "Tells connect that a sign-in changed in the token store, so it reads it again. Run by an observer of secrets::on-changed; not for agents.",
  id: "connect::tokens::on-store-changed",
  // The change as an observer's target receives it; only the name is read.
  input: Schema.Struct({ input: Schema.Struct({ name: Schema.String }) }),
  output: Schema.Struct({}),
});
