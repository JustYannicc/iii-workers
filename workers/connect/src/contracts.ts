/* oxlint-disable max-classes-per-file, no-redeclare -- the failures are one-line tagged classes callers import from one place; a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. The engine shows the JSON
// Schemas derived from these, and a service worker imports this file to call `connect::request`.
import { constUndefined } from "effect/Function";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { ConnectionDeclaration } from "iii-effect/connections-contract";
import { defineFunction } from "iii-effect/contract";

import { KeptSchema } from "./answer-kept.ts";
import { SaidReason, SaidSpec } from "./said-spec.ts";
import {
  AccountLabel,
  AccountNotFound,
  AnswerTooLarge,
  RedirectHost,
  ServiceRefused,
  ServiceUnavailable,
  SignInRequired,
  slug,
} from "./service-contract.ts";
import { ServiceTools } from "./service-tools.ts";
import {
  Answers,
  AskedField,
  DrawnQr,
  ExpiresAt,
  Instead,
  MOST_ASKED,
  MOST_CODE,
  MOST_TEXT,
  MOST_WHY,
  SignInId,
  TabId,
  Text,
} from "./step-shapes.ts";
import { QuestionOpen, ToolNotListed, ToolRefused } from "./tool-failures.ts";
import { ToolInUse } from "./tool-shapes.ts";

export {
  AccountLabel,
  AccountNotFound,
  AnswerTooLarge,
  InputNotGiven,
  ServiceUnavailable,
  SignInRequired,
} from "./service-contract.ts";

export const ServiceId = slug(
  "The service's id, such as todoist: lowercase letters, digits and dashes."
);

/** Where the OAuth client comes from. Neither kind puts a client id in a service's description. */
export const OAuthClient = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("dynamic").annotate({
      description:
        "The worker registers itself with the service (RFC 7591). Nobody creates an OAuth app. A client the operator set with connect::clients::set is used instead when there is one.",
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("operator").annotate({
      description:
        "An OAuth app registered at the service once by whoever runs the engine, and given to connect with connect::clients::set. Everyone on that engine then signs in with one click.",
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("github_cli").annotate({
      description:
        "GitHub's own command line tool, gh, which connect runs to sign the person in with these scopes: they enter a code at GitHub, and nobody registers an app. For a declared service at GitHub alone. The token acts as the person everywhere, so only the declared copy hands it on.",
    }),
  }),
]);

/** The longest sentence a description gives a person about connecting. */
export const MOST_CONNECTING_TEXT = 300;

const ConnectingText = (description: string) =>
  Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MOST_CONNECTING_TEXT)
  ).annotate({ description });

/** Where a person gets something a sign-in asks for: an https page, what to do there, or both. */
export const GetIt = Schema.Struct({
  how: Schema.optionalKey(
    ConnectingText(
      "What to do, in plain words: Settings, then API keys, then Create key."
    )
  ),
  url: Schema.optionalKey(
    ConnectingText(
      "The https page where it is made or found, such as the service's API keys page."
    )
  ),
});

/** The service's own page for making an app, opened with its form already filled in. */
export const NewAppLink = Schema.Struct({
  query: Schema.Record(Schema.String, Schema.Json).annotate({
    description:
      'What the page takes in its address, by name. A string goes as it is, anything else as JSON. In a string, "{redirect_uri}" stands for the address connect signs in through and "{scopes}" for everything a sign-in asks for; in JSON, a value that is exactly "{scopes}" becomes the list of them.',
  }),
  url: ConnectingText(
    "The https page that opens the form, without a query, such as https://api.slack.com/apps."
  ),
});

/** Where in an app's own settings the redirect address goes. */
const RedirectIn = Schema.optionalKey(
  ConnectingText(
    "The way through the app's own settings to where the redirect address goes, without a full stop, such as: Authorization, then Configure next to OAuth 2.0 (3LO), then Callback URL. The page says it beside the address for an app that is there already, since a service that lacks the address may say so on its own page alone and send nobody back."
  )
);

/** An app connect signs in with by its id alone. */
const NoSecret = Schema.optionalKey(
  Schema.Literal(true).annotate({
    description:
      "An app is made here without a client secret (a public client, which PKCE protects): the page asks for the client ID alone. Left out where an app has a secret.",
  })
);

/** Where an OAuth app is registered, and the page that makes a new one from what connect knows. */
const AppFrom = Schema.Struct({
  ...GetIt.fields,
  no_secret: NoSecret,
  redirect_in: RedirectIn,
  new_app: Schema.optionalKey(
    NewAppLink.annotate({
      description:
        "For a service whose page for a new app can be opened filled in (Slack's app manifest, GitHub's new OAuth app): connect puts in the redirect address and the scopes, so the person types neither.",
    })
  ),
});

/** The same for the page: the address finished. */
const AppFromShown = Schema.Struct({
  ...GetIt.fields,
  no_secret: NoSecret,
  redirect_in: RedirectIn,
  new_url: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The service's page for a new app, its form filled in with the redirect address and the scopes. Open it when a new app is made; url is where the existing ones are.",
    })
  ),
});

/** The longest name of what works without an account: a few words. */
const MOST_WITHOUT_NAME = 60;

/** What of a service works without an account, and how connect finds out whether it does now. */
const Without = Schema.Struct({
  has: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MOST_WITHOUT_NAME)
  ).annotate({
    description:
      "What works without an account, a few words without a full stop: This server's own connection. The page names the entry with it.",
  }),
  read: Schema.String.check(
    Schema.isMaxLength(128),
    Schema.isPattern(/^[\w-]+(?:::[\w-]+)+$/u)
  ).annotate({
    description:
      "A read-only function of the worker that registers the service. It takes no input and succeeds only while that works.",
  }),
});

/**
 * What the Connections page tells a person about connecting this service: where each thing it asks
 * for comes from, that it cannot be connected yet and why, or the service whose row it belongs on.
 */
export const Connecting = Schema.Struct({
  adds: Schema.optionalKey(
    ConnectingText(
      'Beside part_of: what this sign-in is for beside that one, in a few words that follow "For", without a full stop, such as: the credit balance and returns. The page says it on the account it belongs to. Beside without: what an account adds to what works without one.'
    )
  ),
  plans_url: Schema.optionalKey(
    Schema.String.check(
      Schema.isMaxLength(MOST_CONNECTING_TEXT),
      Schema.isPattern(/^https:\/\/[a-z0-9.-]+(?:\/[a-zA-Z0-9._~/-]*)?$/u)
    ).annotate({
      description:
        "Public HTTPS page for comparing plans, with no account details or query.",
    })
  ),
  app_from: Schema.optionalKey(
    AppFrom.annotate({
      description:
        "For a sign-in through an OAuth app whoever runs the engine registers: where it is registered.",
    })
  ),
  app_per_account: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "For a sign-in through an OAuth app whoever runs the engine registers: an app at this service works for one account only (a Slack app belongs to the workspace it was made in, unless it is distributed), so another account signs in with an app no account uses yet, or a new one. Left out where one app serves every account.",
    })
  ),
  fields_from: Schema.optionalKey(
    Schema.Record(slug("A field's name."), GetIt).annotate({
      description:
        "For each plain field asked beside a key: where it is found.",
    })
  ),
  key_from: Schema.optionalKey(
    GetIt.annotate({
      description:
        "For a key: where it is made. When each account gives its host (site.kind host), url may start with https://{site}/, a page on that account's own address.",
    })
  ),
  not_yet: Schema.optionalKey(
    ConnectingText(
      "Why it cannot be connected yet, and what it waits for, in plain words. While set, the page offers no form and direct starts refuse with the same reason."
    )
  ),
  part_of: Schema.optionalKey(
    ServiceId.annotate({
      description:
        "The service whose row this one is drawn on, when both are one thing to a person (a store's website beside its app). Only a service of the same worker.",
    })
  ),
  site_from: Schema.optionalKey(
    GetIt.annotate({
      description:
        "For an address each account gives: where the person finds theirs.",
    })
  ),
  without: Schema.optionalKey(
    Without.annotate({
      description:
        "For a service that works in part without an account: what does, and the read that says whether it does now. The page shows it as an entry of its own and offers an account for what adds says. Not beside part_of, nor for a service of a suite, whose row and sign-in others share, nor for a declared service.",
    })
  ),
});

/** As the list answers it: what works without an account is told apart, to connect's page alone. */
const { without: _without, ...connectingShown } = Connecting.fields;

/** A reference to a secret in the engine's secret store, never the value. */
export const SecretReference = Schema.String.check(
  Schema.isPattern(/^secret:\/\/[A-Za-z_][A-Za-z0-9_.-]{0,127}$/u)
).annotate({
  description:
    "A secret by reference, secret://NAME, as iii's secrets worker names it. Never the value.",
});

/** A client's ref: connect's own id for one OAuth client of a suite, never the service's client id. */
const ClientRef = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]{1,64}$/u)
).annotate({
  description:
    "Connect's own id for one OAuth client of a suite, as connect::clients::list answers it. Never the service's client id.",
});

/** Sign-in through the service's own consent page. */
const OAuth2 = Schema.Struct({
  authorization_endpoint: Schema.optionalKey(Schema.String),
  authorization_params: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.String).annotate({
      description:
        "Extra parameters for the service's consent page, for a service that needs them: Google only returns a refresh token with access_type=offline and prompt=consent.",
    })
  ),
  checks_pkce: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "false when the service's documentation does not say it checks the PKCE verifier connect sends with every sign-in. Its sign-in then opens in a new tab, never in iii's browser, which would otherwise hold a code that works without the verifier.",
    })
  ),
  client: OAuthClient,
  more_scopes: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description:
        "Asked for beside scopes, for a right the service may withhold from some accounts, plans or apps: the service turns on without it, and only the functions that need it are refused. An app the operator made is asked for all of them, so it must have them where the service refuses a sign-in that asks for more than its app has.",
    })
  ),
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
  scope_param: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The consent page's parameter for the scopes, when it is not scope: Slack takes a person's own scopes as user_scope.",
    })
  ),
  scope_separator: Schema.optionalKey(
    Schema.String.annotate({
      description: "What joins the scopes; a space unless the service differs.",
    })
  ),
  scopes: Schema.Array(Schema.String).annotate({
    description:
      "What this service needs, as the service spells it in its answers. In a suite, a sign-in asks for the scopes of the services a person turns on, and their more_scopes.",
  }),
  renewal_refused: Schema.optionalKey(
    Schema.Struct({
      field: Schema.String,
      values: Schema.Array(Schema.String),
    }).annotate({
      description:
        "For a service that says a refresh token is over in a field of its own, not with OAuth's invalid_grant, such as Twitch's message: the field at the top of the token endpoint's 4xx answer and the exact values that mean it. Without it such an account would never be told to sign in again.",
    })
  ),
  token_endpoint: Schema.optionalKey(Schema.String),
  token_path: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Where the person's token is in the token endpoint's answer, when it is not at the top: Slack puts it under authed_user.",
    })
  ),
  type: Schema.Literal("oauth2"),
});

/** A key the person already has, kept in the secret store and named by reference. */
/** The longest a plain field beside a key may be. */
export const MOST_FIELD_LENGTH = 200;
/** The most plain fields a key service may ask for. */
export const MOST_KEY_FIELDS = 4;

/** A plain field asked beside a key, such as a 1Password vault's name: never a secret. */
export const KeyField = Schema.Struct({
  default: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(MOST_FIELD_LENGTH)).annotate({
      description: "What the form fills in, such as iii secrets.",
    })
  ),
  label: Schema.String.check(Schema.isMaxLength(MOST_FIELD_LENGTH)).annotate({
    description: "What the person is asked for, such as Vault.",
  }),
  name: slug("What the account keeps it under, such as vault."),
});
export type KeyField = typeof KeyField.Type;

/** A key that licenses the program iii's browser worker launches, which checks it at each launch. */
const LaunchCheck = Schema.Struct({
  browser: Schema.Struct({
    provider: Schema.String.check(Schema.isMinLength(1)).annotate({
      description:
        "The worker the browser's chromium_provider names, which hands the program and this key to the browser, such as cloakbrowser.",
    }),
    refused_exits: Schema.Array(Schema.Int).annotate({
      description:
        "The exit statuses the program ends a launch with when it does not take the key, such as 77. Any other failed launch says nothing of the key.",
    }),
  }),
});

const ApiKey = Schema.Struct({
  checked_by: Schema.optionalKey(
    Schema.Union([Schema.Literal("worker"), LaunchCheck]).annotate({
      description:
        "Who checks a key no HTTP request can test; connect links it untested. worker: the service's own worker, which reports it (connect::accounts::report). browser: the program iii's browser worker launches with it, so connect asks the browser how the last launch went (browser::chromium::status).",
    })
  ),
  ends: Schema.optionalKey(
    Schema.Struct({ field: Schema.String, path: Schema.String }).annotate({
      description:
        "Where the service says when this key ends, asked with the key itself: an API path to GET and the answer's top-level field holding a day or a time (ISO 8601), or null for a key without an end. The person is told in time.",
    })
  ),
  fields: Schema.optionalKey(
    Schema.Array(KeyField).annotate({
      description:
        "Plain fields asked beside the key and kept on the account, at most 4, each a short text that is never a secret.",
    })
  ),
  read_by: Schema.optionalKey(
    Schema.Literal("owner").annotate({
      description:
        "The service's own worker reads the key itself, through auth::get_token, for a key only its SDK can use (a 1Password service account's). Taken only for a service whoever runs the engine lists in CONNECT_OWNER_READS; the Accounts page says so on the account.",
    })
  ),
  renews: Schema.optionalKey(
    Schema.Struct({
      began: Schema.String,
      ends: Schema.String,
      name: Schema.String,
      path: Schema.String,
      says: Schema.String,
    }).annotate({
      description:
        "For a service that gives a new key for the old one and ends the old one then, as GitLab does for a personal access token. path is POSTed to with the key and {[ends]: the day asked for}; the answer's token is the new key, and ends its end. says is GET first and answers the key's name, when it began and when it ends (the fields name, began and ends). Connect renews only a key it saved itself, that no other worker may read in the store and that the service calls by this name, in its last month, and asks once for a key.",
    })
  ),
  in: Schema.Literals(["header", "query", "basic"]).annotate({
    description:
      "Where the key goes on each request: a header, a query parameter, or HTTP basic auth with the account's user (an email, given when the key is linked) and the key as the password, as Atlassian wants.",
  }),
  name: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The header or query parameter that carries it, such as Authorization or x-api-key. Not for basic.",
    })
  ),
  prefix: Schema.optionalKey(
    Schema.String.annotate({
      description: "Put before the key, such as 'Bearer ' with its space.",
    })
  ),
  user_is_secret: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "Only for basic: the user belongs to the secret, as a technical user's name may. Connect then blanks it wherever it stands in an answer, as it always blanks the key. Leave it out where the user is a person's email, which ordinary answers hold.",
    })
  ),
  type: Schema.Literal("api_key"),
});

/**
 * An OAuth client of the person's own that gets tokens by itself, with no one signing in
 * (RFC 6749 client credentials), as Tailscale's API clients do.
 */
const ClientCredentials = Schema.Struct({
  auth_method: Schema.optionalKey(
    Schema.Literals(["basic", "post"]).annotate({
      description:
        "How the client proves itself at the token endpoint: basic auth (the default) or in the form.",
    })
  ),
  scope_separator: Schema.optionalKey(Schema.String),
  read_by: Schema.optionalKey(
    Schema.Literal("owner").annotate({
      description:
        "The service's own worker gets the client's access tokens itself, through auth::get_token, as connect mints them: never the client's id or secret. Taken only for a service whoever runs the engine lists in CONNECT_OWNER_READS; the Accounts page says so on the account.",
    })
  ),
  scopes: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description:
        "What a token is asked for with, when the service wants scopes named.",
    })
  ),
  token_endpoint: Schema.String.annotate({
    description:
      "Where tokens are asked for. The person links the client's id as the account's user, and its secret by reference.",
  }),
  type: Schema.Literal("client_credentials"),
});

/**
 * A field removed from answers: by name, from every answer; or only from the answers of some
 * endpoints, for a field such as GitLab's `value` that is a secret in one answer and harmless in
 * the rest.
 */
export const Withheld = Schema.Union([
  Schema.String,
  Schema.Struct({
    fields: Schema.Array(Schema.String),
    path: Schema.String.check(
      // Segments of path characters, or * alone; never . or .., which name no endpoint.
      Schema.isPattern(
        /^(?:\/(?:\*|(?!\.\.?(?:\/|$))[A-Za-z0-9_.~:@%+,=-]+))+\/?$/u
      )
    ).annotate({
      description:
        "The endpoints, as a path under base_url: it names every path that starts with its segments, and * stands for any one segment. /api/v4/projects/*/variables names /api/v4/projects/7/variables and /api/v4/projects/7/variables/KEY.",
    }),
  }),
]);
export type Withheld = typeof Withheld.Type;

/**
 * An MCP server that iii's stock mcp-client worker connects to and signs in to with its own
 * session. Connect's page starts that sign-in; stock mcp-client finishes it on its own callback,
 * and connect holds no credential for it.
 */
const McpServer = Schema.Struct({
  sign_in_origins: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description:
        "Where the server's sign-in may send a person besides the server's own origin (api.base_url), such as https://auth.example.com when it signs in elsewhere. https origins only.",
    })
  ),
  // mcp-client's own rule for an entry's name (valid_name in its config.rs): 1 to 24 lowercase
  // letters, digits and dashes, not starting with a dash. An entry is one account of an MCP
  // service, named <service>-<account>.
  server: Schema.String.check(
    Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,23}$/u)
  ).annotate({
    description:
      "The entry's name in mcp-client, <service>-<account> such as linear-me: 1 to 24 lowercase letters, digits and dashes.",
  }),
  type: Schema.Literal("mcp"),
});

/**
 * An MCP server whose accounts are entries iii's mcp-client keeps for connect, one per account,
 * each signed in with OAuth in mcp-client's own session. Only whoever runs the engine declares one
 * (CONNECT_DESCRIPTIONS_FILE, owner mcp-client); connect keeps no credential for it, and the person
 * adds, signs in, signs out and removes its accounts on the Connections page.
 */
const McpClientServer = Schema.Struct({
  client_metadata_url: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The operator's exact public HTTPS client metadata document URL. Requires explicit scopes.",
    })
  ),
  scopes: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: "The exact OAuth scopes to request, in order.",
    })
  ),
  sign_in_origins: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description:
        "Additional HTTPS origins where the person can sign in (for example, https://dash.example.com).",
    })
  ),
  type: Schema.Literal("mcp_client"),
  url: Schema.String.annotate({
    description:
      "The MCP server's address, https, such as https://mcp.example.com/mcp: each account's mcp-client entry connects there.",
  }),
});

/**
 * A sign-in through AWS IAM Identity Center: connect registers a public client with the
 * account's Identity Center region, shows the person AWS's device link and code, and keeps the
 * token it gets. Requests to the portal (api.base_url) carry that token; requests to a signed
 * origin are signed (SigV4) with the credentials of the role a call names.
 */
const IdentityCenter = Schema.Struct({
  scopes: Schema.Array(Schema.String).annotate({
    description: "What the sign-in asks for: sso:account:access.",
  }),
  type: Schema.Literal("aws_identity_center"),
});

/** The most stores an Amazon device sign-in may list. */
export const MOST_AMAZON_SITES = 32;

/**
 * Amazon's own marketplaces, the only places a device registers and its refresh token goes:
 * every one Audible sells in (mkb79/Audible's locales) and Amazon's other storefronts.
 */
export const AMAZON_DOMAINS = [
  "amazon.ae",
  "amazon.ca",
  "amazon.co.jp",
  "amazon.co.uk",
  "amazon.com",
  "amazon.com.au",
  "amazon.com.br",
  "amazon.com.mx",
  "amazon.com.tr",
  "amazon.de",
  "amazon.es",
  "amazon.fr",
  "amazon.in",
  "amazon.it",
  "amazon.nl",
  "amazon.pl",
  "amazon.sa",
  "amazon.se",
  "amazon.sg",
] as const;
const amazonDomains: ReadonlySet<string> = new Set(AMAZON_DOMAINS);
/** Whether a domain is one of Amazon's marketplaces. */
export const isAmazonDomain = (domain: string): boolean =>
  amazonDomains.has(domain);

/**
 * A sign-in as a device of the person's Amazon account, as Audible's apps register: connect asks
 * Amazon for a code, the person enters it at Amazon, and connect registers a device for it. The
 * device's refresh token, ADP token and private key stay in the token store; requests carry an
 * access token of the hour in `header`, to one of `sites`.
 */
const AmazonDevice = Schema.Struct({
  app_name: Schema.String.annotate({
    description:
      "The app the device registers as and renews its token for, such as Audible.",
  }),
  app_version: Schema.String.annotate({
    description: "That app's version, such as 4.60.",
  }),
  device_model: Schema.String.annotate({
    description: "The device model the registration names, such as iPhone.",
  }),
  device_name: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The name Amazon gives the device, a template it fills with the person's first name. The app's name when left out.",
    })
  ),
  device_type: Schema.String.check(
    Schema.isPattern(/^[A-Z0-9]{8,32}$/u)
  ).annotate({
    description:
      "Amazon's id of the device family, such as A2CZJZGLK2JJVM for Audible for iPhone.",
  }),
  domain: Schema.optionalKey(
    Schema.String.check(
      Schema.isPattern(/^amazon(?:\.[a-z]{2,3}){1,2}$/u)
    ).annotate({
      description:
        "The Amazon the device registers with and renews at, api.<domain>: amazon.com unless given. One of Amazon's marketplaces, such as amazon.de; any other is refused.",
    })
  ),
  header: Schema.String.annotate({
    description:
      "The header each request carries the access token in, such as x-amz-access-token.",
  }),
  os_version: Schema.String.annotate({
    description: "The operating system version the registration names.",
  }),
  sites: Schema.Array(Schema.String).annotate({
    description:
      "The hosts requests may go to, such as api.audible.com and api.audible.de: a request's site must be one of them. api.base_url is one of them, where a request naming no site goes.",
  }),
  software_version: Schema.String.annotate({
    description: "The app's build number the registration names.",
  }),
  type: Schema.Literal("amazon_device"),
  user_agent: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The User-Agent of the code and registration requests, as the app sends them.",
    })
  ),
});

/** The longest key or text the page hands connect. */
export const MOST_KEY_LENGTH = 4096;

/** The most a file input may hold, whatever a service declares: 5 MiB. */
export const MOST_INPUT_BYTES = 5 * 1024 * 1024;
/** What a file input may hold when its service declares no less: 1 MiB. */
export const DEFAULT_INPUT_BYTES = 1024 * 1024;

/**
 * A secret of the person's that a request of this service may carry: the person gives it on the
 * Connections page, connect keeps it for itself alone, and a request names it as {"$input": name}
 * exactly where the input declares it goes, and nowhere else.
 */
export const ServiceInput = Schema.Struct({
  kind: Schema.Literals(["text", "file"]).annotate({
    description: "text: typed or pasted; file: a file, sent base64.",
  }),
  label: Schema.String.annotate({
    description:
      "What the person is asked for, such as Your S/MIME certificate (.p12).",
  }),
  purpose: Schema.optionalKey(
    ConnectingText(
      "What it is for and who needs it, for the person, such as Only for signing mail with your company's certificate."
    )
  ),
  called: Schema.optionalKey(
    Schema.Struct({
      last: ConnectingText(
        "What it is, as the words that follow the last, such as password: the page says so when the service refused the last one."
      ),
      needed: ConnectingText(
        "What it is, as the words that follow iii needs, such as a new password: the page says so when a worker asks for it ahead (connect::inputs::ask)."
      ),
    })
  ),
  needed: Schema.optionalKey(
    Schema.Literals(["on_demand", "always"]).annotate({
      description:
        "on_demand, unless given: only some functions need it, so the page asks for it once a request that carries it was refused. always: the service cannot work without it, so the page asks for it at once.",
    })
  ),
  max_bytes: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({ maximum: MOST_INPUT_BYTES, minimum: 1 })
    ).annotate({
      description:
        "For a file: the most it may hold, 1 MiB unless less is declared, never more than 5 MiB.",
    })
  ),
  name: slug(
    'What a request names it by in {"$input": name}, such as smime-pkcs12.'
  ),
  once: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Forgotten after the request that carried it, whatever the answer, such as a new user's password.",
    })
  ),
  for_whom: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Given for one person and sent for no other, such as another user's new password: connect::inputs::ask names whom, and so does the request, in its marker (inputFor) and where each of fills says (whom). It goes with once.",
    })
  ),
  fills: Schema.Array(
    Schema.Struct({
      path: Schema.String.annotate({
        description:
          "A request path template under api.base_url, as a request writes it, such as /users/{user}. Never {+name} or {name*}.",
      }),
      doing: Schema.optionalKey(
        ConnectingText(
          "What a request there does, as the words that follow tried to, such as create a user. The page says it when that request was refused for want of this input."
        )
      ),
      whom: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "For an input that is for one person, and needed then: where a request there names them, a parameter of the path such as user. Connect sends the value only when that is the id it was asked for and the marker names. For a path without parameters, where somebody is only being made, a JSON pointer into the body instead, such as /primaryEmail.",
        })
      ),
      pointers: Schema.Array(Schema.String).annotate({
        description:
          "The JSON pointers (RFC 6901) in that request's body where its marker stands and connect puts the value, such as /password. At least one.",
      }),
    })
  ).annotate({
    description:
      "Where it goes: each request path it may go to, with the exact places in the body it fills there. A marker anywhere else in a body is refused unsent. At least one.",
  }),
});
export type ServiceInput = typeof ServiceInput.Type;

/** A secret an answer hands back, kept by connect as an input instead of being returned. */
export const ServiceCapture = Schema.Struct({
  field: Schema.String.annotate({
    description: "The answer's field holding it, a dotted path such as token.",
  }),
  input: slug("The declared input it becomes."),
  path: Schema.String.annotate({
    description: "The request path template whose answer holds it.",
  }),
});
export type ServiceCapture = typeof ServiceCapture.Type;

/** The values a service's site can have: what the person reads, and what is kept and sent. */
const SiteOptions = Schema.Array(
  Schema.Struct({
    label: Schema.NonEmptyString.check(Schema.isMaxLength(80)),
    value: Schema.NonEmptyString.check(Schema.isMaxLength(253)),
  })
).check(Schema.isMaxLength(100));

/** An origin connect signs requests to (SigV4) as the role a call names, never with the token. */
export const SignedOrigin = Schema.Struct({
  base_url: Schema.String.annotate({
    description: "An HTTPS origin, scheme and host only.",
  }),
  name: slug("What a request names it by in sign.origin, such as mcp."),
  region: Schema.String.annotate({
    description: "The region its signatures are made for, such as us-east-1.",
  }),
  service: Schema.String.check(
    Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/u)
  ).annotate({
    description:
      "The service name its signatures are made for, such as aws-mcp.",
  }),
});
export type SignedOrigin = typeof SignedOrigin.Type;

/**
 * A service a person uses through the site's own pages, signed in by the web-sessions worker,
 * which keeps the session and acts on the pages. connect keeps the account: its name, labels,
 * default, suite and state, from web-sessions' account events.
 */
const WebSession = Schema.Struct({
  site: Schema.String.check(
    Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/u)
  ).annotate({
    description:
      "The site's id in web-sessions (web-sessions::sites::register), such as linkedin. One suite per site.",
  }),
  type: Schema.Literal("web_session"),
});

/** A stock worker that takes this service's credential by reference in its own settings. */
const Delivery = Schema.Struct({
  account: Schema.optionalKey(
    AccountLabel.annotate({
      description:
        "Whose credential it gets: this account of the suite, else the default. Not with {ACCOUNT} in secret.",
    })
  ),
  secret: Schema.String.check(
    Schema.isPattern(/^[A-Za-z_](?:[A-Za-z0-9_.-]|\{ACCOUNT\}){0,127}$/u)
  ).annotate({
    description:
      "The secret's name, such as SLACK_USER_TOKEN: the stock worker's setting holds secret://SLACK_USER_TOKEN, and connect keeps that secret holding the account's current token or key. {ACCOUNT} in it makes one secret per account of the suite, the account's name in capitals with - as _: SLACK_{ACCOUNT}_USER_TOKEN is SLACK_WORK_USER_TOKEN for the account work.",
  }),
  worker: Schema.String.annotate({
    description:
      "The stock worker that may read it, by the name it runs under, such as slack.",
  }),
});

/** The name a declared copy goes under, with one placeholder at most of the two. */
const CopyName = Schema.String.check(
  Schema.isPattern(
    /^[A-Za-z_](?:(?:[A-Za-z0-9_.-]|\{ACCOUNT\}){0,127}|(?:[A-Za-z0-9_.-]|\{PLACE\}){0,127})$/u
  )
).annotate({
  description:
    "The secret's name, such as SLACK_{PLACE}_USER_TOKEN: the worker's setting holds secret://SLACK_1_USER_TOKEN, and connect keeps that secret holding the account's current token or key. {PLACE} makes one secret per account of the suite, by a number connect gives it: 1 for the first account, then the lowest one free, kept until the account is removed. {ACCOUNT} makes one by the account's name, in capitals with - as _: a sign-in can choose that name, so the worker's setting may name another. Without either, one secret follows the default account.",
});

/**
 * Where whoever runs the engine has connect keep a copy of a declared service's credential: a
 * secret's name and who besides connect reads it. Only a declaration names one
 * (CONNECT_DESCRIPTIONS_FILE); a worker's registration that carries it is refused.
 */
export const StoreAs = Schema.Struct({
  secret: CopyName,
  readers: Schema.Array(Schema.String).annotate({
    description:
      "Who besides connect reads the copy: nobody ([]), or exactly the declaration's owner ([owner]).",
  }),
});
export type StoreAs = typeof StoreAs.Type;

/**
 * A declared copy no declaration allows by itself: connect keeps it for exactly one reader, and
 * only once the person allows it on the Allow page for that very account.
 */
export const DeliverOnAllow = Schema.Struct({
  secret: CopyName,
  reader: Schema.String.check(Schema.isMinLength(1)).annotate({
    description:
      "The one worker besides connect that may read the copy once the person allows it: the declaration's owner.",
  }),
});
export type DeliverOnAllow = typeof DeliverOnAllow.Type;

/** How a service signs people in and where its API lives. A service worker registers one. */
/** A JSON pointer into an answer, such as /connections; "" is the answer itself. */
const Pointer = (description: string) =>
  Schema.String.check(Schema.isPattern(/^(?:\/[^/]*)*$/u)).annotate({
    description,
  });

const limitAmount = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const limitInstant = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(8_640_000_000_000_000)
);
const LimitName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9_. -]{1,40}$/u)
);
const LimitUnit = Schema.Literals([
  "aliases",
  "bytes",
  "credits",
  "points",
  "requests",
  "units",
  "usd",
]);
const LimitWindow = Schema.Int.check(
  Schema.isBetween({ maximum: 31_622_400, minimum: 1 })
);

/** What a limit counts, where that is not the account's requests as a whole. */
const LimitCounts = Schema.Literals(["all_accounts", "one_kind"]).annotate({
  description:
    "all_accounts: everything asked through the same app or project, whichever account asks. one_kind: one kind of request, where the service has a limit for each and does not name which; the scarcest is kept until it renews, so a raised plan shows once the old window ended, and only where the service says when that is, since otherwise the latest is kept.",
});

/**
 * What one answer of a service said of one limit, for one account. An included allowance need not
 * be a cap: a team can buy more credits.
 */
export const LimitReading = Schema.Struct({
  counts: Schema.optionalKey(LimitCounts),
  every_seconds: Schema.optionalKey(
    LimitWindow.annotate({ description: "How long the limit's window is." })
  ),
  included: Schema.optionalKey(limitAmount),
  limit: Schema.optionalKey(limitAmount),
  name: LimitName.annotate({
    description: "Which of the service's limits, such as core or credits.",
  }),
  observed_at: limitInstant.annotate({
    description: "When the service answered, in Unix milliseconds.",
  }),
  period_end: Schema.optionalKey(limitInstant),
  remaining: Schema.optionalKey(limitAmount),
  resets_at: Schema.optionalKey(limitInstant),
  unit: LimitUnit,
  used: Schema.optionalKey(limitAmount).annotate({
    description:
      "What was used, where the service says that and not what is left.",
  }),
});

const HeaderName = (description: string) =>
  Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/u)).annotate({
    description,
  });
const LimitHeader = (description: string) =>
  Schema.optionalKey(HeaderName(description));

const limitNamed = {
  counts: Schema.optionalKey(LimitCounts),
  every_seconds: Schema.optionalKey(
    LimitWindow.annotate({
      description:
        "How long its window is, when the service publishes it: 3600 for an hour.",
    })
  ),
  name: LimitName.annotate({
    description:
      "Which limit it is, for connect to keep its latest reading: requests. The page does not show it.",
  }),
};

/** Where a service's answers say what is left of a limit. Only numbers and times are read. */
export const ServiceLimits = Schema.Union([
  Schema.Literal("none"),
  Schema.Struct({
    answers: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          ...limitNamed,
          included: Schema.optionalKey(
            Pointer("What the plan gives per period, which is no cap.")
          ),
          limit: Schema.optionalKey(Pointer("The most there can be.")),
          only_if: Schema.optionalKey(
            Schema.Struct({
              at: Pointer("A field of the same answer."),
              is: Schema.Boolean,
            }).annotate({
              description:
                "For figures that hold only on some plans, such as a free plan's cap: read only while that field is this.",
            })
          ),
          path: Schema.String.check(
            Schema.isPattern(/^\/(?!\/)[^?#\\]{0,255}$/u)
          ).annotate({
            description:
              "The path under api.base_url whose answer holds it, as requests name it: one a worker or connect's own check already asks for. Connect never asks for it to learn a limit.",
          }),
          period_end: Schema.optionalKey(
            Pointer(
              "When the period ends, for a balance the service does not say it renews then."
            )
          ),
          remaining: Schema.optionalKey(Pointer("What is left.")),
          resets_at: Schema.optionalKey(Pointer("When it renews.")),
          unit: LimitUnit,
          used: Schema.optionalKey(
            Pointer(
              "What was used, where the answer does not say what is left."
            )
          ),
        })
      )
        .check(Schema.isMinLength(1), Schema.isMaxLength(8))
        .annotate({
          description:
            "Figures in the body of an answer, by JSON pointer. A time is an ISO date with its zone, or Unix seconds or milliseconds.",
        })
    ),
    headers: Schema.optionalKey(
      Schema.Array(
        Schema.Union([
          Schema.Struct({
            counts: Schema.optionalKey(LimitCounts),
            field: HeaderName(
              "A header in the form of the IETF's RateLimit field: beta-ratelimit."
            ),
            policy: HeaderName(
              "The header beside it in the form of RateLimit-Policy, which names each limit and its window."
            ),
            unit: Schema.optionalKey(LimitUnit),
          }),
          Schema.Struct({
            ...limitNamed,
            limit: LimitHeader(
              "The header with the most there can be. Left out where it does not count what the others do: what was used and what is left then make the whole."
            ),
            name_from: LimitHeader(
              "The header that says which limit the others are of, for a service that reports whichever is in force. In place of name."
            ),
            remaining: LimitHeader("The header with what is left."),
            resets: LimitHeader(
              "The header with when it renews: seconds from now, Unix seconds or milliseconds, or a date."
            ),
            unit: Schema.optionalKey(LimitUnit),
            used: LimitHeader("The header with what was used."),
          }),
        ])
      )
        .check(Schema.isMaxLength(8))
        .annotate({
          description:
            "The service's own headers, in lower case, read in place of the common ones. [] reads none. Left out, connect reads the common ones: x-ratelimit-*, ratelimit-*, x-rate-limit-* and the ratelimit field.",
        })
    ),
    published: Schema.optionalKey(
      ConnectingText(
        "The limit the service publishes when no answer says what is left, as it follows the service's name: allows 1,000 requests every 15 minutes."
      )
    ),
  }),
]);

/**
 * A sign-in by a code the person confirms at the service, as Plex's link does: connect asks the
 * service for a code, shows it with the service's link, and asks for the token until the person
 * has confirmed it there or the code runs out. The token is kept by connect, like any sign-in's.
 */
export const PinSignIn = Schema.Struct({
  client_header: Schema.String.annotate({
    description:
      "The header that names this connect to the service on every request, such as X-Plex-Client-Identifier. Connect makes the value once and keeps it; it is no secret.",
  }),
  code: Pointer("Where the code is in the answer to start."),
  expires_in: Schema.optionalKey(
    Pointer("Where the code's lifetime in seconds is in that answer.")
  ),
  id: Pointer("Where the code's id is in that answer, for poll's {id}."),
  in: Schema.Literal("header"),
  origin: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Where start and poll go, when that is not api.base_url: an https origin, the same for every service of a suite that signs in there, such as plex.tv's own origin.",
    })
  ),
  link: Schema.String.annotate({
    description:
      "Where the person confirms the code: an https address in which connect fills {code}, {client}, {product} and {return} (connect's own page, to come back to), each URL-encoded.",
  }),
  name: Schema.String.annotate({
    description:
      "The header the token goes in on each request, such as X-Plex-Token.",
  }),
  poll: Schema.Struct({
    every_seconds: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 30, minimum: 1 })).annotate({
        description: "Seconds between asks; 2 when left out.",
      })
    ),
    path: Schema.String.annotate({
      description:
        "Where connect asks whether the code was confirmed, under api.base_url, with {id}: /api/v2/pins/{id}.",
    }),
    query: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.String).annotate({
        description: "Sent with each poll; a value may be {code}.",
      })
    ),
  }),
  product: Schema.String.annotate({
    description:
      "The name the service shows for this connect among the person's devices, such as iii.",
  }),
  product_header: Schema.String.annotate({
    description: "The header that carries product, such as X-Plex-Product.",
  }),
  start: Schema.Struct({
    path: Schema.String.annotate({
      description: "Where connect asks for a code, by POST under api.base_url.",
    }),
    query: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }),
  token: Pointer(
    "Where the token is in a poll's answer, once the person confirmed the code; empty or null until then."
  ),
  type: Schema.Literal("pin"),
});

/**
 * Origins an account reaches beyond the service's own, found in an answer of the service read by
 * connect itself: each item of it (a server, a workspace) has an id, a token of its own and the
 * addresses it answers at. `connect::request` with `target` sends to one of an item's addresses
 * with that item's token, inside these bounds, which only connect evaluates; the token is never
 * passed on.
 */
export const Discovered = Schema.Struct({
  from: Schema.Struct({
    path: Schema.String.annotate({
      description:
        "The path under api.base_url whose answer lists the items, read by connect with the account's token.",
    }),
    query: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }),
  items: Pointer("Where the list of items is in that answer."),
  id: Pointer(
    "Where an item's id is: what a request names as its target. Shown to callers."
  ),
  token: Pointer(
    "Where an item's own token is. Withheld from every answer of from.path, scrubbed from every other answer, never passed on."
  ),
  uris: Pointer("Where an item's list of addresses is."),
  uri: Pointer("Where an address is in each entry of that list."),
  bounds: Schema.Struct({
    host: Schema.String.annotate({
      description:
        "A regular expression the whole host must match, such as ^([0-9a-f-]+)\\.([0-9a-f]{32})\\.plex\\.direct$. Every address is https besides.",
    }),
    same_group: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
      description:
        "The capture group of host that names the item's own certificate, such as plex.direct's hash: the same in all of an item's addresses, and in no other item's.",
    }),
    address_group: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
      description:
        "The capture group of host that holds the IP address it resolves to, dashes in place of dots or colons. Loopback, link-local, unspecified, multicast and shared (RFC 6598, where tailnets live) addresses are never used; private ones only as private_if allows.",
    }),
    private_if: Pointer(
      "Where in an item the flag is that allows private addresses (RFC 1918, and RFC 4193 for IPv6) and addresses marked local: an item the account owns."
    ),
    local_if: Schema.optionalKey(
      Pointer(
        "Where in an address's entry the flag is that marks it local: treated as a private address."
      )
    ),
    last_if: Schema.optionalKey(
      Pointer(
        "Where in an address's entry the flag is that puts it last, such as a relay."
      )
    ),
  }),
  cache_seconds: Schema.Int.check(
    Schema.isBetween({ maximum: 3600, minimum: 1 })
  ).annotate({
    description:
      "How long a read of from.path is used before it is read again. It is read again sooner when a target is not in it, none of its addresses answers, or the target refuses its token.",
  }),
  answers: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        path: Schema.String.annotate({
          description:
            "A path under api.base_url a request without target names, as it names it, without its query: /api/v2/user.",
        }),
        keeps: KeptSchema,
      })
    ).annotate({
      description:
        "What the answer at each path a worker reads without target keeps. Nothing of an answer reaches the caller except the fields declared here for its path, of the declared types; an answer at another path, or not JSON, or not of the declared kind at its top, is withheld whole. No field named like a credential may be kept. Without it, as a declaration saved before it existed, nothing is kept: every answer without target is withheld whole, and a target is still reached.",
    })
  ),
});
export type Discovered = typeof Discovered.Type;

const CheckField = Schema.Struct({
  field: Schema.String,
  values: Schema.Array(Schema.String),
});

/** One way an answer says that it went through. */
const SaysOk = Schema.Struct({
  field: Schema.String.annotate({
    description:
      "The field, as a dotted path. A * stands for any one key at its place, for an answer keyed by day or by id: *.Status.",
  }),
  values: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description:
        "The values that mean it went through, a number as its digits. Left out, that the field is there does: only for one that no failure of the API has.",
    })
  ),
});

const KeyRefusal = Schema.Union([
  Schema.Int,
  Schema.Struct({
    ...CheckField.fields,
    when: Schema.optionalKey(CheckField),
  }),
]);

/** A day, as a description writes one. */
const LastsUntil = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)
);

/** How long a sign-in or key of a service lasts when nothing can renew it but its person. */
const Lasts = Schema.Struct({
  at_most: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "The person may have chosen a shorter life: say the end as the latest.",
    })
  ),
  days: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThan(0)).annotate({
      description:
        "Days from the person's sign-in, or from when they gave the key, whatever connect renews meanwhile: Spotify's 180.",
    })
  ),
  until: Schema.optionalKey(
    LastsUntil.annotate({
      description:
        "The day the service ends every sign-in or key of this kind, such as 2027-02-28.",
    })
  ),
  instead: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "With until: what the service takes from that day on, in a sentence the person is told, such as From then on it takes only a token that may stage. The same plain words as about.",
    })
  ),
});

/** An end of a sign-in the service gives while something is not set up there, which its person can end for good. */
const EndsEarly = Schema.Struct({
  at: Schema.String.annotate({
    description:
      "The HTTPS page where that is changed, on the host of its authorization_endpoint or the one connect knows that provider's settings on (console.cloud.google.com for Google); {project} stands for the number a client ID begins with, as Google's does.",
  }),
  because: Schema.String.annotate({
    description:
      "Why it ends, as the person is told, without a full stop. The same plain words as about.",
  }),
  days: Schema.Int.check(Schema.isGreaterThan(0)).annotate({
    description:
      "The life the service says its refresh token has then, in days: one that says a longer one, or none, has no such cause.",
  }),
  fix: Schema.String.annotate({
    description:
      "What to do there and then here so that it no longer ends, without a full stop. The same plain words as about.",
  }),
});

/**
 * A small read of the service's own API that proves a sign-in or key works, for a service nobody
 * can ask who is signed in: connect sends it itself, right after connecting and on its schedule.
 */
export const ApiCheck = Schema.Struct({
  accepted: Schema.optionalKey(
    Schema.Union([SaysOk, Schema.Array(SaysOk)]).annotate({
      description:
        "For an API that answers a failure with 200: the answer's field and the values that mean it went through, such as Withings' status 0. A list where the API says it in several ways, any of which is enough: a request a worker sends is read by it too, so a form that names no status is listed by a field only a success has. Without it any 200 does.",
    })
  ),
  body: Schema.optionalKey(
    Schema.Json.annotate({
      description:
        "Sent as JSON with a POST, for a read the API takes only as one. Never a person's words.",
    })
  ),
  costs: Schema.optionalKey(
    Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(120)
    ).annotate({
      description:
        "What one check costs the account, in plain words for the person (about a tenth of a US cent), when the service has no free call that proves a credential. Such a check runs once when the credential is given, again only while the service has not answered it, six calls in all, and otherwise only when the person asks: from then on using the account proves it.",
    })
  ),
  method: Schema.optionalKey(
    Schema.Literals(["GET", "POST"]).annotate({
      description: "GET unless given. POST only for a read.",
    })
  ),
  path: Schema.String.annotate({
    description:
      "The path under api.base_url, whole: /v2/team/credit-usage. It must need the credential, change nothing and be small.",
  }),
  query: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  status: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 499, minimum: 400 })).annotate(
      {
        description:
          "The status that means it went through, in place of a 2xx: for a service where every complete request costs money, and an incomplete one is refused only once the credential was accepted, such as Exa's 400. With accepted, which names what the body says then: the status alone proves nothing.",
      }
    )
  ),
  refused: Schema.optionalKey(
    Schema.Array(
      Schema.Int.check(Schema.isBetween({ maximum: 499, minimum: 400 }))
    ).annotate({
      description:
        "For an API that answers a credential it does not know with a 4xx other than 401, such as 404 for a private feed's link: those statuses. While connecting, one is a refusal. Later the account needs a new credential only at the second in a row, some minutes apart, since such a status can pass.",
    })
  ),
});
export type ApiCheck = typeof ApiCheck.Type;

/**
 * An API that works only once somebody switched it on at the provider, in the project of the OAuth
 * app connect signs in with, as each of Google's is.
 */
export const ApiSwitch = Schema.Struct({
  name: Schema.String.annotate({
    description:
      "What the provider's page calls the API, such as gmail.googleapis.com. Services that need the same one share its state.",
  }),
  off: Schema.Array(Schema.String).annotate({
    description:
      "The machine codes, each one of errors.codes, that a 403 names when the API is switched off. Nothing else says so.",
  }),
  page: Schema.String.annotate({
    description:
      "The provider's page that switches APIs on: an HTTPS address in which {apis} stands for the names of those that are off, joined by commas, and {project} for the number the OAuth app's client ID begins with.",
  }),
  read: Schema.Struct({
    path: Schema.String,
    query: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }).annotate({
    description:
      "A small GET under api.base_url that costs nothing, by which connect asks whether the API is on. It need not find anything: a 404 says that it is on.",
  }),
});
export type ApiSwitch = typeof ApiSwitch.Type;

const VendorReads = Schema.Array(
  Schema.String.check(
    Schema.isMaxLength(100),
    Schema.isPattern(/^[a-z][a-z0-9-]*(?:::[a-z0-9_-]+)+$/u)
  )
)
  .check(Schema.isMaxLength(8))
  .annotate({
    description:
      "When a worker has independent grants, restrict suggestions to these function IDs for this service. An empty list offers no reads.",
  });

const VendorSites = Schema.Array(
  Schema.NonEmptyString.check(Schema.isMaxLength(318))
)
  .check(Schema.isMinLength(1), Schema.isMaxLength(8))
  .annotate({
    description:
      "Fixed public product hosts, optionally scoped to one path segment. No scheme, account, setup page or API.",
  });

// Share just what the service list shows, so the page need not load the registration schema.
const serviceDetails = {
  about: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "What it is for, in a few plain words (Read, sort and send mail), shown beside its name where a person chooses the services of a sign-in. At most 120 letters, digits, spaces and .,&'()/-, and no dot inside a word (v2.0, e.g.), which could be an address.",
    })
  ),
  limited_to: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Which accounts it can work with, when not every account of the suite can use it, such as Only for Workspace administrators. The same plain words as about.",
    })
  ),
  unticked_because: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Why the page does not tick it by itself, for a service that costs the account something the person should choose, such as Off by default. Your organisation may ask for a new sign-in every day. Shown beside its name. The same plain words as about.",
    })
  ),
  not_for: Schema.optionalKey(
    Schema.Array(
      Schema.String.check(Schema.isPattern(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u))
    ).annotate({
      description:
        "For a service only some accounts can use: the mail domains whose accounts never can, such as gmail.com for one that needs a Google Workspace. Such an account leaves the service off by itself, and the page says so with limited_to.",
    })
  ),
  known_limit: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "What may keep it from working though it is on, such as a provider that refuses it beside other access. Shown in the list and on every account that has it on. The same plain words as about.",
    })
  ),
} as const;

const FunctionWithNoTool = Schema.String.check(
  Schema.isPattern(/^[a-z\d-]+(?:::[a-z\d-]+)+$/u)
);

export const Service = Schema.Struct({
  without_tool: Schema.optionalKey(
    Schema.Array(FunctionWithNoTool).annotate({
      description: "Functions for which this service has no tool of its own.",
    })
  ),
  lasts: Schema.optionalKey(
    Lasts.annotate({
      description:
        "For a sign-in or key that stops for good after a time the service publishes, so connect tells the person before. Not for a token connect renews, nor for a life the service says in its token answer.",
    })
  ),
  ends_early: Schema.optionalKey(
    EndsEarly.annotate({
      description:
        "For a sign-in whose refresh token the service gives a short life while something is not set up there: Google's seven days for an app in Testing. The account then says why it ends and what ends that for good, from the first day on.",
    })
  ),
  api: Schema.Struct({
    check: Schema.optionalKey(
      ApiCheck.annotate({
        description:
          "For a service whose identity nobody can ask for (no identity.path or identity.url): a small read of its own API that proves the sign-in or key works. An account shows as connected only after it, or another real request, went through.",
      })
    ),
    switch: Schema.optionalKey(
      ApiSwitch.annotate({
        description:
          "For an API that must be switched on at the provider for the OAuth app: connect asks each such service of an account after it signed in, at every check and in between, and the account says which are off.",
      })
    ),
    discovered: Schema.optionalKey(Discovered),
    base_url: Schema.String.annotate({
      description:
        "The default address for this service's API requests. For downloads from a separate origin, see media_origins.",
    }),
    media_origins: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description:
          "For an OAuth service that hands out a file's bytes at another origin, as Google Photos' Picker does at https://lh3.googleusercontent.com: those exact HTTPS origins (public DNS name, no IP literal, port, path or wildcard), at most 4, never base_url's own. connect::request sends the account's own token there only for a GET a call names with media, answered as base64, and follows no redirect.",
      })
    ),
    key_check: Schema.optionalKey(
      Schema.Struct({
        accepted: Schema.optionalKey(CheckField),
        paths: Schema.Array(Schema.String),
        refused: Schema.optionalKey(Schema.Array(KeyRefusal)),
      }).annotate({
        description:
          "Paths that require this key, as sent by the worker. Optional accepted gives the response field and strings that confirm success. Each refused entry is a 4xx status or a JSON field and exact string values, optionally requiring a second match (when). Use [] to check any array item in a dotted path.",
      })
    ),
    failed: Schema.optionalKey(
      Schema.Struct({
        equals: Schema.Union([Schema.String, Schema.Boolean]),
        field: Schema.String,
      }).annotate({
        description:
          "For an API that answers a failure with 200 and says so in the body, as Slack does with ok: false: the field and the value that mean it failed. Connect answers such a reply with status 400, so a service worker sees a refusal and its reason.",
      })
    ),
    token_refused: Schema.optionalKey(
      Schema.Struct({
        field: Schema.String,
        values: Schema.Array(Schema.String),
      }).annotate({
        description:
          "For an API that says in the body that it refused the token: the answer's field (a dotted path, an array's items by their index) and the values that mean the token was refused, such as Slack's error with invalid_auth and token_revoked in a 200, or Cloudflare's errors.0.message with Invalid access token in a 403. Each value is compared with the field exactly, a code or a message as the service writes it; a number counts as its digits. Connect treats such a 2xx as a 401 in its own identity check whatever the answer's type, and on a caller's request only when the answer is the API's own JSON (a JSON content type, not asked for as bytes); such a 4xx only in its own identity check (when a key is linked or signed in, and at the scheduled check), never on a request a caller makes: the key's check then says the service refused the key, and nothing is kept.",
      })
    ),
    inputs: Schema.optionalKey(
      Schema.Array(ServiceInput).annotate({
        description:
          "Secrets of the person's a request may carry, each given on the Connections page and named in a request's body as {\"$input\": name}; connect fills it in only at its declared paths.",
      })
    ),
    captures: Schema.optionalKey(
      Schema.Array(ServiceCapture).annotate({
        description:
          'Secrets an answer hands back, each kept as a declared input of the account and returned as {"$input": name} in its place.',
      })
    ),
    pass_headers: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description:
          "Answer headers a caller needs beside the ones connect passes back already, such as mcp-session-id for an MCP server. Never one that could carry a credential.",
      })
    ),
    send_headers: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description:
          "Headers a request may carry in its headers, such as mcp-session-id and mcp-protocol-version: protocol headers, never a credential. connect::request refuses any other.",
      })
    ),
    signed: Schema.optionalKey(
      Schema.Array(SignedOrigin).annotate({
        description:
          "For an Identity Center sign-in: origins connect::request sends to signed (SigV4) as the role a call's sign names, never with the sign-in's token.",
      })
    ),
    client_id_header: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "For an API that wants the OAuth app's client id with every request (Twitch's Client-Id): the header's name. Connect fills in the client id the account signed in with.",
      })
    ),
    headers: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.String).annotate({
        description:
          "Headers sent with every request, for an API that wants its version named, such as Notion-Version. Never a credential: the key or token is added by connect.",
      })
    ),
    limits: Schema.optionalKey(
      ServiceLimits.annotate({
        description:
          "What the service's answers say of its limits, for the Connections page and the warning before one runs out. none: it publishes none. Left out, only the common rate-limit headers are read, and the page says the service has not reported a limit.",
      })
    ),
    withhold: Schema.optionalKey(
      Schema.Array(Withheld).annotate({
        description:
          "Fields removed from answers wherever they appear, for an API that hands out a credential of its own, such as a permanent token in a profile. A name is removed from every answer but a file's (files); { path, fields } only from the answers of the endpoints the path names.",
      })
    ),
    files: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          method: Schema.Literal("GET"),
          path: Schema.String,
          slashes: Schema.optionalKey(
            Schema.Array(Schema.String).annotate({
              description:
                "Placeholders {name} of the path whose value may hold an encoded slash, because the service takes it for a part of the name, as GitLab does in a project's path. A value with one anywhere else asks for no file.",
            })
          ),
        })
      ).annotate({
        description:
          "Endpoints that answer with a file, such as an archive or an attachment: a download of one (answer base64) is handed on as it came, whatever the file holds, unless failed reads it as a failure. Only the account's own credential is blanked in it. Each is the path template a request uses, exactly (/files/{name}, {name*} for several segments), and never one under withhold, secret_answers or captures. Not for a service that lists discovered items.",
      })
    ),
    secret_answers: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description:
          "Paths whose answers hold key material only the service's own worker uses, such as a download's voucher: connect::request refuses them and connect::request-secret, which no observer sees, sends only them. Each names its endpoints as a withhold entry's path does (every path that starts with its segments, * for any one segment), starts with / and holds no .., // or %.",
      })
    ),
    tools: Schema.optionalKey(ServiceTools),
  }),
  auth: Schema.Union([
    OAuth2,
    ApiKey,
    ClientCredentials,
    McpServer,
    McpClientServer,
    WebSession,
    IdentityCenter,
    PinSignIn,
    AmazonDevice,
  ]),
  deliver: Schema.optionalKey(
    Delivery.annotate({
      description:
        "For a service a stock worker carries, such as iii's slack or github: connect signs the person in or links the key here, and hands the credential to that worker by reference.",
    })
  ),
  store_as: Schema.optionalKey(
    StoreAs.annotate({
      description:
        "Never in a description: whoever runs the engine names it beside a declared one (CONNECT_DESCRIPTIONS_FILE). A registration that carries it is refused.",
    })
  ),
  errors: Schema.optionalKey(
    Schema.Struct({
      at: Schema.Union([
        Schema.String,
        Schema.Array(Schema.String).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(8)
        ),
      ]).annotate({
        description:
          'Where the service puts its machine error code in a refusal: a JSON pointer, such as /error/code, or several tried in order, the first holding a declared code winning, for a service whose routes put it in different places or that says a specific code beside a general one. A code that is a number counts as its digits (8054 is "8054").',
      }),
      codes: Schema.Array(
        Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.:-]{1,64}$/u))
      ).annotate({
        description:
          "The service's machine error codes a worker of it may branch on, such as bad_verification_code. A refusal's code is kept on ServiceRefused only when it is one of these; any other is other. Never its message.",
      }),
    }).annotate({
      description:
        "The service's machine error codes, by where they are and which: what a worker branches on instead of the service's words.",
    })
  ),
  refused_fields: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Where a refusal holds an object whose keys are the names of the fields the service objects to, such as Jira's /errors: a JSON pointer. A refusal then names those fields, at most 20, each a plain name of letters, digits, _ and -. Never what the service says of them.",
    })
  ),
  id: ServiceId,
  identity: Schema.optionalKey(
    Schema.Struct({
      confirm_url: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "For ID token sign-in only, an HTTPS address to GET with the same access token after an API 401. Only HTTP 401 confirms refusal.",
        })
      ),
      from: Schema.optionalKey(
        Schema.Literals(["id_token", "withings"]).annotate({
          description:
            "Read identity from the OAuth token answer. id_token validates claims. withings reads body.userid on signed-in and renewed Withings grants.",
        })
      ),
      issuer: Schema.optionalKey(
        Schema.Union([Schema.String, Schema.Array(Schema.String)]).annotate({
          description:
            "For id_token, the exact iss value, or a list when the service writes it in several ways. For a service with sites, {site} stands for the account's own; a list must hold it in every value.",
        })
      ),
      id: Schema.String.annotate({
        description:
          "The answer's field that identifies who is signed in; a dotted path such as user.emailAddress reaches into it. Every service of a suite must give the same value for one person.",
      }),
      name: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "The field a person recognises the account by, such as email.",
        })
      ),
      email: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "The field that holds the person's email, where name is another one, such as a login. The Connections page calls the account by it, and accounts::list says it.",
        })
      ),
      opaque_id: Schema.optionalKey(
        Schema.Literal(true).annotate({
          description:
            "For random account ids that look like keys. Only the id skips that heuristic. Its format and both fields' credential checks still apply.",
        })
      ),
      path: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "A GET path under base_url that says who is signed in. It doubles as the health check.",
        })
      ),
      url: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "In place of path, a full HTTPS address, for a suite whose services have no who-am-I of their own, such as Google's userinfo. Every service of the suite gives the same one. The token is sent there too, and only to the address the account was connected with.",
        })
      ),
    }).annotate({
      description:
        "How to ask who is signed in. Required for sign-in; for a key, optional, and without it a key is linked untested.",
    })
  ),
  name: Schema.String.annotate({ description: "What people call it." }),
  ...serviceDetails,
  accounts_in: Schema.optionalKey(
    Schema.Array(ServiceId).check(Schema.isMaxLength(4)).annotate({
      description:
        "Other services whose accounts this one's functions use beside its own, such as one for an API token that serves several products. connect::accounts::list then answers those too when asked for this service. It opens nothing: it counts only where this service's worker may send as those accounts, because it registered them too or whoever runs the engine lists it in CONNECT_SENDERS.",
    })
  ),
  removal_costs: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String.check(
          Schema.isPattern(/^[a-z][a-z0-9_]*$/u)
        ).annotate({
          description:
            "What the worker counts it under, such as mails; each once in a description.",
        }),
        one: Schema.String.annotate({
          description:
            "The sentence for exactly one, such as This also cancels 1 planned mail. The same plain words as about.",
        }),
        several: Schema.String.annotate({
          description:
            "The sentence for more, with {count} once where the number goes, such as This also cancels {count} planned mails. The same plain words as about.",
        }),
        off: Schema.optionalKey(
          Schema.Struct({
            one: Schema.String,
            several: Schema.String,
          }).annotate({
            description:
              "The same two sentences for when the person turns this service off and the account stays, such as {count} planned mails won't be sent if Gmail is off when they are due. Left out for a kind that being off changes nothing for: it is not mentioned then. Such a kind belongs to this service alone: the worker counts by account, so one shared with another of its services would count that one's too.",
          })
        ),
        undone: Schema.optionalKey(
          Schema.Struct({
            one: Schema.String,
            several: Schema.String,
          }).annotate({
            description:
              "For a kind the worker ends properly while the account can still be asked, such as putting a snoozed conversation back: the same two sentences for when it could not, such as {count} snoozed conversations stay archived in Gmail. With it, connect asks <worker>::accounts::before-removal before it removes the account, and one and several say what that does.",
          })
        ),
      })
    )
      .check(Schema.isMinLength(1), Schema.isMaxLength(5))
      .annotate({
        description:
          "For a worker that acts later for an account: each kind of thing that ends when the person removes it, and what the Connections page then says. Before a removal connect asks <worker>::accounts::removal-costs how many there are.",
      })
  ),
  opt_in: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "When importing an account, turn this service on only if the import names it or the account already has it on. Granted scopes alone are insufficient.",
    })
  ),
  site: Schema.optionalKey(
    Schema.Struct({
      example: Schema.String.annotate({
        description: "A value a person would give, such as acme.",
      }),
      name: Schema.String.annotate({
        description:
          "What a person is asked for when connecting, such as Your Zendesk subdomain.",
      }),
      kind: Schema.Literals(["label", "host"]).annotate({
        description:
          "label: one part of a host name, such as acme for https://{site}.zendesk.com. host: a whole host name, such as gitlab.example.com for https://{site}. Never an address, a port or an IP number.",
      }),
      options: Schema.optionalKey(
        SiteOptions.annotate({
          description:
            "The values there are, when they are known, such as a vendor's data centres. The page offers them as a list to pick from. One that is not on it may still be typed.",
        })
      ),
      region: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "For an Identity Center sign-in, what a person is asked for beside the site: the region Identity Center lives in, such as Identity Center region. api.base_url writes {region} where it goes.",
        })
      ),
    }).annotate({
      description:
        "For a service whose address is each account's own: its addresses write {site} where the account's value goes, such as https://{site}.zendesk.com. The person gives it when connecting; the account keeps it.",
    })
  ),
  connecting: Schema.optionalKey(Connecting),
  git: Schema.optionalKey(
    Schema.Struct({
      user: Schema.String.check(
        Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u)
      ).annotate({
        description:
          "The user name Git signs in with over HTTPS beside the account's token, such as oauth2 for GitLab.",
      }),
    }).annotate({
      description:
        "For a service that hosts Git repositories at https://<its address>/<path>.git and takes the account's own token there: its worker may open a relay (connect::git-relay::open), through which Git fetches one repository without getting to know the token. Without it, none opens.",
    })
  ),
  vendor_reads: Schema.optionalKey(VendorReads),
  vendor_sites: Schema.optionalKey(VendorSites),
  vendor_site: Schema.optionalKey(
    Schema.NonEmptyString.check(Schema.isMaxLength(2048)).annotate({
      description:
        "The vendor's public HTTPS page for its site icon, never an account's address.",
    })
  ),
  suite: Schema.optionalKey(
    Schema.Struct({
      id: ServiceId,
      name: Schema.String.annotate({
        description: "What people call the sign-in, such as Google.",
      }),
    }).annotate({
      description:
        "The sign-in this service shares with others: Gmail and Drive are both in the suite google. One account of the suite serves every service a person turned on for it. Without it, the service is a suite of its own.",
    })
  ),
});
export type Service = typeof Service.Type;

/**
 * A sign-in its own worker drives step by step (`connect/worker-steps`), for a network connect
 * cannot reach itself, such as a chat bridge on the machine. The session stays where the worker
 * keeps it; connect keeps the account's name, identity and state, and nothing else. The steps are
 * always the registering worker's own (`<worker>::sign-in::step`, `::cancel`, `::forget`).
 */
export const WorkerStepsAuth = Schema.Struct({
  accounts: Schema.optionalKey(
    Schema.Literals(["one", "several"]).annotate({
      description:
        "How many accounts the network keeps on this machine: one (connect then offers no other account while one is there, and refuses to start one) or several. Left out, several.",
    })
  ),
  kept: Schema.Literal("on_machine").annotate({
    description:
      "Where the session is kept: on the machine the worker runs on, never in connect.",
  }),
  type: Schema.Literal("worker_steps"),
});

/** A service whose sign-in its own worker's steps drive: its id, its name and that auth, nothing else. */
export const StepsDescription = Schema.Struct({
  auth: WorkerStepsAuth,
  id: Service.fields.id,
  name: Service.fields.name,
});
export type StepsDescription = typeof StepsDescription.Type;

/**
 * What a worker registers: a service as Service describes it (its API required), or one whose
 * sign-in its own steps drive, which names only its id, its name and that auth, and no API,
 * secret or address.
 */
export const ServiceDescription = Schema.Union([Service, StepsDescription]);
export type ServiceDescription = typeof ServiceDescription.Type;
/** Whether a description is one whose worker's steps sign it in. */
export const isStepsDescription = Schema.is(StepsDescription);
/** A service people sign in to, as against one that takes a key. */
export type OAuthService = Service & { readonly auth: typeof OAuth2.Type };
export const isOAuth = (service: Service): service is OAuthService =>
  service.auth.type === "oauth2";
/** GitHub, signed in to with gh (client.type github_cli). */
export type GitHubCliService = OAuthService & {
  readonly auth: { readonly client: { readonly type: "github_cli" } };
};
export const isGitHubCli = (service: Service): service is GitHubCliService =>
  isOAuth(service) && service.auth.client.type === "github_cli";
/** A service whose sign-in is a consent page that sends the browser back to connect. */
export const hasConsentPage = (service: Service): service is OAuthService =>
  isOAuth(service) && !isGitHubCli(service);
/** A service people sign in to through AWS IAM Identity Center. */
export type CenterService = Service & {
  readonly auth: typeof IdentityCenter.Type;
};
/** A service people sign in to with a code they confirm at the service (Plex). */
export type PinService = Service & { readonly auth: typeof PinSignIn.Type };
export const isPin = (service: Service): service is PinService =>
  service.auth.type === "pin";
export const isCenter = (service: Service): service is CenterService =>
  service.auth.type === "aws_identity_center";
/** A service people sign in to as a device of their Amazon account. */
export type AmazonService = Service & {
  readonly auth: typeof AmazonDevice.Type;
};
export const isAmazon = (service: Service): service is AmazonService =>
  service.auth.type === "amazon_device";
/**
 * Whether a service's credential is its own worker's alone to use (auth.read_by: owner): a key it
 * reads itself, or a client whose minted tokens only it gets.
 */
export const readByOwner = (service: Pick<Service, "auth">): boolean =>
  (service.auth.type === "api_key" ||
    service.auth.type === "client_credentials") &&
  service.auth.read_by === "owner";
/** Where an Amazon device registers and renews: api.<domain>, amazon.com unless given. */
export const amazonDomain = (service: AmazonService): string =>
  service.auth.domain ?? "amazon.com";
/** A service whose accounts hold a sign-in connect keeps: OAuth, Identity Center, a code (pin) or an Amazon device. */
export type SignedInService =
  | OAuthService
  | CenterService
  | PinService
  | AmazonService;
export const signsIn = (service: Service): service is SignedInService =>
  isOAuth(service) || isCenter(service) || isPin(service) || isAmazon(service);
/** A sign-in without when its key ends and how it is renewed: neither changes how the key is used. */
export const withoutEnds = (auth: Service["auth"]) => {
  if (auth.type !== "api_key") {
    return auth;
  }
  const { ends: _said, renews: _renews, ...key } = auth;
  return key;
};

/** A service whose client gets its own tokens. */
export type MachineService = Service & {
  readonly auth: typeof ClientCredentials.Type;
};

export const AccountStatus = Schema.Literals(["connected", "needs_sign_in"]);

/** When a connected account stops working unless its person does something. */
export const Ends = Schema.Struct({
  at: Schema.String.annotate({ description: "When it ends (ISO 8601)." }),
  latest: Schema.Boolean.annotate({
    description: "Only the longest it can last is known: it may end before.",
  }),
  open_app: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "Opening the service's app on the phone keeps it: no new sign-in is needed.",
    })
  ),
  soon: Schema.Boolean.annotate({
    description: "It is time to tell the person.",
  }),
  final: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "The service ends every sign-in or key like it that day: a new one of the same kind ends then too.",
    })
  ),
  instead: Schema.optionalKey(
    Schema.String.annotate({
      description: "With final: what the service takes from that day on.",
    })
  ),
  for_good: Schema.optionalKey(
    Schema.Struct({
      at: Schema.String.annotate({ description: "The page to do it on." }),
      because: Schema.String.annotate({ description: "Why it ends." }),
      fix: Schema.String.annotate({
        description: "What to do there, and then here.",
      }),
    }).annotate({
      description:
        "Where the person can keep it from ending at all, instead of signing in again each time: worth saying from the first day on, whether or not it is soon.",
    })
  ),
}).annotate({
  description:
    "When this sign-in or key ends and only its person can renew it. Absent when connect renews it itself, when it has no end, and when nobody says. An account that needs a sign-in has it only where it stopped at an end its person can do away with (for_good).",
});

/** What shows that a connected account works (proof.ts). */
export const AccountProof = Schema.Literals([
  "proved",
  "checking",
  "unreachable",
  "refused",
  "unpaid",
  "none",
]);
export type AccountProof = typeof AccountProof.Type;

/** What is known of an account's trouble, for a page or an agent to act on without reading a sentence. */
export const AccountTrouble = Schema.Literals([
  "access_missing",
  "app_secret_missing",
  "awaits_launch",
  "key_refused",
  "key_replacing",
  "launch_downloading",
  "launch_failed",
  "renewal_refused",
  "saved_unreadable",
  "sign_in_check_refused",
]).annotate({
  description:
    "What is wrong with the account, where connect knows it by name. access_missing: the service knows the account and doesn't allow what is needed with it; signing in again and allowing that access helps, or a key that has it. app_secret_missing: connect no longer has the client secret of the OAuth app the account signed in with, so it can't renew the sign-in; giving that app's client secret again helps, and signing in again doesn't. While the access token lasts the account works, and proof says so; after that proof is refused. awaits_launch: only the program the key licenses can check it, and iii's browser has not started with this key yet; nothing is to be done, and the next start says. key_refused: the service refused the key, or the client ID and secret, given for the account; giving another helps. key_replacing: connect asked the service for a new key in place of one that ends soon, and doesn't know yet what became of it; it finds out by itself, and asks for a new key only if both are gone. launch_downloading: the program the key licenses did not run at the browser's last launch, since its build was still being downloaded; nothing is to be done, and the next launch after the download takes it back. launch_failed: the program the key licenses did not start at the browser's last launch, for a reason that is not the key; the next launch that works takes it back. renewal_refused: the service keeps refusing to renew the sign-in, or to give the account's client a token, without an error that ends it; connect asks again every hour, and signing in again, or giving the client ID and secret again, helps at once. saved_unreadable: the secret store doesn't let connect read the saved sign-in or key, so nothing can be checked; that says nothing against the account, and only allowing connect to read it there helps. sign_in_check_refused: the website refused the visit that checks its sign-in; signing in again later helps.",
});
export type AccountTrouble = typeof AccountTrouble.Type;

// Like named, always answered here, optional for rows from older versions and stand-ins.
const DisplayName = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "The name the person chose, else the service's identity name, else the suite name numbered in connection order among accounts without either name. Use account for calls, or title. Absent on older versions of connect.",
  })
);

/** One sign-in to a service, as anyone may see it. It never holds a token. */
export const Account = Schema.Struct({
  account: AccountLabel,
  removing: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "The person said yes to its removal, which goes on: it is gone in a moment, unless that fails.",
    })
  ),
  check_pending: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "Connect couldn't finish the check and will try again. The previous result still stands.",
    })
  ),
  apis_off: Schema.optionalKey(
    Schema.Struct({
      services: Schema.Array(ServiceId),
      url: Schema.optionalKey(Schema.String),
    }).annotate({
      description:
        "The services turned on for this account that cannot work now, because their API is switched off at the provider in the project of the OAuth app iii signs in with. Signing in again does not help. url opens the provider's page that switches them on, with those the suite's other accounts lack at the same app, for whoever owns that project; a worker or an agent cannot. Absent when none is known to be off.",
    })
  ),
  checked_at: Schema.optionalKey(Schema.String),
  check_ended: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "Nothing shows now that the account works, and connect makes no check of it again by itself, since each costs something: the service refused it, answered without showing it, or did not answer six times. Only using the account or a check the person asks for says more.",
    })
  ),
  program: Schema.optionalKey(
    Schema.Struct({
      newer: Schema.optionalKey(
        Schema.Struct({ since: Schema.String, version: Schema.String })
      ),
      version: Schema.String,
    }).annotate({
      description:
        "For a key that licenses the program iii's browser starts (auth.checked_by: browser): the version the browser last started, by its worker's word, as of the last check. It need not run now. newer: the newest version, once one newer than the started one has been out for more than a day, and since when one was; the browser can take it at its next start. That says nothing against the account.",
    })
  ),
  proof: Schema.optionalKey(
    AccountProof.annotate({
      description:
        "While status is connected, what shows that it works. proved: a real call to the service went through, and nothing since said otherwise; it ends with a check that does not go through. checking: just connected, and the first call has not been answered; it ends with that answer. unreachable: the last check did not go through, and that says nothing against the account (no answer, a limit, a first refusal that may pass); proved_at says whether it worked before; it ends with the next answer. refused: the service refused the account twice, minutes apart, with nothing working in between, or keeps refusing to renew the sign-in, or connect no longer has the app's client secret to renew it with; trouble says which; connect asks again every hour, where that is free; it ends when a check or a request goes through, or the person signs in again. unpaid: the service wants the account paid for first; it ends the same way. none: nothing can check it; it ends when a request goes through, where the service says that shows it. Absent while it needs a person.",
    })
  ),
  proved_at: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "When a real call to the service last went through with this sign-in or key. Absent until one did.",
    })
  ),
  connected_at: Schema.String,
  default: Schema.Boolean.annotate({
    description: "Whether calls that name no account use this one.",
  }),
  display_name: DisplayName,
  ends: Schema.optionalKey(Ends),
  expires_at: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "When the current access token runs out. Connect renews it; when the sign-in itself ends is ends.",
    })
  ),
  identity: Schema.Struct({
    email: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "The person's email there: as the service says it, or as they gave it beside their key. Absent where neither is known.",
      })
    ),
    id: Schema.String,
    name: Schema.String,
  }),
  identity_unknown: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "The service says nobody's name for this key: identity is connect's own placeholder, never who it is at the service, so show display_name. Absent when the service said who it is.",
    })
  ),
  site_blocked: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "The server's address settings prevent use of this account. Signing in again cannot fix it.",
    })
  ),
  key_unchecked: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "A saved key that nothing has confirmed yet: no declared key check, no report of its own worker and, for a client of its own, no token given as it was linked. Absent once the key works, and for every other account.",
    })
  ),
  not_confirmed: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "The person signed in on the site and it could not be confirmed. The sign-in is kept, so connect's page can check it again without another one.",
    })
  ),
  last_error: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Why the last renewal or check did not go through, in connect's own words: one of its phrases, never a service's message. Left out for one kept before connect kept phrases, which connect cannot say.",
    })
  ),
  trouble: Schema.optionalKey(
    AccountTrouble.annotate({
      description:
        "Which trouble last_error is, or reason while the account needs a person, where connect knows it by name. access_missing: signing in again and allowing the access helps, or a key that has it. app_secret_missing: giving the OAuth app's client secret again helps. awaits_launch: iii's browser says at its next start. key_refused: giving another key, or the client ID and secret again, helps. key_replacing: connect finds out by itself. launch_downloading: iii's browser starts it at its next start after the download. launch_failed: iii's browser tries again at its next start. renewal_refused: connect asks again every hour; signing in again, or giving the client ID and secret again, helps at once. saved_unreadable: allowing connect to read the saved sign-in or key in the secret store helps. sign_in_check_refused: signing in again later helps. Absent for any other trouble, for none, and from an older connect.",
    })
  ),
  reason: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Why the account needs a person, when it does, in connect's own words: one of its phrases, never a service's message, an identity or a label. Left out for one kept before connect kept phrases, which connect cannot say.",
    })
  ),
  labels: Schema.Array(Schema.String).annotate({
    description:
      "Words a person put on the account, such as personal or work, for rules that treat accounts alike across services.",
  }),
  // Optional so that accounts built elsewhere (other workers' stand-ins, a connect from before)
  // still fit: connect itself always says it, and absent reads as false.
  named: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Whether the person named the account: signing it in under a name they gave, renaming it (title), or importing it under one. False while it has the name connect gave it, such as main or one taken from the identity; absent, from a connect that does not say, it means false.",
    })
  ),
  title: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The name the person gave it with Rename. account stays what its sign-in is kept under and always works in a call. A call may give this name instead, except for an account signed in on a website, or once this name was another account's.",
    })
  ),
  renewed_at: Schema.optionalKey(Schema.String),
  scopes: Schema.Array(Schema.String),
  secret: Schema.optionalKey(
    SecretReference.annotate({
      description:
        "Never in an answer: where an account's key is kept is connect's alone to know. Kept for answers from before.",
    })
  ),
  inputs: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description:
        "The inputs the person has given for this account, each as service:name, such as gmail:smime-pkcs12.",
    })
  ),
  inputs_asked: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        doing: Schema.optionalKey(Schema.String),
        input: Schema.String,
      })
    ).annotate({
      description:
        "The inputs a request was refused for want of and the person has not given since, each as service:name, with what that request does when the service's description says (doing, such as create a user).",
    })
  ),
  inputs_ahead: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        for: Schema.optionalKey(
          Schema.Struct({ id: Schema.String, name: Schema.String })
        ),
        given: Schema.optionalKey(Schema.Literal(true)),
        input: Schema.String,
        refused: Schema.optionalKey(Schema.Literal(true)),
        until: Schema.String,
      })
    ).annotate({
      description:
        "Told to the Connections page alone. The inputs a worker asked the person for before a request needs them, and those given for one person, each as service:name with whom it is for and until when. given: it is there and not used yet; refused: the service refused the last one.",
    })
  ),
  fields: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.String).annotate({
      description:
        "For a key service that asks for plain fields beside the key: what was given, such as { vault: iii secrets }.",
    })
  ),
  service: ServiceId.annotate({
    description:
      "The sign-in the account belongs to: a suite such as google, or the service itself.",
  }),
  site: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "For a service whose address is each account's own: this account's, such as acme for acme.zendesk.com.",
    })
  ),
  user: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The ID of a client that gets its own tokens, or the user for a key sent as basic auth.",
    })
  ),
  services: Schema.Array(ServiceId).annotate({
    description: "The services turned on for this account.",
  }),
  left_out: Schema.optionalKey(
    Schema.Array(ServiceId).annotate({
      description:
        "Services of the suite the person chose to leave out for this account. They are off on purpose, not missing.",
    })
  ),
  not_for_account: Schema.optionalKey(
    Schema.Array(ServiceId).annotate({
      description:
        "Services a sign-in asked for that this account cannot use, so they are off by themselves.",
    })
  ),
  withheld: Schema.optionalKey(
    Schema.Array(ServiceId).annotate({
      description:
        "Services a sign-in asked for whose access was not granted at the provider, so they are off.",
    })
  ),
  sign_in_url: Schema.String.annotate({
    description: "The link a person opens to sign this account in again.",
  }),
  status: AccountStatus,
});
export type Account = typeof Account.Type;

/**
 * An account as `connect::accounts::get` answers it, and so the kit's `find`: with the account's
 * own id, for a worker that keys something of its own on the account.
 */
export const AccountWithId = Schema.Struct({
  ...Account.fields,
  web_accounts: Schema.optionalKey(
    Schema.Record(ServiceId, AccountLabel).annotate({
      description:
        "Connected website accounts linked to this app account, by website service. Use the website name for web calls. Never infer a link from matching names.",
    })
  ),
  account_id: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The account's own id, a UUID connect made when it first kept the account and keeps through renames and sign-ins again: what a worker keys a cache on. It can still change: removing the account and connecting it again makes a new one, and a connect from before ids that rewrites the account drops it, and a new one is made. Left out only by a connect from before ids.",
    })
  ),
  agents_use: Schema.optionalKey(
    Schema.Literals(["tools", "unknown"]).annotate({
      description:
        "tools: agents reach the account's services through the services' own tools, and connect refuses a request to the API that does not say why. unknown: which way they go could not be read just now, so ask again. Left out where they use the API.",
    })
  ),
});
export type AccountWithId = typeof AccountWithId.Type;

/** `connect::accounts::on-changed`: an account was connected, needs a person, or was removed. */
export const AccountEvent = Schema.Struct({
  account: AccountLabel,
  at: Schema.String,
  event_id: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The account's change to this status. The same each time it is told until the status changes again, also with another reason: act once per event_id. Left out only by a connect from before these ids.",
    })
  ),
  message: Schema.String.annotate({
    description: "One sentence a person can act on.",
  }),
  not_confirmed: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "With needs_sign_in: the person may well be signed in, and connect's page can check it again.",
    })
  ),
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

/**
 * A call that only a service's own worker may make, from another or from a caller the engine names
 * no worker for: a request as one of its accounts (from one not listed in CONNECT_SENDERS either),
 * key material, and every use of a key only its owner reads (auth.read_by: owner).
 */
export class NotOwner extends Schema.TaggedError<NotOwner>()("NotOwner", {
  service: ServiceId,
}) {
  override get message() {
    return `Only the worker that registered ${this.service} may ask this of its accounts, or, for a request, one whoever runs the engine lists beside it.`;
  }
}

export class RequestRefused extends Schema.TaggedError<RequestRefused>()(
  "RequestRefused",
  { reason: SaidReason, said: Schema.optionalKey(SaidSpec) }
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
      "not_set_up",
      "site",
      "key",
      "busy",
      "service",
      "store",
      "kept_elsewhere",
    ]),
    reason: SaidReason,
    said: Schema.optionalKey(SaidSpec),
  }
) {
  override get message() {
    return this.reason;
  }
}

export class NameTaken extends Schema.TaggedError<NameTaken>()("NameTaken", {
  account: Schema.String,
  // One connect gives to new accounts by itself, whether or not an account has it now.
  own: Schema.optionalKey(Schema.Literal(true)),
  service: Schema.String,
}) {
  override get message() {
    if (this.own === true) {
      return `Connect gives names such as ${this.account} to new accounts by itself. Choose another one.`;
    }
    return `A ${this.service} account is already called ${this.account}.`;
  }
}

export class ServiceRejected extends Schema.TaggedError<ServiceRejected>()(
  "ServiceRejected",
  { reason: SaidReason, said: Schema.optionalKey(SaidSpec) }
) {
  override get message() {
    return `The service was not registered: ${this.reason}`;
  }
}

const AccountRef = Schema.Struct({
  account: Schema.optionalKey(AccountLabel),
  service: ServiceId,
});

/** An account by the id connect made for it, in place of its name: a name can come to mean another. */
const AccountById = Schema.Struct({
  account_id: Schema.String.check(
    Schema.isPattern(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u)
  ).annotate({
    description:
      "The account's own id, as connect::accounts::get answers it: a UUID in lower case.",
  }),
});

/**
 * One account and the one host its request may reach, for a caller that has already decided on both.
 * A service worker passes it on as `account` in the kit's calls.
 */
export const ExactAccount = Schema.Struct({
  ...AccountById.fields,
  follow_redirects: Schema.Literal(false).annotate({
    description: "Always false: a redirect is a refusal, never followed.",
  }),
  host: Schema.String.check(
    Schema.isMaxLength(260),
    Schema.isPattern(
      /^[a-z\d](?:[a-z\d-]*[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]*[a-z\d])?)*(?::(?!443$)[1-9]\d{0,4})?$/u
    )
  ).annotate({
    description:
      "The host the request goes to, such as gitlab.example.com, in lower case, with :port only when it is not the scheme's own.",
  }),
});
export type ExactAccount = typeof ExactAccount.Type;

/**
 * A request for an exact account that was not sent, or whose answer was a redirect. One failure
 * with nothing in it, whatever the reason: no such account, another host, a sign-in that is not
 * provably the account's, one that needs a person.
 */
export class ExactAccountRefused extends Schema.TaggedError<ExactAccountRefused>()(
  "ExactAccountRefused",
  {}
) {}

/**
 * connect cannot say whether an account is there: a record that may be of its suite cannot be read, or
 * two carry one id. Never to be taken for an account that is gone.
 */
export class AccountsUnreadable extends Schema.TaggedError<AccountsUnreadable>()(
  "AccountsUnreadable",
  {}
) {}

export const listLimits = defineFunction({
  callers: "app",
  description:
    "Recent rate refusals and cached service limits for the Connections page. All times are Unix milliseconds.",
  id: "connect::limits",
  input: Schema.Struct({}),
  internal: true,
  observable: false,
  output: Schema.Struct({
    accounts: Schema.Array(
      Schema.Struct({
        suite: ServiceId,
        service: ServiceId,
        account: AccountLabel,
        refused_at: Schema.optionalKey(Schema.Int),
        retry_at: Schema.optionalKey(Schema.Int),
        readings: Schema.Array(LimitReading),
      })
    ),
    daily: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          configuration_id: Schema.NonEmptyString,
          observed_at: Schema.Int,
          resets_at: Schema.Int,
          counts: Schema.Array(
            Schema.Struct({
              functions: Schema.String,
              services: Schema.Array(ServiceId),
              limit: Schema.Int,
              used: Schema.NullOr(Schema.Int),
            })
          ),
        })
      ).annotate({
        description:
          "Daily agent calls shared across accounts. Null if the guard could not answer. An individual unreadable count is null.",
      })
    ),
    low_percent: Schema.Int.annotate({
      description: "The share left, in percent, from which on it is little.",
    }),
    services: Schema.Array(
      Schema.Struct({
        service: ServiceId,
        published: Schema.NullOr(Schema.String).annotate({
          description:
            "The limit it publishes without ever saying what is left, or null when it publishes none.",
        }),
      })
    ).annotate({
      description:
        "The services whose answers never say what is left of a limit.",
    }),
  }),
  readOnly: true,
  visibility: ["app"],
});

export const limitsChanged = defineFunction({
  description:
    "Refresh cached limits on the Connections page. Carries no account or request data.",
  id: "connect::limits::on-changed",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({}),
  private: true,
});

export const listSiteIcons = defineFunction({
  callers: "app",
  description:
    "Lists saved PNG site icons for the Connections page where no logo is available.",
  id: "connect::site-icons::list",
  observable: false,
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({
    icons: Schema.Array(
      Schema.Struct({ service: ServiceId, png_base64: Schema.String })
    ),
  }),
  readOnly: true,
  visibility: ["app"],
});

// Registration returns before the image arrives. An open page needs another read then.
export const siteIconsChanged = defineFunction({
  description: "Tells the Connections page a site icon is ready.",
  id: "connect::site-icons::on-changed",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({}),
  private: true,
});

// Check the id in the handler so even a malformed id gets a refusal in connect's words.
// Stored descriptions, declarations and the rest of the contract still require ServiceId.
const ProposedId = Schema.String.annotate({
  description:
    "1 to 32 lowercase letters, digits and dashes, starting with a letter or digit.",
});

/** The page watches registrations by id. It needs no schema for registering a service. */
export const serviceRegistration = {
  id: "connect::services::register",
} as const;

export const registerService = defineFunction({
  title: "Register a service",
  callerBound: true,
  description:
    "Registers or updates a service: how people sign in to it and where its API lives, or, with auth.type worker_steps, that the registering worker signs its accounts in itself, step by step, and keeps their sessions. Service workers call it when they start. Not for agents.",
  error: ServiceRejected,
  id: serviceRegistration.id,
  // Service workers call it as they start; agents are denied it.
  onBehalf: "nobody_else",
  input: Schema.Union([
    Schema.Struct({ ...Service.fields, id: ProposedId }),
    Schema.Struct({ ...StepsDescription.fields, id: ProposedId }),
  ]),
  output: Schema.Struct({ service: ServiceId, sign_in_url: Schema.String }),
});

/** A consent to replace one declared copy's key: an id nobody can guess, usable once. */
export const ConsentId = Schema.String.check(
  Schema.isMinLength(16),
  Schema.isMaxLength(64)
);

export const replaceConsent = defineFunction({
  callers: "app",
  description:
    "For connect's own page: a consent to replace the key kept, by someone other than connect, where one declared copy goes, for the service and the account (the default when none is named). Usable once, within five minutes, by the paste or sign-in that presents it, for that copy's name alone. Answers only its id, never the name.",
  error: Schema.Union([UnknownService, SignInFailed]),
  id: "connect::accounts::replace-consent",
  keeps:
    "It deletes nothing: it keeps a consent for five minutes, and the paste that uses it replaces the key.",
  input: Schema.Struct({
    account: Schema.optionalKey(AccountLabel),
    service: ServiceId,
  }),
  internal: true,
  // Keeps a consent in memory for the person's own copy; it reaches nobody.
  onBehalf: "nobody_else",
  output: Schema.Struct({ consent: ConsentId }),
});

/**
 * One service whoever runs the engine declares in CONNECT_DESCRIPTIONS_FILE, for a worker that does
 * not register with connect itself (a stock worker, or a credential no worker reads): the worker it
 * belongs to, the description connect::services::register would take, and where a copy of its
 * credential is kept.
 */
export const DeclaredEntry = Schema.Struct({
  owner: Schema.String.check(Schema.isMinLength(1)).annotate({
    description:
      "The worker it belongs to, by the name the engine knows it under, such as slack.",
  }),
  version: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1)).annotate({
      description:
        "The version the owner reports when it connects: it counts as running only at that version, when the engine says one.",
    })
  ),
  description: Service,
  store_as: Schema.optionalKey(StoreAs),
  deliver_on_allow: Schema.optionalKey(
    DeliverOnAllow.annotate({
      description:
        "Where a copy goes once the person allows it on the Allow page, for that account and that reader alone; nothing is copied before. Never with store_as or the description's deliver.",
    })
  ),
  value: Schema.optionalKey(
    Schema.Struct({
      prefix: Schema.optionalKey(
        Schema.String.check(
          Schema.isMinLength(1),
          Schema.isMaxLength(64),
          Schema.isPattern(/^[\u0021-\u007E]+$/u)
        ).annotate({
          description:
            "What every key pasted for it begins with, as the service documents it.",
        })
      ),
      characters: Schema.optionalKey(
        Schema.Literals(["alphanumeric", "alphanumeric_dash", "hex"]).annotate({
          description:
            "What the rest of it holds: letters and digits; those with - and _; or hex digits.",
        })
      ),
    }).annotate({
      description:
        "The shape a key pasted for it must have; one that does not is refused before anything is kept. It catches a wrong paste, never a caller that means it.",
    })
  ),
  kind: Schema.optionalKey(
    Schema.Literals(["key", "one_time"]).annotate({
      description:
        "key (the default): an account connect keeps and checks, with a copy. one_time: a key its owner uses once, such as an auth key: only the copy is kept, never checked.",
    })
  ),
  acts_as: Schema.optionalKey(
    Schema.Struct({
      read: Schema.String.check(Schema.isMaxLength(200)).annotate({
        description:
          "A function of the owner's own that takes no input, changes nothing and says who the owner acts as with the copies it reads, such as slack::config-status.",
      }),
      people: Schema.String.check(Schema.isMaxLength(200)).annotate({
        description:
          "Where its answer has the ids of those people, as the description's identity has them: field names joined by dots, * for each element of a list, such as workspaces.*.user.user_id. An element without one acts as nobody.",
      }),
    }).annotate({
      description:
        "How connect tells whether the owner uses the copies: an account whose id is not among them is shown as not in use, though the service takes its sign-in. Only with an identity and a copy the owner reads.",
    })
  ),
  takes_kept: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "A key already kept under the copy's name, put there before its row could take one, is connected by itself, so nobody pastes it again: its account then works as one whose key was pasted, and removing it deletes the key. Only for a key with one copy name (store_as, no {ACCOUNT} or {PLACE}) and a way to tell it is one of this service's: a stated value, an identity or an api.check. Without it such a key is left alone and the row says that one is there.",
    })
  ),
  logo: Schema.optionalKey(
    Schema.Unknown.annotate({
      description:
        "Whose logo its row wears: a key service-logos knows exactly, such as cloudflare or tailscale; without it, the row's own id. Anything else, a key it does not know or a value that is not text, is left out, never refused, and the row wears its own id's logo.",
    })
  ),
  setup_only: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "It is set up on the server and never on the Connections page, which leaves it out.",
    })
  ),
});
export type DeclaredEntry = typeof DeclaredEntry.Type;

/** Why connect did not take a declared entry. */
export const DeclaredReason = Schema.Literals([
  "entry_unreadable",
  "id_twice",
  "description_refused",
  "store_as_and_deliver",
  "store_as_name",
  "store_as_auth",
  "readers_not_owner",
  "deliver_not_owner",
  "one_time_not_key",
  "one_time_without_store_as",
  "one_time_identity",
  "one_time_per_account",
  "takes_kept_unfit",
  "acts_as_not_owner",
  "acts_as_path",
  "acts_as_without_identity",
  "acts_as_without_copy",
  "on_allow_reader_not_owner",
  "on_allow_with_copy",
  "on_allow_one_time",
  "address_not_public",
  "address_chosen_later",
  "name_reserved",
  "name_overlaps",
  "name_delivered",
  "delivery_elsewhere",
  "file_unreadable",
  "suite_shared",
  "not_registered_yet",
  "mcp_client_owner",
  "github_cli_address",
  "client_metadata_url_invalid",
  "mcp_scopes_invalid",
]);
export type DeclaredReason = typeof DeclaredReason.Type;

export const declaredStatus = defineFunction({
  description:
    "Where each service declared in CONNECT_DESCRIPTIONS_FILE stands: its id, its owner, whether connect took it (or why not, as a code), and whether its owner runs now. Never a secret's name or the description. For whoever runs the engine; not for agents.",
  id: "connect::declared::status",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({
    file: Schema.Literals(["unset", "read", "unreadable"]).annotate({
      description:
        "unset: CONNECT_DESCRIPTIONS_FILE names no file. read: read at start. unreadable: named, but not JSON of { services: [...] }, so nothing is declared.",
    }),
    services: Schema.Array(
      Schema.Struct({
        id: Schema.NullOr(Schema.String).annotate({
          description: "The service's id; null for an entry that has none.",
        }),
        owner: Schema.NullOr(Schema.String),
        outcome: Schema.Literals(["accepted", "refused"]),
        reason: Schema.optionalKey(DeclaredReason),
        phrase: Schema.optionalKey(
          Schema.String.annotate({
            description:
              "For description_refused: the id of connect's phrase that says why, such as services.unsafe-address.",
          })
        ),
        leftover_copies: Schema.optionalKey(
          Schema.Int.annotate({
            description:
              "How many copies are still kept under a name the declaration moved them away from, which connect could not delete yet and tries again at every check. Never their names.",
          })
        ),
        owner_running: Schema.Literals(["yes", "no", "unknown"]),
        deliver: Schema.optionalKey(
          Schema.Literal("on_allow").annotate({
            description:
              "The entry keeps its copy only once the person allows it on the Allow page (deliver_on_allow), so this connect understands that field.",
          })
        ),
        worker_refused: Schema.optionalKey(
          Schema.Literal(true).annotate({
            description:
              "A worker registered this id, before the declaration or since: the declaration won and the worker's registration was refused.",
          })
        ),
        suite_refused: Schema.optionalKey(
          Schema.Array(Schema.String).annotate({
            description:
              "The ids of services workers registered into this declaration's suite since connect started, each refused because this declaration closes the suite.",
          })
        ),
      })
    ),
  }),
  readOnly: true,
});

/** A description connect keeps, because removing it would let any worker take its id. */
export class ServiceKept extends Schema.TaggedError<ServiceKept>()(
  "ServiceKept",
  { reason: SaidReason, said: Schema.optionalKey(SaidSpec) }
) {
  override get message() {
    return `The service was not removed: ${this.reason}`;
  }
}

export const removeService = defineFunction({
  title: "Forget a service nobody offers",
  callerBound: true,
  description:
    "Forgets a registered service's description, to clear one no worker serves any more. The id stays with the worker it belongs to, which may register it again; accounts stay, and what it delivered is taken back. An id with no stored owner whose suite has accounts is kept (ServiceKept) until its worker has registered it; a pin does not count. Only connect's page and the service's own worker may (NotOwner for any other caller); not for agents.",
  error: Schema.Union([UnknownService, ServiceKept, NotOwner]),
  id: "connect::services::remove",
  keeps: "Its accounts stay, and the worker it belongs to registers it again.",
  onBehalf: "nobody_else",
  input: Schema.Struct({ service: ServiceId }),
  output: Schema.Struct({ service: ServiceId }),
});

/** How long an installed worker's stock availability check can be reused. */
export const STOCK_STATUS_TTL_MS = 30_000;
export const STOCK_READ_TIMEOUT_MS = 3000;

/** For a person who asks for a check. Any other list tells what connect knows. */
const Fresh = Schema.optionalKey(
  Schema.Boolean.annotate({
    description:
      "For connect's own page: true waits for the workers' own answers, some seconds at most. Left out, the list tells their last ones at once, and the page is told to read again when another comes.",
  })
);

// A worker's answer arrives after the list that asked for it.
export const connectionsChanged = defineFunction({
  description:
    "Tells the Connections page that a worker said something else of its own key, or that a round of checks is over.",
  id: "connect::connections::on-changed",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({}),
  private: true,
});

/**
 * Connection needs come from each worker's declaration or a built-in description for a known
 * stock worker. A failed availability check leaves the row in place.
 */
export const listConnections = defineFunction({
  callers: "app",
  description:
    "What each installed worker needs to be connected: an account through connect, a sign-in by hand, a key of its own, or nothing; and the command-line tools that use a connected account. For connect's Connections page.",
  id: "connect::connections::list",
  input: Schema.Struct({ fresh: Fresh }),
  internal: true,
  output: Schema.Struct({
    tools: Schema.optionalKey(
      Schema.Array(ToolInUse).annotate({
        description:
          "The command-line tools that use a connected account, as the workers in CONNECT_SENDERS that run them say (connect/worker-tools). Missing when none does.",
      })
    ),
    workers: Schema.Array(
      Schema.Struct({
        limits_page: ConnectionDeclaration.fields.limits_page,
        name: ConnectionDeclaration.fields.name,
        needs: ConnectionDeclaration.fields.needs,
        settings: ConnectionDeclaration.fields.settings,
        status: Schema.optionalKey(
          Schema.Struct({
            state: Schema.Literals([
              "working",
              "needs_attention",
              "cant_check",
            ]),
            checking: Schema.optionalKey(
              Schema.Literal(true).annotate({
                description:
                  "Its worker has not said yet, beside cant_check. The page is told to read again once it has.",
              })
            ),
            down: Schema.optionalKey(
              Schema.Literal("own_server").annotate({
                description:
                  "own_server when what does not answer is a server the person runs, so nothing at the service itself would help.",
              })
            ),
            said: Schema.optionalKey(
              Schema.String.annotate({
                description:
                  "A brief explanation in Connect's words, never a service message.",
              })
            ),
          })
        ),
        worker: Schema.String.annotate({ description: "The worker's name." }),
      })
    ),
  }),
  readOnly: true,
  visibility: ["app"],
});

export const listServices = defineFunction({
  title: "List services",
  callerBound: {
    no: "Only connect's own page is also told of refused registrations and of what works without an account; everyone else gets the same services.",
  },
  description:
    "Lists services with their sign-in links and accounts. Stored descriptions no running worker offers appear separately in unserved.",
  id: "connect::services::list",
  input: Schema.Struct({
    delivery: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Set it to false to leave out what the secret store says: saved keys, and of a declared service's copies all but whose they are. Connect then asks the secret store nothing for the list, which suits a caller that asks often.",
      })
    ),
    fresh: Fresh,
  }),
  output: Schema.Struct({
    refused_registrations: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          count: Schema.Int.annotate({
            description:
              "Refusals for this registration, including excess new ids counted on the worker's newest row.",
          }),
          last_at: Schema.String.annotate({
            description: "When connect last refused it, in ISO 8601 UTC.",
          }),
          said: Schema.String.annotate({
            description: "Why connect refused it, in connect's own words.",
          }),
          said_id: Schema.String.annotate({
            description: "The id of the phrase connect used for this refusal.",
          }),
          service: Schema.optionalKey(
            ServiceId.annotate({
              description:
                "The proposed service id, omitted for an invalid id.",
            })
          ),
          worker: Schema.String.annotate({
            description:
              "The registering worker's name on the engine, or ‘a worker’ if it is missing, invalid or longer than 64 characters.",
          }),
        })
      ).annotate({
        description:
          "For the app only. The last refusal per worker and service in the past 24 hours, omitted when empty.",
      })
    ),
    services: Schema.Array(
      Schema.Struct({
        accounts: Schema.Array(AccountLabel).annotate({
          description: "The accounts this service is turned on for.",
        }),
        connecting: Schema.optionalKey(
          Schema.Struct({
            ...connectingShown,
            app_from: Schema.optionalKey(AppFromShown),
          }).annotate({
            description:
              "What the Connections page tells a person about connecting it; part_of only when both services are one worker's.",
          })
        ),
        without: Schema.optionalKey(
          Schema.Struct({
            has: Without.fields.has,
            state: Schema.Literals(["working", "not_working", "cant_check"]),
            checking: Schema.optionalKey(
              Schema.Literal(true).annotate({
                description:
                  "Its worker has not said yet, beside cant_check. The page is told to read again once it has.",
              })
            ),
          }).annotate({
            description:
              "For the app only. What of the service works without an account, and whether it does now; cant_check when its worker did not say in time.",
          })
        ),
        vendor_reads: Schema.optionalKey(VendorReads),
        vendor_sites: Schema.optionalKey(VendorSites),
        vendor_host: Schema.optionalKey(
          Schema.String.annotate({
            description:
              "The registered public product hostname when one host covers the whole product. Scoped or multiple sites use vendor_sites.",
          })
        ),
        id: ServiceId,
        fields: Schema.optionalKey(
          Schema.Array(KeyField).annotate({
            description:
              "For a key service: the plain fields the page asks for beside the key.",
          })
        ),
        key_labels: Schema.optionalKey(
          Schema.Struct({
            user: Schema.String,
            key: Schema.String,
          }).annotate({
            description:
              "Labels for the two inputs to link-new-key when a client gets its own tokens. The client ID (user) is required on first link alongside the client secret (key). Omitted for ordinary keys.",
          })
        ),
        key_user: Schema.optionalKey(
          Schema.String.annotate({
            description:
              "For a key sent as basic auth: the label of the user it goes with, link-new-key's user, which the page asks for beside the key.",
          })
        ),
        saved_key: Schema.optionalKey(
          Schema.Literal(true).annotate({
            description:
              "A key a person saved for it on the page and never connected: the page offers to connect it in one step.",
          })
        ),
        saved_key_unusable: Schema.optionalKey(
          Schema.Literal(true).annotate({
            description:
              "A key a person saved on the page before connect kept keys, which connect will not send for this service: it is at an address a person gives, or the name could be another service's. The page asks for the key again.",
          })
        ),
        read_by_owner: Schema.optionalKey(
          Schema.String.annotate({
            description:
              "For a key its service's own worker reads itself, or a client whose tokens only that worker gets: that worker, which the Accounts page names on the account.",
          })
        ),
        name: Schema.String,
        ...serviceDetails,
        accounts_in: Schema.optionalKey(
          Schema.Array(ServiceId).annotate({
            description:
              "Other services whose accounts its functions use too, beside those in accounts. No account in accounts does not mean it has none: connect::accounts::list with this service answers all of them.",
          })
        ),
        asks_before_off: Schema.optionalKey(
          Schema.Literal(true).annotate({
            description:
              "Something may be planned with it that turning it off ends: the page asks connect::accounts::removal-costs with turning_off before it is turned off.",
          })
        ),
        apart: Schema.optionalKey(
          Schema.Struct({
            because: Schema.String,
            ended: Schema.optionalKey(
              Schema.String.annotate({
                description:
                  "Only for one that belongs to an account of that suite and goes with it: it has no row of its own, and this is what the account's row says once it has ended.",
              })
            ),
            with: ServiceId,
          }).annotate({
            description:
              "Its suite is kept apart from another whose OAuth app it signs in through: that suite, and why the provider is asked for it on a page of its own. One press signs in to both.",
          })
        ),
        agent_tools: Schema.optionalKey(
          Schema.Literal(true).annotate({
            description:
              "A sign-in for agents covers its tools: turning it on asks for agents too on an account that has that sign-in. For the page, where whoever runs the engine switched it on.",
          })
        ),
        sends_to: Schema.optionalKey(
          Schema.String.annotate({
            description:
              "For an OAuth service of a suite: a host outside the provider's own domains the account's token would be sent to. The page does not tick such a service by itself.",
          })
        ),
        added_by: Schema.optionalKey(
          Schema.Struct({
            could_use: Schema.optionalKey(
              Schema.String.annotate({
                description:
                  "The one other service of the suite it could use as the person, by name. Missing when it could use more of the account than that.",
              })
            ),
            worker: Schema.optionalKey(
              Schema.String.annotate({
                description:
                  "That worker. Missing when connect does not know it, or its name is no plain worker's name.",
              })
            ),
          }).annotate({
            description:
              "For an OAuth service in a suite that is not its worker's: who added it, and what it could use as the person. The page does not tick such a service by itself.",
          })
        ),
        also_sent_by: Schema.optionalKey(
          Schema.Array(Schema.String).annotate({
            description:
              "The workers besides its own that whoever runs the engine lets send requests as its accounts (CONNECT_SENDERS). Missing when there are none.",
          })
        ),
        owner: Schema.optionalKey(
          Schema.String.annotate({
            description:
              "The worker that registered it: a suite's row takes its forms and links from its own worker's services.",
          })
        ),
        acts_as_person: Schema.optionalKey(
          Schema.Struct({ deletes_repositories: Schema.Boolean }).annotate({
            description:
              "The sign-in lets iii act as the person everywhere on the service (GitHub signed in to with gh), and whether that includes deleting repositories. Connections says so on the row before the person approves it.",
          })
        ),
        removal_ends_sign_in: Schema.optionalKey(
          Schema.Literal(true).annotate({
            description:
              "Removing an account also ends its sign-in at the provider (GitHub signed in to with gh), so nothing that got it from here can use it any more.",
          })
        ),
        sign_in_by_code: Schema.optionalKey(
          Schema.Literal(true).annotate({
            description:
              "The person approves this sign-in with a code on the provider's site. Connections shows the code on the row (connect::accounts::code-sign-in) and opens no page of connect's.",
          })
        ),
        sign_in_url: Schema.String,
        sign_in_with: Schema.optionalKey(
          Schema.String.annotate({
            description:
              "For a sign-in as a device of another company's account: whose, such as Amazon. The page's button says Sign in with Amazon.",
          })
        ),
        site: Schema.optionalKey(
          Schema.String.annotate({
            description:
              "For a service whose address is each account's own: what the page asks a person for when connecting one, such as Your Zendesk subdomain.",
          })
        ),
        site_kind: Schema.optionalKey(
          Schema.Literals(["label", "host"]).annotate({
            description:
              "Whether the site is one part of a host name (label) or a whole host name (host).",
          })
        ),
        site_example: Schema.optionalKey(
          Schema.String.annotate({
            description: "An example of what to enter for this site's address.",
          })
        ),
        site_options: Schema.optionalKey(
          SiteOptions.annotate({
            description:
              "The known values of this site, for the page to offer as a list.",
          })
        ),
        site_region: Schema.optionalKey(
          Schema.String.annotate({
            description:
              "For an Identity Center sign-in: what the page asks a person for beside the site, such as Identity Center region.",
          })
        ),
        inputs: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              does: Schema.optionalKey(
                Schema.Array(Schema.String).annotate({
                  description:
                    "What the requests that carry it do, where the description says, such as create a user.",
                })
              ),
              called: ServiceInput.fields.called,
              for_whom: Schema.optionalKey(Schema.Boolean),
              kind: ServiceInput.fields.kind,
              label: Schema.String,
              name: Schema.String,
              needed: ServiceInput.fields.needed,
              once: Schema.optionalKey(Schema.Boolean),
              purpose: ServiceInput.fields.purpose,
            })
          ).annotate({
            description:
              "Secrets of the person's its requests may carry, each given per account on the Connections page.",
          })
        ),
        suite: ServiceId.annotate({
          description:
            "The sign-in it shares; accounts belong to the suite. The service's own id when it shares none.",
        }),
        next_account: Schema.optionalKey(
          AccountLabel.annotate({
            description:
              "For connect's own page: the name to give another account of the sign-in when nobody named it. Left out while it is the first of main, main-2 and so on that no listed account has.",
          })
        ),
        declared: Schema.optionalKey(
          Schema.Struct({
            owner: Schema.Literals([
              "running",
              "not_running",
              "unknown",
            ]).annotate({
              description:
                "Whether the worker it belongs to runs now; unknown when the engine could not say.",
            }),
            kind: Schema.Literals(["key", "one_time"]),
            readers: Schema.Literals(["owner", "none", "no_copy"]).annotate({
              description:
                "Who reads the copy connect keeps: its owner, nobody in iii, or no copy is kept.",
            }),
            kept_elsewhere: Schema.optionalKey(
              Schema.Literal(true).annotate({
                description:
                  "A secret connect did not write is kept where the copy goes: a paste replaces it only when it says replace.",
              })
            ),
            kept_unreadable: Schema.optionalKey(
              Schema.Literal(true).annotate({
                description:
                  "A secret connect may not read is kept where the copy's one name goes, connect's own copy written over included: connect cannot tell what it holds, so it never writes or deletes it, and every paste is refused until whoever runs the server removes it.",
              })
            ),
            kept_unlike: Schema.optionalKey(
              Schema.Literal(true).annotate({
                description:
                  "For a one_time key, with kept_elsewhere: what is kept there does not have the shape the declaration states for this key, so it is not given. Nothing else is said of it.",
              })
            ),
            kept_unknown: Schema.optionalKey(
              Schema.Literal(true).annotate({
                description:
                  "The store could not say what is kept where the copy's one name goes (a timeout, a backend away): a paste is tried as usual.",
              })
            ),
            held: Schema.optionalKey(
              Schema.Literal(true).annotate({
                description:
                  "Declared, but connect cannot keep it current now: its entry was refused, or the file did not read. Its accounts and copies stay as they were.",
              })
            ),
            kept_elsewhere_accounts: Schema.optionalKey(
              Schema.Array(AccountLabel).annotate({
                description:
                  "The accounts whose copy waits on a key connect did not write, kept where it goes: they are connected, but nothing uses them yet. Signing one in again with replace writes the copy.",
              })
            ),
            kept_unreadable_accounts: Schema.optionalKey(
              Schema.Array(AccountLabel).annotate({
                description:
                  "The accounts whose sign-in connect refuses, since a key it did not write is kept where their own copy goes and a sign-in with a code cannot say replace. Whoever runs the server removes that key first.",
              })
            ),
            sign_in_again_accounts: Schema.optionalKey(
              Schema.Array(AccountLabel).annotate({
                description:
                  "The accounts whose sign-in or key did not begin on connect's page in the console, so connect writes no copy of them: each needs signing in again from that page.",
              })
            ),
            sign_in_to_switch_accounts: Schema.optionalKey(
              Schema.Array(AccountLabel).annotate({
                description:
                  "With one_copy: the names of the accounts beside the default that connect may not copy from, since their sign-in or key did not begin on connect's page in the console and nothing else allows it. Making one the default moves no copy to it until it is signed in again from that page.",
              })
            ),
            review_unknown_accounts: Schema.optionalKey(
              Schema.Array(AccountLabel).annotate({
                description:
                  "Accounts whose existing approval Connect could not check right now. Their copies may still be in use.",
              })
            ),
            review_accounts: Schema.optionalKey(
              Schema.Array(
                Schema.Struct({
                  account: AccountLabel,
                  url: Schema.optionalKey(
                    Schema.String.annotate({
                      description:
                        "The Allow page for exactly this account, on connect's tailnet address. Missing when connect has none: allowing is possible only from the tailnet.",
                    })
                  ),
                })
              ).annotate({
                description:
                  "For a copy kept only once the person allows it: the accounts whose copy waits on that allow. Nothing of theirs is copied until then.",
              })
            ),
            given_at: Schema.optionalKey(
              Schema.String.annotate({
                description:
                  "For a one_time key: when it was given, while the copy is still what connect wrote.",
              })
            ),
            on_allow: Schema.optionalKey(
              Schema.Literal(true).annotate({
                description:
                  "Its copy is kept only once the person allows it for one account, on the Allow page. Where the copy has one name (one_copy), choosing another account takes it away at once, and each choice needs a new Allow. Copies kept per account stay.",
              })
            ),
            kept_for: Schema.optionalKey(
              AccountLabel.annotate({
                description:
                  "With one_copy: the account connect last recorded a copy for, by the name it has now. The copy itself may be unfinished, written over or waiting for the person's allow again. Missing while none is recorded.",
              })
            ),
            copy_account: Schema.optionalKey(
              AccountLabel.annotate({
                description:
                  "The label of the one account a fixed name is kept for, when the declaration names it. No other account is written there.",
              })
            ),
            one_copy: Schema.optionalKey(
              Schema.Literal(true).annotate({
                description:
                  "One fixed name holds the suite's default account. Choose another default to switch the copy.",
              })
            ),
            logo: Schema.optionalKey(
              Schema.String.annotate({
                description:
                  "The service id whose logo the row wears, as the declaration names it; only one service-logos knows.",
              })
            ),
            setup_only: Schema.optionalKey(
              Schema.Literal(true).annotate({
                description:
                  "It is set up on the server alone: the Connections page leaves it out.",
              })
            ),
          }).annotate({
            description:
              "For a service whoever runs the engine declared: how its row is drawn. It never names a worker or a secret.",
          })
        ),
        suite_name: Schema.String.annotate({
          description:
            "What people call that sign-in, such as Google. The service's own name when it shares none.",
        }),
        check_costs: Schema.optionalKey(
          Schema.String.annotate({
            description:
              "What one check of an account costs its person, in the service's words (about a tenth of a US cent): the page says so before a key is given. Absent where a check is free, or there is none.",
          })
        ),
        shown_by_use: Schema.optionalKey(
          Schema.Literal(true).annotate({
            description:
              "A request a worker sends with one of its keys shows that the key works (api.key_check), so an account nothing checks becomes connected by being used.",
          })
        ),
        takes: Schema.Literals([
          "sign_in",
          "key",
          "mcp",
          "mcp_client",
          "web",
        ]).annotate({
          description:
            "sign_in: a person signs in through the link. key: a person picks an API key from the secret store on the page, or connect::accounts::link names one. mcp: an MCP server iii's mcp-client signs in to; the link starts that sign-in. mcp_client: an MCP server whose accounts are entries mcp-client keeps for connect, added and signed in on the page (connect::mcp-accounts::*). web: the site's own pages, signed in by web-sessions; the link starts that sign-in in iii's Browser app.",
        }),
      })
    ),
    unserved: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          id: ServiceId,
          name: Schema.String,
          suite: ServiceId,
          suite_name: Schema.String,
        })
      ).annotate({
        description:
          "Stored descriptions no running worker offers. These have no sign-in link and can be removed on the Connections page.",
      })
    ),
    warning: Schema.optionalKey(
      Schema.Struct({
        code: Schema.Literals([
          "http_exposed",
          "self_fetch",
          "self_fetch_unknown",
        ]),
        reason: Schema.String,
      }).annotate({
        description:
          "Why connect's pages cannot trust who is asking now, when they cannot: http_exposed, the http worker answers at this machine's own addresses as well as on loopback; self_fetch, iii's web worker can fetch this engine's own address while deliveries are on or somebody may make a coding agent's key; self_fetch_unknown, connect could not tell. Nothing is handed to another worker and no coding agent's key is made while any of them holds.",
      })
    ),
  }),
  readOnly: true,
});

/** A website sign-in that waits for the person in a tab of iii's browser. */
export const OpenSignIn = Schema.Struct({
  first: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "This sign-in made the account, which never had a session: connect::accounts::web-cancel ends both, and nothing is lost. Without it, that ends the sign-in alone and the account stays.",
    })
  ),
  id: Schema.optionalKey(
    Schema.String.annotate({
      description: "Which sign-in it is, for connect::accounts::web-cancel.",
    })
  ),
  tab: Schema.optionalKey(
    Schema.String.annotate({
      description: "The tab in iii's browser, for the page to open it.",
    })
  ),
  until: Schema.optionalKey(
    Schema.String.annotate({ description: "When it stops waiting." })
  ),
});

/** A website sign-in the site could not confirm, kept until it can be. */
export const KeptSignIn = Schema.Struct({
  checking: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "It is being checked now. The list is read again when that ends, whatever comes of it.",
    })
  ),
  since: Schema.String.annotate({
    description: "When the person signed in.",
  }),
});

/** What agents do on an account of a suite whose services have tools of their own for them. */
export const AgentsWayFields = Schema.Struct({
  agents_after_untick: Schema.Literals(["by_date", "api", "refuse"]).annotate({
    description:
      "What agents do with a service once the person has turned its tools off for the account: api goes on with the service's API, refuse stops them, and by_date is api until 31 January 2027 and refuse from then on.",
  }),
  agents_use: Schema.Literals(["api", "tools"]).annotate({
    description:
      "Choose the API or the service's own tools with a separate sign-in for agents.",
  }),
  without_tool: Schema.Literals(["undecided", "api", "refuse"]).annotate({
    description:
      "On tools, what agents do with a function the service has no tool for: api goes to the service's API, refuse refuses it. undecided is as api, and says that nobody has chosen.",
  }),
});

/** A change that lets agents use the API more than before, which the person has not seen yet. */
export const WentBack = Schema.Struct({
  agents_after_untick: AgentsWayFields.fields.agents_after_untick,
  at: Schema.NonEmptyString,
  by: Schema.NonEmptyString,
  what: Schema.Array(
    Schema.Literals([
      "agents_use",
      "agents_after_untick",
      "without_tool",
      "tools_off",
    ])
  )
    .check(Schema.isMinLength(1))
    .annotate({
      description:
        "All that changed: each of the three choices that became freer, or that the tools were turned off for the account while its agents may go on without them. The two choices beside it are as they were before.",
    }),
  without_tool: AgentsWayFields.fields.without_tool,
});

export const MAX_WENT_BACK = 20;

/** The account's saved choice and its unseen changes, oldest first. */
export const KeptAgentsWay = Schema.Struct({
  ...AgentsWayFields.fields,
  account_id: Schema.NonEmptyString,
  chosen_at: Schema.String,
  connected_at: Schema.String.annotate({
    description:
      "When the account was connected, to find it again should it have lost its id.",
  }),
  identity: Schema.Struct({ id: Schema.String, name: Schema.String }).annotate({
    description:
      "Whose account it is, so that it is never taken for another person's.",
  }),
  off_listed: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description:
        "Which turning off of the tools stands in went_back. Until the latest one does, it opens nothing.",
    })
  ),
  suite: Schema.NonEmptyString,
  went_back: Schema.optionalKey(
    Schema.Array(WentBack).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MAX_WENT_BACK)
    )
  ),
  older: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
});
export type KeptAgentsWay = typeof KeptAgentsWay.Type;

/** What the page is told of it. */
const ShownAgentsWay = Schema.Struct(
  Struct.omit(KeptAgentsWay.fields, ["connected_at", "identity", "off_listed"])
);

/** An account in a list, with whether the suite's fixed-name copies hold its credential. */
const ServiceAccountRow = Schema.Struct({
  ...Account.fields,
  account_id: AccountWithId.fields.account_id,
  agents_tools: Schema.optionalKey(
    Schema.Struct({
      ready: Schema.Boolean,
      switched_off: Schema.optionalKey(Schema.Literal(true)),
      api_until: Schema.optionalKey(Schema.String),
    }).annotate({
      description:
        "Whether the sign-in for agents is ready and, after unticking tools, when the ordinary sign-in stops working for agents.",
    })
  ),
  agents_way: Schema.optionalKey(
    Schema.Union([ShownAgentsWay, Schema.Literal("unknown")]).annotate({
      description:
        "How agents use the account and any changes towards the API still to review. Unknown while the choice cannot be read.",
    })
  ),
  also_for: Schema.optionalKey(
    Schema.Array(ServiceId).annotate({
      description:
        "Services of other suites whose functions use this account too, beside those in services: an Atlassian API token's are jira, confluence and jira-service-management. Name it in their account as in any other.",
    })
  ),
  app_account: Schema.optionalKey(
    AccountLabel.annotate({
      description:
        "For connect's own page: the app account this website account was signed in for. Both are one account to a person. Left out when no link says so, never taken from a name.",
    })
  ),
  signing_in: Schema.optionalKey(
    OpenSignIn.annotate({
      description:
        "For connect's own page: a website sign-in of this account is open and waits for the person to say they are signed in.",
    })
  ),
  kept_sign_in: Schema.optionalKey(
    KeptSignIn.annotate({
      description:
        "For connect's own page: a website sign-in the site could not confirm is kept for this account, whether or not it works without it. connect::accounts::web-check checks it again and connect::accounts::web-discard drops it.",
    })
  ),
  delivers: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "Only on the default account when connect has confirmed its credential in every declared copy that follows the suite's default. The page marks that account Active.",
    })
  ),
  delivery_pending: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "The default is chosen but connect has not confirmed the switch for every fixed-name copy. For connect's own page, on any account: connect tried twice in a row and could not write a declared copy of the account's own. The next check tries again.",
    })
  ),
  not_used_by: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "For connect's own page: the worker this account's copy is for, which does not act as the account though its service takes the sign-in (a declared entry's acts_as). Left out while the worker acts as it, and while connect cannot tell.",
    })
  ),
  not_used_service: Schema.optionalKey(
    ServiceId.annotate({
      description:
        "With not_used_by: the service whose copy that worker reads, one of those the account has on.",
    })
  ),
  use_checking: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "For connect's own page: connect still finds out whether the worker the account's copy is for acts as the account, or that copy is not written yet. The page shows it as being checked, and is told to read the list again once that is known.",
    })
  ),
  use_missing: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "For connect's own page: that worker's last answer lacked the account, and connect could not find that it is not used, as while its copy is not there. The row stays as it is, and nothing says that the account works there.",
    })
  ),
});
export type ServiceAccountRow = typeof ServiceAccountRow.Type;

/** General account reads must not disclose the login a worker keeps, such as a phone number. */
const StepRow = Schema.Struct({
  account: Account.fields.account,
  display_name: Schema.String,
  ends: Schema.optionalKey(Ends),
  reason: Schema.optionalKey(
    Schema.Struct({ key: Schema.String, text: Schema.String })
  ),
  service: Account.fields.service,
  status: Account.fields.status,
});
// Existing readers can check optional fields such as account_id directly. None of these
// fields can be set on a step row, and none is part of its wire schema.
export type StepAccountRow = typeof StepRow.Type & {
  readonly [
    K in Exclude<
      keyof AccountWithId | keyof ServiceAccountRow,
      keyof typeof StepRow.Type
    >
  ]?: never;
};
const StepAccountRow: Schema.Codec<StepAccountRow> = StepRow;

export const ListedAccount = Schema.Union([ServiceAccountRow, StepAccountRow]);

export const isServiceAccount = (
  row: typeof ListedAccount.Type
): row is ServiceAccountRow => row.services !== undefined;

export const listAccounts = defineFunction({
  title: "List connected accounts",
  callerBound: {
    no: "Only connect's own page is also told which sign-ins are open, which app account a website belongs to and which account its worker does not use; everyone else gets the same accounts.",
  },
  description:
    "Lists accounts, including sign-ins a worker manages through its own steps. With service, those that service's functions can use: a member of a suite (gmail) gets the suite's accounts that have it on, and an account kept for another service that serves this one too, such as an Atlassian API token for jira, is among them. A suite's id gets all of the suite's own. A call names one by its account, which always works, or by its title, except for an account signed in on a website, one its worker signs in, or a title that was another account's before. Worker-driven rows omit identity because a login can be a private phone number. Set needs_person to true to see only accounts waiting for someone to sign in again.",
  id: "connect::accounts::list",
  // An observer would see what connect's own page is told: whom an input is for, by name.
  observable: false,
  input: Schema.Struct({
    delivery: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Set it to false to leave out delivers and delivery_pending. Connect then reads nothing from the secret store for the list, which suits a caller that asks often.",
      })
    ),
    needs_person: Schema.optionalKey(Schema.Boolean),
    service: Schema.optionalKey(ServiceId),
  }),
  output: Schema.Struct({
    accounts: Schema.Array(ListedAccount),
  }),
  readOnly: true,
});

export const accountsFromVault = defineFunction({
  callers: "app",
  description:
    "For the Connections page: the accounts an agent connected with a key from the person's password vault, each with that item's name as it was then. An account the person gave another key, or signed in again, is not among them.",
  id: "connect::accounts::from-vault",
  input: Schema.Struct({}),
  internal: true,
  // An observer would receive the names of the person's items.
  observable: false,
  output: Schema.Struct({
    accounts: Schema.Array(
      Schema.Struct({
        account: Account.fields.account,
        item: Schema.String.annotate({
          description: "The item's name in the vault, as it was then.",
        }),
        service: Account.fields.service,
      })
    ),
  }),
  readOnly: true,
  visibility: ["app"],
});

const AttemptId = Schema.String.annotate({
  description:
    "The id to read with connect::accounts::attempt while the sign-in lasts.",
});

export const accountAttempt = defineFunction({
  callers: "app",
  description:
    "Where one sign-in stands, for the Connections page. A failure gives connect's phrase key and sentence. An unknown or expired id has an empty service.",
  id: "connect::accounts::attempt",
  input: Schema.Struct({ attempt: AttemptId }),
  internal: true,
  observable: false,
  readOnly: true,
  output: Schema.Union([
    Schema.Struct({ service: ServiceId, state: Schema.Literal("waiting") }),
    Schema.Struct({
      account: AccountLabel,
      service: ServiceId,
      state: Schema.Literal("done"),
    }),
    Schema.Struct({
      account: Schema.optionalKey(
        AccountLabel.annotate({
          description:
            "Only for an MCP server's account: which one the sign-in was for.",
        })
      ),
      reason: Schema.Struct({ key: Schema.String, text: SaidReason }),
      redirect_uri: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "Only on a redirect mismatch, the public callback sent for this attempt.",
        })
      ),
      service: ServiceId,
      state: Schema.Literal("failed"),
    }),
    Schema.Struct({
      cancelled: Schema.optionalKey(
        Schema.Literal(true).annotate({
          description:
            "The person ended it on the Connections page: there is nothing to say of it.",
        })
      ),
      service: Schema.Literal(""),
      state: Schema.Literal("gone"),
    }),
  ]),
  visibility: ["app"],
});

const SignInInput = Schema.Struct({
  ...AccountRef.fields,
  client_ref: Schema.optionalKey(
    ClientRef.annotate({
      description:
        "For a suite with several OAuth clients: the one to sign in with, by its ref from connect::clients::list. Left out, an account that exists signs in with the client it signed in with before, and a new one with the suite's default client. The sign-in keeps this client even if the default changes meanwhile.",
    })
  ),
  again: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Signing an existing account in again: it renews what the account has on and asks for nothing more. A service not on for the account is refused.",
    })
  ),
  site: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "For a service whose address is each account's own, such as a Zendesk subdomain: the new account's. Left out, the page asks the person.",
    })
  ),
});

const ConsoleAddress = Schema.String.check(Schema.isMaxLength(2048)).annotate({
  description:
    "The address of the console the sign-in is started in. When whoever runs the engine listed it (CONNECT_CONSOLE_URLS), the sign-in's tab goes back there; otherwise it is ignored and the sign-in ends on connect's own page.",
});

/** What a person ticked and left out on the page, for a suite with several services. */
const SignInChoice = {
  services: Schema.optionalKey(
    Schema.Array(ServiceId).check(Schema.isMaxLength(64)).annotate({
      description:
        "Every service of the suite to ask for in this one sign-in, beside those the account already has on. Left out, only service.",
    })
  ),
  left_out: Schema.optionalKey(
    Schema.Array(ServiceId).check(Schema.isMaxLength(64)).annotate({
      description:
        "The services the person left out for this account, kept once the sign-in finishes. Absent, what was left out before stays so.",
    })
  ),
};

export const signIn = defineFunction({
  title: "Get a sign-in link",
  callerBound: {
    no: "A sign-in that ends in a declared copy starts on connect's page alone, and everyone else is refused it; any other link is the same whoever asks.",
  },
  description:
    "Returns the link a person opens to connect an account, sign one in again, or turn this service on for an account its suite already has. Give the link to the person; nothing is connected until they finish in their browser. Name the account to add another one; without account the link is for the default account, or connects the first one as main. For a suite that shares its app with another, such as Google, a new account whose name is someone else's there gets a free one: connect::accounts::list says it once connected.",
  error: Schema.Union([UnknownService, SignInFailed]),
  id: "connect::accounts::sign-in",
  // Makes a link and keeps its progress in memory. Only a declared suite needs the id as
  // proof that the page began the sign-in. Service workers
  // call it (aws); agents are denied it, since a link it makes may name a site of the caller's
  // choosing.
  callers: "any",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    ...SignInInput.fields,
    console: Schema.optionalKey(ConsoleAddress),
    region: Schema.optionalKey(
      Schema.String.check(Schema.isMaxLength(32)).annotate({
        description:
          "For an Identity Center sign-in: the region its Identity Center lives in, such as us-east-1, given with the site. Left out, the page asks the person.",
      })
    ),
  }),
  output: Schema.Struct({
    account: AccountLabel,
    attempt: AttemptId,
    service: ServiceId,
    url: Schema.String,
  }),
});

const ProviderReview = Schema.Struct({
  account: AccountLabel,
  address: Schema.String,
  callback: Schema.String,
  client: Schema.String,
  registration: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      ref: ClientRef,
    })
  ),
  confirm: Schema.String,
  moves: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      from: Schema.String,
      to: Schema.String,
    })
  ),
  service: ServiceId,
  services: Schema.Array(Schema.String),
});

/** The page confirms where the account is going before asking for a provider URL. */
export const signInTab = defineFunction({
  callers: "app",
  description:
    "Review an OAuth sign-in in Connections, then open the provider directly in the person's browser. Only the page calls this. A changed destination or account needs a fresh confirmation.",
  error: Schema.Union([UnknownService, SignInFailed]),
  id: "connect::accounts::sign-in-tab",
  input: Schema.Struct({
    ...SignInInput.fields,
    ...SignInChoice,
    confirm: Schema.optionalKey(Schema.String),
    console: Schema.optionalKey(ConsoleAddress),
    replace: Schema.optionalKey(ConsentId),
  }),
  internal: true,
  observable: false,
  onBehalf: "nobody_else",
  output: Schema.Union([ProviderReview, signIn.output]),
  visibility: ["app"],
});

export const checkAccount = defineFunction({
  title: "Check an account",
  callerBound: {
    no: "An account of a service only its own worker reads is refused to everyone else; any other is checked the same whoever asks.",
  },
  description:
    "Checks one account against its service now, renewing its token when needed, and returns its state. An account whose sign-in was revoked comes back with status needs_sign_in. A service only its own worker reads (auth.read_by: owner) is checked only when that worker asks (NotOwner).",
  error: Schema.Union([UnknownService, AccountNotFound, NotOwner]),
  id: "connect::accounts::check",
  // Checks the account with the service and records when; it reaches nobody.
  onBehalf: "nobody_else",
  input: AccountRef,
  output: Account,
});

export const checksFinished = defineFunction({
  description:
    "Tells the Connections page to read the accounts again after a retry.",
  id: "connect::accounts::on-checks-finished",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({}),
  private: true,
});

export const checkAccounts = defineFunction({
  title: "Check all accounts",
  callerBound: {
    no: "A forced check leaves out the accounts of a service only its own worker reads, for everyone else alike.",
  },
  description:
    "Checks every account that has not been checked for a while. Runs on a schedule; call it to check now with force: true. A forced check reaches an account of a service only its own worker reads (auth.read_by: owner) only when that worker forced it; otherwise that account is checked when it is due.",
  id: "connect::accounts::check-all",
  onBehalf: "nobody_else",
  input: Schema.Struct({ force: Schema.optionalKey(Schema.Boolean) }),
  output: Schema.Struct({
    checked: Schema.Array(Schema.String),
    needs_sign_in: Schema.Array(Schema.String),
    unreachable: Schema.Array(Schema.String),
  }),
});

export const setDefaultAccount = defineFunction({
  title: "Choose the default account",
  description:
    "Makes one account the default for calls that name none and immediately tries to move the suite's fixed-name copies. A failed move leaves the new default in place for the next check.",
  error: Schema.Union([UnknownService, AccountNotFound]),
  id: "connect::accounts::set-default",
  // Only the Accounts page (and connect itself): another worker, an agent's session and iii call are refused.
  callers: "app",
  onBehalf: "nobody_else",
  input: Schema.Struct({ account: AccountLabel, service: ServiceId }),
  output: Schema.Struct({ account: AccountLabel, service: ServiceId }),
});

export const removeAccount = defineFunction({
  title: "Disconnect an account",
  description:
    "Forgets one account and deletes its saved sign-in, or its key when connect kept that itself from a paste. The service itself still lists the app as authorised until the person removes it there. A web account's session is deleted first: when it cannot be (ServiceUnavailable), the account stays, marked so a person sees why. Before anything goes, a worker that owes the account something it can only do while the account is there is asked to do it (removal_costs, undone); it holds the removal up for 15 seconds at most, and never stops it.",
  error: Schema.Union([UnknownService, AccountNotFound, ServiceUnavailable]),
  id: "connect::accounts::remove",
  // Only the Accounts page (and connect itself): another worker, an agent's session and iii call are refused.
  callers: "app",
  calledBy:
    "The person, by a button on the Connections page, which no agent is",
  onBehalf: "deletes_for_good",
  input: Schema.Struct({ account: AccountLabel, service: ServiceId }),
  output: Schema.Struct({
    account: AccountLabel,
    /**
     * For an account with a key: whether the key is gone from the secret store too. `kept`: connect
     * did not put it there, or another worker may read it, so it stays. `later`: the store did not delete it, and connect tries
     * again every ten minutes.
     */
    key: Schema.optionalKey(Schema.Literals(["deleted", "kept", "later"])),
    service: ServiceId,
    undone: Schema.optionalKey(
      Schema.Struct({
        complete: Schema.Boolean.annotate({
          description: "Whether every worker asked said what it could not do.",
        }),
        says: Schema.Array(Schema.String).annotate({
          description: "One sentence for each kind some of was not done.",
        }),
      })
    ).annotate({
      description:
        "What workers were to do for the account before it went and did not. Left out when all of it was done, or there was nothing to do.",
    }),
  }),
});

export const accountRemovalCosts = defineFunction({
  description:
    "What ends with an account when the person removes it: the numbers the workers of its suite's services give, on for it or not, in the words of the services' descriptions (removal_costs), never what the things are; and that the next account added can take this one's place, where a declared copy goes by a number ({PLACE}). With turning_off, what ends when only those services go off and the account stays. For the dialogs of the Connections page; it removes nothing and turns nothing off.",
  error: Schema.Union([UnknownService, AccountNotFound]),
  id: "connect::accounts::removal-costs",
  callers: "app",
  input: Schema.Struct({
    account: AccountLabel,
    service: ServiceId,
    turning_off: Schema.optionalKey(
      Schema.Array(ServiceId)
        .check(Schema.isMinLength(1), Schema.isMaxLength(64))
        .annotate({
          description:
            "The services the person is about to turn off, those of the suites kept apart from this one too. Only the ones that are on are asked. A sign-in kept apart that has nothing left on then is removed, so it is asked as for a removal.",
        })
    ),
  }),
  internal: true,
  observable: false,
  output: Schema.Struct({
    complete: Schema.Boolean.annotate({
      description:
        "Whether all of it could be found out: every worker answered in time and counted every kind.",
    }),
    says: Schema.Array(Schema.String).annotate({
      description:
        "One sentence for each kind there is any of, and one where the next account can take this one's place.",
    }),
  }),
  readOnly: true,
});

/** An input that cannot be given or removed as asked: not declared, not the person's, too large. */
export class InputRefused extends Schema.TaggedError<InputRefused>()(
  "InputRefused",
  { reason: SaidReason, said: Schema.optionalKey(SaidSpec) }
) {
  override get message() {
    return `The input was not kept: ${this.reason}`;
  }
}

export const setInput = defineFunction({
  title: "Keep a detail an account needs",
  description:
    "Keeps one of a service's declared inputs for an account, given by the person on the Connections page: a text as they typed it, or a file's bytes, base64. Connect keeps it in the secret store with itself as the only reader. Replaces the one kept before; it takes effect at the next request.",
  error: Schema.Union([
    UnknownService,
    AccountNotFound,
    InputRefused,
    ServiceUnavailable,
  ]),
  id: "connect::inputs::set",
  // Only the Connections page: the value passes through it, so no worker, agent's session or observer.
  callers: "app",
  observable: false,
  onBehalf: "nobody_else",
  input: Schema.Struct({
    ...AccountRef.fields,
    file_base64: Schema.optionalKey(Schema.String),
    for_id: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "For an input that is for one person: whom the page showed it is for. Refused when it is asked for somebody else by then.",
      })
    ),
    input: Schema.String,
    text: Schema.optionalKey(
      Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(MOST_KEY_LENGTH)
      )
    ),
  }),
  output: Schema.Struct({
    account: AccountLabel,
    input: Schema.String,
    service: ServiceId,
  }),
});

export const removeInput = defineFunction({
  title: "Forget a detail of an account",
  description:
    "Forgets one input of an account and deletes its secret. The account stays. With asked_only it deletes nothing: the page stops asking for an input a refused request wanted, until another request is refused for want of it. With for_id nothing changes when it is asked for or given for somebody else by then.",
  error: Schema.Union([
    UnknownService,
    AccountNotFound,
    InputRefused,
    ServiceUnavailable,
  ]),
  id: "connect::inputs::remove",
  // for_id can be the address of somebody who is only being made.
  observable: false,
  // Only the Accounts page (and connect itself): another worker, an agent's session and iii call are refused.
  callers: "app",
  calledBy:
    "The person, by a button on the Connections page, which no agent is",
  onBehalf: "deletes_for_good",
  input: Schema.Struct({
    ...AccountRef.fields,
    asked_only: Schema.optionalKey(Schema.Literal(true)),
    for_id: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "For an input that is for one person: whom the page showed it is for. Refused when it is asked for or given for somebody else by then.",
      })
    ),
    input: Schema.String,
  }),
  output: Schema.Struct({
    account: AccountLabel,
    input: Schema.String,
    service: ServiceId,
  }),
});

/**
 * Whom an input is for: an id that is compared, and a name that is only shown. What each may hold is
 * judged by the handler (whyNotWhom), so that a worker is told what is wrong with it.
 */
const ForWhom = Schema.Struct({
  id: Schema.String.annotate({
    description:
      "The service's own id of them, or for somebody who is only being made their new address: 1 to 512 characters. The request names the same, in its marker (inputFor) and where the input's description says (whom).",
  }),
  name: Schema.String.annotate({
    description:
      "How the person knows them, as the service has it, with the address since names repeat: Bo Lee (bo@example.com). Only shown, so 1 to 320 characters on one line, with a letter or number, and none that show nothing or change the direction of what stands beside them.",
  }),
});

export const askInput = defineFunction({
  title: "Ask the person for a detail",
  callerBound: true,
  description:
    "Asks the person on the Connections page for one of a service's declared inputs before a request needs it, for up to an hour, such as a new password for one user. An input that is for one person (for_whom) takes whom, and any other takes nobody. It never takes or answers a value, and answers at once: asked, or given when it is there already, or taken while it is asked for or given for somebody else, which changes nothing. What the person gives for somebody goes only into a request about the same id, is forgotten with it, and an hour after it was given. Asked again for the same, the ask before stands. Only the worker that registered the service may call it.",
  error: Schema.Union([
    UnknownService,
    AccountNotFound,
    InputRefused,
    NotOwner,
    ServiceUnavailable,
  ]),
  id: "connect::inputs::ask",
  // Whom it is for is for the person alone to read.
  observable: false,
  input: Schema.Struct({
    ...AccountRef.fields,
    for: Schema.optionalKey(ForWhom),
    input: Schema.String,
    refused: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description:
          "The service refused the last one, and another can help: the page says so.",
      })
    ),
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    account: AccountLabel,
    for_id: Schema.optionalKey(
      Schema.String.annotate({
        description: "With taken: the id of whom it is asked for or given for.",
      })
    ),
    status: Schema.Literals(["asked", "given", "taken"]),
    until: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Until when it is asked for, or kept (ISO 8601). None for one that is kept until it is used.",
      })
    ),
  }),
});

/**
 * `connect::inputs::on-changed`: an input of an account was asked for, given or let go. It names the
 * input as its service declares it, and never holds its value or what the request was.
 */
export const inputChanged = defineFunction({
  description:
    "Called by connect when a worker asked for an input, or a request was refused because an input it carries is not given (asked), when the person gave one or an answer brought it (given), and when it is no longer there or no longer asked for (not_given). Only connect calls it.",
  id: "connect::inputs::on-changed",
  input: Schema.Struct({
    account: AccountLabel,
    input: Schema.String,
    service: ServiceId,
    status: Schema.Literals(["asked", "given", "not_given"]),
  }),
  output: Schema.Struct({}),
  private: true,
});

/** `connect::clients::on-changed`: a suite's OAuth clients were added to or changed. */
export const clientsChanged = defineFunction({
  description:
    "Called by connect when an OAuth client was added or changed on the Connections page, with its suite alone. Neither function that saves one can be observed, since a secret passes through it. Only connect calls it.",
  id: "connect::clients::on-changed",
  input: Schema.Struct({ suite: ServiceId }),
  output: Schema.Struct({ suite: ServiceId }),
  private: true,
});

export const renameAccount = defineFunction({
  title: "Rename an account",
  description:
    "Changes the name an account is shown by (title). Its account stays, so everything set to use it goes on working, and is what this answers; giving that name again takes the title off, and leaving `to` out calls it by who it is, as if nobody had named it. NameTaken when another account of the service has or shows the name, or it is one connect gives by itself, such as main-2. Calls may use the new name too, unless it was another account's before. ServiceUnavailable while the account is being removed.",
  error: Schema.Union([
    UnknownService,
    AccountNotFound,
    NameTaken,
    ServiceUnavailable,
  ]),
  id: "connect::accounts::rename",
  // Only the Accounts page (and connect itself): another worker, an agent's session and iii call are refused.
  callers: "app",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account: AccountLabel,
    service: ServiceId,
    to: Schema.optionalKey(
      AccountLabel.annotate({
        description:
          "The new name. Left out, nobody chose one: the account is called by its email, or who else the service says it is.",
      })
    ),
  }),
  output: Schema.Struct({ account: AccountLabel, service: ServiceId }),
});

export const linkKey = defineFunction({
  title: "Connect an account with a saved key",
  description:
    "Connects an account of a service that uses an API key. The key is named by reference (secret://NAME) and stays in the secret store; connect must be allowed to read it. Never pass the key itself.",
  error: Schema.Union([UnknownService, SignInFailed]),
  id: "connect::accounts::link",
  // Only the Accounts page (and connect itself): another worker, an agent's session and iii call are refused.
  callers: "app",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account: Schema.optionalKey(AccountLabel),
    secret: SecretReference,
    service: ServiceId,
    site: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "For a service whose address is each account's own, such as a Zendesk subdomain: this account's.",
      })
    ),
    fields: Schema.optionalKey(
      Schema.Record(
        Schema.String,
        Schema.String.check(Schema.isMaxLength(MOST_FIELD_LENGTH))
      ).annotate({
        description:
          "For a service that asks for plain fields beside its key (its auth.fields): each by name, such as { vault: iii secrets }. A field left out takes its default.",
      })
    ),
    user: Schema.optionalKey(
      Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(254)
      ).annotate({
        description:
          "For a service that takes the key as basic auth: the user it goes with, such as the email of the account. Not secret.",
      })
    ),
  }),
  output: Account,
});

/**
 * `connect::accounts::link-new-key`: the Connections page's one step for a key. Connect keeps the
 * key the person pasted in the secret store, under a name of the suite's that nobody is shown,
 * checks it with the service and connects it, naming the account for whom the service says the key
 * is. A check that fails takes the key out of the store again. Without `key`, the key a person saved
 * on the page before and never connected is the one used.
 */
export const linkNewKey = defineFunction({
  description:
    "Keeps a key the Connections page was given, checks it with the service and connects it, named for whom the service says it is. For connect's own page alone.",
  error: Schema.Union([UnknownService, SignInFailed]),
  id: "connect::accounts::link-new-key",
  // Only the Connections page: the key's value passes through it, so no worker or agent's session.
  callers: "app",
  internal: true,
  observable: false,
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account: Schema.optionalKey(
      AccountLabel.annotate({
        description:
          "The account whose key this replaces: kept under that account only while the service says the key is that account's person's. Left out, the account is named for whom the key is, and one already there refuses it.",
      })
    ),
    fields: Schema.optionalKey(
      Schema.Record(
        Schema.String,
        Schema.String.check(Schema.isMaxLength(MOST_FIELD_LENGTH))
      )
    ),
    key: Schema.optionalKey(
      Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(MOST_KEY_LENGTH)
      ).annotate({
        description:
          "The key as the person pasted it; left out, the one they saved and never connected.",
      })
    ),
    replace: Schema.optionalKey(
      ConsentId.annotate({
        description:
          "For a declared service: the consent connect::accounts::replace-consent gave for the copy's name, which the person's yes on the page presents. The copy replaces a key kept there that connect did not write only with it; once, for that name alone.",
      })
    ),
    service: ServiceId,
    site: Schema.optionalKey(Schema.String),
    user: Schema.optionalKey(
      Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(254)
      ).annotate({
        description:
          "The client ID for client credentials, or the user for basic auth. Required on first link for either. Omit when replacing a secret to keep the account's user.",
      })
    ),
  }),
  output: Schema.Union([
    Account,
    Schema.Struct({
      given_at: Schema.String,
      service: ServiceId,
    }).annotate({
      description:
        "For a declared one_time key: kept only where its owner reads it, unchecked, with no account.",
    }),
  ]),
});

/**
 * `connect::vault-keys::*`: a key the person already keeps in their password vault, found by its
 * name, and connected or copied for another worker. None answers a value, `use` sends it only to a
 * service the item itself names, and a copy is readable by one worker of a list of connect's own.
 */
export const findVaultKeys = defineFunction({
  title: "Find a key in the password vault",
  callerBound: {
    no: "A service only its own worker reads is left out of the answer for everyone else; the names and all other services are the same whoever asks.",
  },
  description:
    "Finds keys the person keeps in the password vault this server can open, by words of their name or website. Answers names only, never a value, each with the services it can be connected to by connect::vault-keys::use. Website logins and the person's other vaults are not searched, so nothing found does not mean they have no such key.",
  error: SignInFailed,
  id: "connect::vault-keys::find",
  input: Schema.Struct({
    query: Schema.String.check(
      Schema.isPattern(/[\p{L}\p{N}]/u),
      Schema.isMaxLength(200)
    ).annotate({
      description:
        "What the key is for, such as Exa or api.exa.ai: words of the item's name or of a website's host. Every word has to be there, but for words such as API, key and token.",
    }),
  }),
  // An observer would receive the names of the person's items.
  observable: false,
  output: Schema.Struct({
    keys: Schema.Array(
      Schema.Struct({
        name: Schema.String.annotate({
          description: "The item's name in the vault, exactly.",
        }),
        services: Schema.Array(Schema.String).annotate({
          description:
            "The services this item says it is for, by id. Empty when it names none, or when the service has an address of each account's own, which use takes as site. An item's hostname field is only seen by use, so use may take or refuse an item this does not foresee.",
        }),
      })
    ).annotate({ description: "At most 20." }),
    more: Schema.Boolean.annotate({
      description:
        "Whether more were found than are answered: ask with more words.",
    }),
  }),
  readOnly: true,
});

export const useVaultKey = defineFunction({
  title: "Connect a service with a vault key",
  callerBound: {
    no: "A service only its own worker reads is refused to everyone else; any other is connected the same whoever asks, by what the item says.",
  },
  description:
    "Connects a service with a key the person keeps in their password vault, named as connect::vault-keys::find answers it. Connect reads the key itself, only when the item names that service by its website or, without one, when its name is the service's, checks it with the service and keeps it. No key is ever answered: from then on the service's own functions work with the account. It adds an account and never replaces the key of one.",
  error: Schema.Union([UnknownService, SignInFailed]),
  id: "connect::vault-keys::use",
  input: Schema.Struct({
    fields: Schema.optionalKey(
      Schema.Record(
        Schema.String,
        Schema.String.check(Schema.isMaxLength(MOST_FIELD_LENGTH))
      ).annotate({
        description:
          "For a service that asks for plain fields beside its key: each by name. A field left out takes its default. Never a secret.",
      })
    ),
    name: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(1000)
    ).annotate({
      description: "The item's name, exactly as find answered it.",
    }),
    service: ServiceId,
    site: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "For a service whose address is each account's own: this account's. The item has to have every address the key would go to among its websites.",
      })
    ),
    user: Schema.optionalKey(
      Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(254)
      ).annotate({
        description:
          "For a service that takes the key with a user or a client id: that one. Not secret.",
      })
    ),
  }),
  observable: false,
  // An account of the person's own, with their own key; the Connections page removes it again.
  onBehalf: "nobody_else",
  output: Schema.Struct({
    account: AccountLabel.annotate({
      description: "The new account's name, for the service's own functions.",
    }),
    service: ServiceId,
  }),
});

/** Items of the vault whose copies would have one name. */
export class VaultKeysAlike extends Schema.TaggedError<VaultKeysAlike>()(
  "VaultKeysAlike",
  {
    items: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        websites: Schema.Array(Schema.String).annotate({
          description: "The hosts of its websites, never a whole address.",
        }),
      })
    ),
  }
) {
  override get message() {
    return `${this.items.length} keys in the vault would give this copy its name. The person has to rename one of them in the vault: capitals, and a space instead of a dash, make no difference.`;
  }
}

/**
 * The workers a key of the vault may be copied for, each with its function that takes a copy. Connect
 * says who they are, never a worker of itself: one of them reads the key.
 */
export const COPIED_FOR = {
  github: "github::actions-secret::set",
} as const;

export const copyVaultKeyFor = defineFunction({
  title: "Copy a vault key for one worker",
  callerBound: {
    no: "The copy is made the same whoever asks, and only the worker it is for can read it.",
  },
  description:
    "Copies a key the person keeps in their password vault, named as connect::vault-keys::find answers it, into a secret that one other worker alone can read, for a function of that worker that takes a key by reference: github::actions-secret::set. Only while the person allowed copies in the settings of the onepassword worker, and only while the engine has that function. Answers the reference, never the key. The copy is gone once that worker used it, or after a day. It connects no service: that is connect::vault-keys::use.",
  error: Schema.Union([SignInFailed, VaultKeysAlike]),
  id: "connect::vault-keys::copy-for",
  input: Schema.Struct({
    name: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(1000)
    ).annotate({
      description: "The item's name, exactly as find answered it.",
    }),
    worker: Schema.Literals(["github"]).annotate({
      description: "The worker the copy is for.",
    }),
  }),
  observable: false,
  // One worker can read the copy: what a function does with it is that function's to ask about.
  onBehalf: "nobody_else",
  output: Schema.Struct({
    until: Schema.String.annotate({
      description: "When an unused copy is deleted, as an ISO 8601 instant.",
    }),
    value_from: Schema.String.annotate({
      description:
        "The copy, secret://NAME: what that worker's function takes for the value.",
    }),
  }),
});

export const vaultSettingsChanged = defineFunction({
  description:
    "Told by connect's observer of the onepassword worker that its settings changed: connect deletes the copies of vault keys it made once the person turned copying off. Not for agents.",
  // Deletes only copies connect made, each made again on asking.
  guard: { facts: () => ({ effect: "write" }) },
  id: "connect::vault-keys::on-settings-changed",
  // An observer's target: default listings leave it out.
  internal: true,
  // Nothing of the change is read: connect asks what is on now.
  input: Schema.Struct({}),
  onBehalf: "nobody_else",
  output: Schema.Struct({}),
});

/** A call only one named worker may make. */
export class NotOwnerOf extends Schema.TaggedError<NotOwnerOf>()("NotOwnerOf", {
  worker: Schema.String,
}) {
  override get message() {
    return `Only the worker ${this.worker} may ask this.`;
  }
}

/** One coding agent's client of iii's MCP door, as connect keeps it: never its bearer. */
export const McpClient = Schema.Struct({
  digest: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)).annotate({
    description: "The lowercase hex SHA-256 of the client's bearer, as ASCII.",
  }),
  id: slug("The client's id."),
  label: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MOST_FIELD_LENGTH)
  ).annotate({ description: "What the person calls it, such as laptop." }),
});

/** When a client of the MCP door was made, as an ISO 8601 instant; clients made before it was kept have none. */
const madeAt = Schema.optional(
  Schema.String.annotate({
    description:
      "When the client was made, as an ISO 8601 instant; absent for clients made before this was kept.",
  })
);

/** Set on a client connect made itself, for one of iii's own chats (own-chat-keys.ts). */
const ownChat = Schema.optionalKey(Schema.Literal(true)).annotate({
  description:
    "Made by connect itself for one of iii's own chats; absent for a client a person made.",
});

/** An exact function id a client may call, never a pattern. */
const ClientFunction = Schema.String.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]*(?:::[a-z0-9][a-z0-9_-]*)+$/u)
);

/** The exact functions a client may call: at least one, at most 256. */
const NamedFunctions = Schema.Array(ClientFunction).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256)
);

/** The same, each named once: what a client of the MCP door is held to. */
export const ClientFunctions = NamedFunctions.check(Schema.isUnique());

/**
 * One client of the MCP door that may use everything, as connect stores it: the door's fields and
 * when it was made. A record that names functions is not one, so a list is never read as no limit.
 */
export const KeptMcpClient = Schema.Struct({
  ...McpClient.fields,
  functions: Schema.optionalKey(Schema.Never),
  made: madeAt,
  own: ownChat,
});

/**
 * A client of the MCP door that may use only the functions it names, as connect stores it. Kept in a
 * store of its own: a connect from before these records drops the list and would answer the client
 * as one without a limit.
 */
export const KeptBoundedMcpClient = Schema.Struct({
  ...KeptMcpClient.fields,
  functions: ClientFunctions,
});

/**
 * `connect::mcp-clients::list`: the active clients of iii's MCP door, by id, label and digest, for
 * the door to check a bearer against. Only the worker mcp-server is answered; no bearer is in it.
 */
export const mcpClientsList = defineFunction({
  callerBound: true,
  description:
    "The active clients of iii's MCP door, each by id, label, the digest of its bearer and the functions it is held to, never the bearer. For the worker mcp-server alone.",
  error: Schema.Union([NotOwnerOf]),
  id: "connect::mcp-clients::list",
  input: Schema.Struct({
    supports_functions: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description:
          "The caller holds each client to its functions; without it, clients that have some are left out.",
      })
    ),
  }),
  internal: true,
  observable: false,
  output: Schema.Struct({
    clients: Schema.Array(
      Schema.Struct({
        ...McpClient.fields,
        functions: Schema.optionalKey(
          ClientFunctions.annotate({
            description:
              "The only functions this client may use; absent for one that may use all the door offers.",
          })
        ),
      })
    ),
  }),
  readOnly: true,
});

/** `connect::mcp-clients::revoke`: a client of the MCP door taken back, and its bearer deleted. */
export const mcpClientsRevoke = defineFunction({
  callers: "app",
  description:
    "Takes back a client of iii's MCP door: it stops being listed and its bearer is deleted. For connect's own page.",
  id: "connect::mcp-clients::revoke",
  input: Schema.Struct({ id: slug("The client's id.") }),
  internal: true,
  calledBy:
    "The person, by a button on the Connections page, which no agent is",
  onBehalf: "deletes_for_good",
  output: Schema.Struct({ revoked: Schema.Boolean }),
  visibility: ["app"],
});

/** `connect::mcp-clients::make-own`: a new key for one of iii's own chats whose last one was withdrawn. */
export const mcpClientsMakeOwn = defineFunction({
  callers: "app",
  description:
    "Makes a new key for one of iii's own chats after the person withdrew its last one. Only for a chat the operator named, and the key is never answered. For connect's own page.",
  id: "connect::mcp-clients::make-own",
  input: Schema.Struct({ label: McpClient.fields.label }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ made: Schema.Boolean }),
  visibility: ["app"],
});

/**
 * Why 1Password cannot keep keys now, as onepassword::status says it (its `reason` other than
 * `ok`). Written out here rather than imported, so the page's bundle names no other worker's
 * function; keeper.ts holds the two lists to each other.
 */
export const KeeperReason = Schema.Literals([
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

/**
 * `connect::keeper::status`: where iii's secrets worker keeps the values of new keys, and whether
 * that keeper works, for the Connections page. It answers on any engine: the server's
 * own store, 1Password through the onepassword worker, or another worker. Counts only: never a
 * value, never a secret's name.
 */
export const keeperSettingsChanged = defineFunction({
  description:
    "Tells the Connections page to read the keeper again when the server changes its secrets settings.",
  id: "connect::keeper::on-settings-changed",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({}),
  readOnly: true,
});

export const keeperStatus = defineFunction({
  callers: "app",
  description:
    "Where new keys are kept (the server's own store, 1Password, or another keeper) and whether it works, with how many keys are kept there and how many stay on the server itself. Counts only, never a value or a secret's name. For connect's own page.",
  id: "connect::keeper::status",
  input: Schema.Struct({
    fresh: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Ask the keeper again now, past any answer it kept for a few minutes (1Password: one request). Defaults to false.",
      })
    ),
  }),
  internal: true,
  output: Schema.Struct({
    keeper: Schema.Literals([
      "server",
      "onepassword",
      "other",
      "unknown",
    ]).annotate({
      description:
        "Where the secrets worker keeps new values: server (its own store), onepassword, other (another worker), or unknown when its settings could not be read.",
    }),
    kept_in_onepassword: Schema.optionalKey(
      Schema.Int.annotate({
        description:
          "Existing keys held by 1Password when it is not the known destination for new keys.",
      })
    ),
    vault: Schema.optionalKey(
      Schema.Struct({
        state: Schema.Literals(["working", "needs_attention", "cant_check"]),
        reason: Schema.optionalKey(KeeperReason),
      }).annotate({
        description:
          "Separate 1Password availability when the keeper is different or unknown.",
      })
    ),
    vault_configuration_id: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description: "The unique 1Password settings form, when known.",
      })
    ),
    kept_on_server: Schema.optionalKey(
      Schema.Int.annotate({
        description:
          "Keys whose values the server's own store keeps; absent when the list could not be read.",
      })
    ),
    kept_there: Schema.optionalKey(
      Schema.Int.annotate({
        description:
          "Keys whose values the keeper worker holds, when the keeper is onepassword or other and the list could be read.",
      })
    ),
    reason: Schema.optionalKey(
      KeeperReason.annotate({
        description:
          "Why 1Password needs attention or cannot be checked, as the onepassword worker's status says it.",
      })
    ),
    state: Schema.Literals([
      "working",
      "not_in_use",
      "needs_attention",
      "cant_check",
    ]).annotate({
      description:
        "working; not_in_use (legacy answer confirming 1Password access only); needs_attention (1Password turned something down, with reason); cant_check (1Password not answering or rate-limited, another keeper, or settings unreadable).",
    }),
  }),
  readOnly: true,
  visibility: ["app"],
});

/** A repository by its full path, letter case included: never a pattern, a group or an option. */
const RepositoryPath = Schema.String.check(
  Schema.isMaxLength(255),
  Schema.isPattern(
    /^(?!-|\.{1,2}(?:\/|$))[\w.-]+(?:\/(?!\.{1,2}(?:\/|$))[\w.-]+)+$/u
  )
);

/**
 * One limit on a client: an account by its own id, the host it is on and, for functions that read
 * one repository, which. Answered only to a caller that says it enforces them.
 */
export const ClientLimit = Schema.Struct({
  account: AccountById.fields.account_id,
  host: ExactAccount.fields.host,
  repositories: Schema.optionalKey(
    Schema.Array(RepositoryPath).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(64)
    )
  ),
  service: ServiceId,
});

/** A client's limits: at least one, so that an empty list is never read as no limit. */
const ClientLimits = Schema.Array(ClientLimit).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(16)
);

/**
 * The doors a client record names. Only `engine` is read from this store: an engine client never
 * becomes a client of the MCP door, whatever its record says, since the door reads its own store.
 */
export const ClientDoor = Schema.Literals(["mcp", "engine"]);

/**
 * One client of the engine's signed-in listener as connect stores it: apart from the MCP door's
 * clients, so a connect from before these records never reads one as a door client.
 */
export const KeptEngineClient = Schema.Struct({
  digest: McpClient.fields.digest,
  doors: Schema.Array(ClientDoor),
  functions: Schema.Array(Schema.String),
  id: slug("The client's id."),
  label: McpClient.fields.label,
  made: madeAt,
  // The client's limits. The field keeps this name because a connect from before them leaves a
  // record that has it out, where it would not see a new one and answer the client without limits.
  scope: Schema.optional(ClientLimits),
});

/**
 * `connect::engine-clients::list`: the clients of the engine's signed-in listener, for the worker
 * client-auth to check a bearer against. Only records whose doors include `engine`, each with its
 * exact functions; a malformed record, or two sharing a digest, are left out whole.
 */
export const engineClientsList = defineFunction({
  callerBound: true,
  description:
    "The clients of the engine's signed-in listener, each by id, the digest of its bearer and the exact functions it may call, never the bearer. For the worker client-auth alone.",
  error: Schema.Union([NotOwnerOf]),
  id: "connect::engine-clients::list",
  input: Schema.Struct({
    supports_functions: Schema.Literal(true).annotate({
      description: "The caller enforces each client's functions.",
    }),
    // Not `supports_scope`, which a connect from before the limits had: it would answer such a
    // client with half of each limit instead of leaving it out.
    supports_limits: Schema.optional(
      Schema.Literal(true).annotate({
        description:
          "The caller enforces each client's limits; without it, clients that have any are left out.",
      })
    ),
  }),
  internal: true,
  observable: false,
  output: Schema.Struct({
    clients: Schema.Array(
      Schema.Struct({
        digest: McpClient.fields.digest,
        functions: Schema.Array(Schema.String),
        id: slug("The client's id."),
        limits: Schema.optional(ClientLimits),
      })
    ),
  }),
  readOnly: true,
});

/**
 * `connect::engine-clients::create`: a new client of the engine's signed-in listener, from the
 * Connections page, with the exact functions it may call and the accounts it is limited to. Its
 * bearer goes straight to the secret store; the answer is the client's id and label.
 */
export const engineClientsCreate = defineFunction({
  callers: "app",
  description:
    "Makes a client of the engine's signed-in listener with the exact functions it may call and, for functions that enforce them, its limits: its bearer goes straight to the secret store, and only the client's id and label come back. A limit that names no account connect has on that host is refused (ExactAccountRefused) and nothing is made. For connect's own page.",
  error: Schema.Union([ServiceUnavailable, ExactAccountRefused]),
  id: "connect::engine-clients::create",
  input: Schema.Struct({
    functions: NamedFunctions,
    label: McpClient.fields.label,
    limits: Schema.optionalKey(ClientLimits),
  }),
  internal: true,
  // The input says what the client may read.
  observable: false,
  onBehalf: "nobody_else",
  output: Schema.Struct({
    id: slug("The client's id."),
    label: Schema.String,
  }),
  visibility: ["app"],
});

/** `connect::engine-clients::revoke`: a client of the signed-in listener taken back, its bearer deleted. */
export const engineClientsRevoke = defineFunction({
  callers: "app",
  description:
    "Takes back a client of the engine's signed-in listener: it stops being listed and its bearer is deleted. For connect's own page.",
  id: "connect::engine-clients::revoke",
  input: Schema.Struct({ id: slug("The client's id.") }),
  internal: true,
  calledBy:
    "Only connect's own page, which has no button for it yet; every other caller, an agent among them, is refused",
  onBehalf: "deletes_for_good",
  output: Schema.Struct({ revoked: Schema.Boolean }),
  visibility: ["app"],
});

/** The address coding agents use for iii's MCP door, as the operator set it, or that none is set. */
export const McpDoorEndpoint = Schema.Union([
  Schema.Struct({ state: Schema.Literal("not_configured") }),
  Schema.Struct({
    auth: Schema.Literal("bearer"),
    state: Schema.Literal("configured"),
    url: Schema.String,
  }),
]);

/** `connect::mcp-clients::shown`: the clients and MCP address for the Connections page. */
export const mcpClientsShown = defineFunction({
  callers: "app",
  description:
    "The clients of iii's MCP door by id, label and when each was made, never a secret or its name. The endpoint is the address the operator set. Configured does not mean reachable. A key is made on connect's own page, never through a function. For connect's own page.",
  id: "connect::mcp-clients::shown",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({
    clients: Schema.Array(
      Schema.Struct({
        id: slug("The client's id."),
        label: Schema.String,
        functions: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
          description:
            "The only functions it may use; absent when it may use all.",
        }),
        made: madeAt,
        own: ownChat,
      })
    ),
    create: Schema.Union([
      Schema.Struct({ state: Schema.Literal("open"), url: Schema.String }),
      Schema.Struct({
        state: Schema.Literal("unavailable"),
        why: Schema.Literals(["no_tailnet", "no_login"]),
      }),
    ]).annotate({
      description:
        "The page of connect's own where a person makes a key, or why there is none: connect has no tailnet address, or the operator named nobody.",
    }),
    endpoint: McpDoorEndpoint,
    withdrawn: Schema.optionalKey(
      Schema.Array(McpClient.fields.label)
    ).annotate({
      description:
        "iii's own chats whose key the person withdrew: each gets a new one only when they ask for it. Absent when there are none.",
    }),
  }),
  readOnly: true,
  visibility: ["app"],
});

/** What the person calls an account mcp-client or a worker signs in: one line, for the page only. */
const ShownTitle = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
  Schema.isPattern(/^[^\p{Cc}]*$/u)
).annotate({
  description:
    "The name the page shows for it: 1 to 64 characters, trimmed, without control characters.",
});

/** Why connect did not do what the page asked of an MCP account (`connect::mcp-accounts::*`). */
export const McpAccountWhy = Schema.Literals([
  "not_mcp_client",
  "label_invalid",
  "label_taken",
  "set_up_by_hand",
  "guard_missing",
  "cant_check",
  "unsupported",
  "not_managing",
  "refused",
  "changed",
  "not_connects",
  "sign_in_unavailable",
  "removal_incomplete",
  "title_taken",
  "title_reserved",
]);
export type McpAccountWhy = typeof McpAccountWhy.Type;

/** The step a removal stopped at: signing out, removing the entry, or confirming it is gone. */
export const McpRemovalStep = Schema.Literals([
  "sign_out",
  "remove",
  "confirm",
]);
export type McpRemovalStep = typeof McpRemovalStep.Type;

/** connect's own sentence for each refusal, never another worker's words. */
const MCP_ACCOUNT_WORDS: Readonly<Record<McpAccountWhy, string>> = {
  cant_check:
    "Could not check mcp-client. Check the account before trying again.",
  changed:
    "The account's entry in mcp-client is not the one connect added, so connect leaves it alone.",
  guard_missing:
    "agent-guard does not hold agents back from this server's tools yet, so connect approves nothing.",
  label_invalid:
    "Use lowercase letters, digits and dashes. Start with a letter or digit and keep the full server name within 24 characters.",
  label_taken:
    "That name is taken, by another account or by a service whose name it would begin like.",
  not_connects:
    "That account was not added by connect, so connect leaves it alone.",
  not_managing: "mcp-client has not allowed connect to manage this account.",
  not_mcp_client: "That service's accounts are not added here.",
  refused: "mcp-client refused this entry.",
  removal_incomplete:
    "The account could not be removed completely; trying again picks up where it stopped.",
  set_up_by_hand:
    "An entry of that name was set up by hand in mcp-client, so connect leaves it alone.",
  sign_in_unavailable: "The sign-in could not be started.",
  title_reserved:
    "The page itself gives that name to an account nobody named, so no other can take it.",
  title_taken: "Another account of this service already has that name.",
  unsupported:
    "This server's mcp-client can't add or remove accounts yet: it needs a newer mcp-client.",
};

export class McpAccountRefused extends Schema.TaggedError<McpAccountRefused>()(
  "McpAccountRefused",
  {
    code: McpAccountWhy,
    step: Schema.optionalKey(McpRemovalStep),
    guard_glob: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "For guard_missing: the exact entry agent-guard's deny list needs, such as mcp::example-*::*, unless its mode is default_deny and its readOnlyOnly holds mcp::*.",
      })
    ),
  }
) {
  override get message() {
    return MCP_ACCOUNT_WORDS[this.code];
  }
}

/** An MCP account's label as the page sends it; connect judges it (label_invalid). */
const McpLabel = Schema.String.check(Schema.isMaxLength(64)).annotate({
  description:
    "The account's name, such as work: lowercase letters, digits and dashes. Its entry in mcp-client is <service>-<label>.",
});

const McpAccountRef = Schema.Struct({ label: McpLabel, service: ServiceId });

/** Starting an account's sign-in: also where its tab goes back to. */
const McpSignInInput = Schema.Struct({
  ...McpAccountRef.fields,
  console: Schema.optionalKey(ConsoleAddress),
});

export const McpFingerprint = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{64}$/u)
);
/** An MCP account's state, from mcp-client's own, said plainly. */
export const McpAccountState = Schema.Literals([
  "connected",
  "remove_and_add",
  "sign_in_again",
  "unapproved",
  "config_error",
  "unavailable",
  "connecting",
  "disabled",
  "not_listed",
  "unknown",
]);
export type McpAccountState = typeof McpAccountState.Type;

/** What agents can do with an MCP account, as agent-guard is set. */
export const McpAgents = Schema.Literals([
  "nothing",
  "opened",
  "depends",
]).annotate({
  description:
    "nothing: agent-guard denies them every tool of the account. opened: they read what agent-guard's settings or the person opened, and anything not marked read-only waits for approval or is refused. depends: agent-guard is set in neither of these ways. Absent when agent-guard or mcp-client did not answer, or agent-guard's hook is not in place.",
});
export type McpAgents = typeof McpAgents.Type;

export const McpManualAction = Schema.Literals([
  "sign_in",
  "sign_out",
  "reconnect",
]);
export const McpManualAuth = Schema.Literals([
  "oauth",
  "bearer",
  "client_credentials",
  "header",
  "none",
]);

/** What shows that an MCP account works, as an account of connect's own says it (Account). */
export const McpProof = Schema.Struct({
  last_error: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "With proof refused or unpaid: what is wrong, in connect's own words, never the server's.",
    })
  ),
  proof: Schema.optionalKey(
    AccountProof.annotate({
      description:
        "What shows that it works, with the meanings an account's proof has. proved: its server listed its tools for this sign-in. checking: mcp-client is connecting to it. unreachable: the last check got no usable answer, or mcp-client lost the server; proved_at says whether it worked before. refused: the server took the sign-in and refused the account twice, minutes apart. unpaid: it wants the account paid for first. Absent while it needs a person, and while nothing is known.",
    })
  ),
  proved_at: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "When its server last listed its tools for this sign-in. Absent until it did.",
    })
  ),
});

// The name comes from local configuration. The revision binds the displayed row without
// exposing the server's configuration fingerprint to the page.
export const McpManualAccount = Schema.Struct({
  added_here: Schema.optionalKey(Schema.Literal(true)),
  host: Schema.optionalKey(Schema.String),
  asks_every_time: Schema.optionalKey(Schema.Literal(true)),
  server: McpServer.fields.server,
  revision: McpFingerprint,
  auth: McpManualAuth.annotate({
    description:
      "How it is signed in to. none: it is set up without a sign-in or a key and its server has asked for no browser sign-in, or its settings can't be read.",
  }),
  agents: Schema.optionalKey(McpAgents),
  owner: Schema.optionalKey(
    Schema.Literal("another_worker").annotate({
      description:
        "Another worker set it up and is the only one that can sign it in, check it or change it: what is said of it here is mcp-client's word. Absent for one of the console's own configuration.",
    })
  ),
  state: McpAccountState,
  approved: Schema.Boolean,
  pending: Schema.Boolean,
  pending_until: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "When its open sign-in ends by itself. mcp-client raises no event then, so the page reads the list again.",
    })
  ),
  actions: Schema.Array(McpManualAction),
  blocked: Schema.optionalKey(
    Schema.Literals(["guard_missing", "conflict", "unsupported", "cant_check"])
  ),
  ...McpProof.fields,
});

export const mcpAccountsCheck = defineFunction({
  callers: "app",
  description:
    "Asks an MCP account's server for its list of tools now, as that account, and keeps what came of it: no tool is called and nothing is changed. Takes the service and label of an account added here, or the server and revision of one set up by hand. checked: false when nothing was asked: it is not connected, is being asked already, its server asked to be left alone for now, or mcp-client does not answer or has no such check. For connect's own page.",
  error: Schema.Union([UnknownService, McpAccountRefused]),
  id: "connect::mcp-accounts::check",
  input: Schema.Union([
    Schema.Struct({ label: Schema.String, service: ServiceId }),
    Schema.Struct({
      revision: McpManualAccount.fields.revision,
      server: McpManualAccount.fields.server,
    }),
  ]),
  internal: true,
  // Reads how the person's own account is and keeps when; it reaches nobody else.
  onBehalf: "nobody_else",
  output: Schema.Struct({ checked: Schema.Boolean }),
  visibility: ["app"],
});

export const mcpAccountsManage = defineFunction({
  callers: "app",
  description:
    "For the Connections page. Start or end a browser sign-in, or retry an approved HTTP connection using mcp-client's existing settings. Never approves or removes a server.",
  error: Schema.Union([McpAccountRefused]),
  id: "connect::mcp-accounts::manage",
  input: Schema.Struct({
    server: McpManualAccount.fields.server,
    revision: McpManualAccount.fields.revision,
    action: McpManualAction,
  }),
  internal: true,
  observable: false,
  onBehalf: "nobody_else",
  output: Schema.Struct({ authorize_url: Schema.optionalKey(Schema.String) }),
  visibility: ["app"],
});

export class McpServerRefused extends Schema.TaggedError<McpServerRefused>()(
  "McpServerRefused",
  {
    code: Schema.Literals([
      "address_invalid",
      "not_https",
      "private_address",
      "key_in_address",
      "known_service",
      "already_there",
      "name_taken",
      "guard_missing",
      "guard_refused",
      "cant_check",
      "changed",
      "not_added",
      "incomplete",
      "not_yet",
    ]),
    service: Schema.optionalKey(ServiceId),
    reason: SaidReason,
    said: Schema.optionalKey(SaidSpec),
  }
) {
  override get message() {
    return this.reason;
  }
}

const ProposalId = Schema.NonEmptyString.check(Schema.isMaxLength(128));
const ServerAddress = Schema.String.check(Schema.isMaxLength(2048));
const Proposal = Schema.Struct({
  address: ServerAddress,
  name: Schema.NonEmptyString.check(Schema.isMaxLength(80)),
  why: Schema.NonEmptyString.check(Schema.isMaxLength(500)),
});

export const McpServerProposal = Schema.Struct({
  ...Proposal.fields,
  id: ProposalId,
  host: Schema.String,
  by: Schema.optionalKey(Schema.String),
  proposed_at: Schema.String,
});

export const mcpServersPropose = defineFunction({
  callerBound: true,
  description:
    "Suggest a public HTTPS MCP server on Connections. Give its address without a key, query or fragment, a short name and why it would help. Only the person can add it. A proposal never contacts the server.",
  error: McpServerRefused,
  id: "connect::mcp-servers::propose",
  input: Proposal,
  observable: false,
  onBehalf: "nobody_else",
  output: Schema.Union([
    Schema.Struct({
      proposed: Schema.Literal(true),
      id: ProposalId,
      host: Schema.String,
    }),
    Schema.Struct({
      proposed: Schema.Literal(false),
      because: Schema.Literals([
        "already_there",
        "already_proposed",
        "dismissed",
        "too_many",
      ]),
    }),
  ]),
  title: "Suggest an MCP server",
});

export const mcpServersAdd = defineFunction({
  callers: "app",
  description:
    "For Connections. Add the server at this address or accept one proposal. Open authorize_url for sign_in, or finish setting up a key on the MCP client page for needs_key.",
  error: McpServerRefused,
  id: "connect::mcp-servers::add",
  input: Schema.Union([
    Schema.Struct({
      address: ServerAddress,
      proposal: Schema.optionalKey(Schema.Never),
      console: Schema.optionalKey(ConsoleAddress),
    }),
    Schema.Struct({
      address: Schema.optionalKey(Schema.Never),
      proposal: ProposalId,
      console: Schema.optionalKey(ConsoleAddress),
    }),
  ]),
  internal: true,
  observable: false,
  onBehalf: "nobody_else",
  output: Schema.Union([
    Schema.Struct({
      next: Schema.Literal("sign_in"),
      server: McpServer.fields.server,
      attempt: AttemptId,
      authorize_url: Schema.String,
    }),
    Schema.Struct({
      next: Schema.Literals(["none", "needs_key"]),
      server: McpServer.fields.server,
    }),
  ]),
  visibility: ["app"],
});

export const mcpServersRemove = defineFunction({
  callers: "app",
  calledBy:
    "The person using Remove on Connections. Agents cannot remove servers.",
  description:
    "Sign out and remove a server added on Connections, only while the displayed row still matches.",
  error: McpServerRefused,
  id: "connect::mcp-servers::remove",
  input: Schema.Struct({
    revision: McpManualAccount.fields.revision,
    server: McpServer.fields.server,
  }),
  internal: true,
  observable: false,
  onBehalf: "deletes_for_good",
  output: Schema.Struct({ removed: Schema.Literal(true) }),
  visibility: ["app"],
});

export const mcpServersDismiss = defineFunction({
  callers: "app",
  description:
    "Dismiss a suggestion on Connections and keep that address off the list of suggestions for 30 days.",
  error: McpServerRefused,
  id: "connect::mcp-servers::dismiss",
  input: Schema.Struct({ proposal: ProposalId }),
  internal: true,
  observable: false,
  onBehalf: "nobody_else",
  output: Schema.Struct({ dismissed: Schema.Literal(true) }),
  visibility: ["app"],
});

/** `connect::mcp-accounts::list`: each MCP server's accounts, as the Connections page draws them. */
export const mcpAccountsList = defineFunction({
  callers: "app",
  description:
    "For connect's own page: the HTTP entries of mcp-client, those that need no sign-in included, and accounts of declared MCP services, with their state and available actions. Never a credential.",
  id: "connect::mcp-accounts::list",
  observable: false,
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({
    can_add: Schema.optionalKey(Schema.Literal(true)),
    proposed: Schema.optionalKey(Schema.Array(McpServerProposal)),
    manual: Schema.optionalKey(Schema.Array(McpManualAccount)),
    manual_status: Schema.optionalKey(Schema.Literals(["ready", "cant_check"])),
    services: Schema.Array(
      Schema.Struct({
        service: ServiceId,
        guard: Schema.Literals(["ready", "missing", "unknown"]).annotate({
          description:
            "ready: agent-guard denies agents the server's tools (guard_glob), or, in mode default_deny with mcp::* in readOnlyOnly, every one nobody opened to them. missing: it does neither, and connect approves nothing. unknown: agent-guard did not answer.",
        }),
        guard_glob: Schema.String,
        mcp_client: Schema.Literals([
          "ready",
          "cant_check",
          "unsupported",
          "not_managing",
        ]).annotate({
          description:
            "ready: mcp-client answered. cant_check: it is not running or did not answer. unsupported: it cannot keep entries for connect, so accounts are not added or removed here. not_managing: it does not let connect keep entries (not set up to, or just starting).",
        }),
        accounts: Schema.Array(
          Schema.Struct({
            label: Schema.String,
            title: Schema.optionalKey(Schema.String).annotate({
              description:
                "The name the person gave it with Rename, when they did.",
            }),
            server: Schema.String.annotate({
              description:
                "Its entry's name in mcp-client, <service>-<label>, such as example-work.",
            }),
            by: Schema.Literals(["connect", "hand", "conflict"]).annotate({
              description:
                "connect: added here. hand: set up by hand in mcp-client, shown and never changed. conflict: added here, but an entry set up by hand has its name; never acted on.",
            }),
            agents: Schema.optionalKey(McpAgents),
            state: McpAccountState,
            ...McpProof.fields,
            removal_incomplete: Schema.optionalKey(McpRemovalStep),
          })
        ),
      })
    ),
  }),
  readOnly: true,
  visibility: ["app"],
});

/** `connect::mcp-accounts::add`: a new account of an MCP server, and the address to sign it in. */
export const mcpAccountsAdd = defineFunction({
  callers: "app",
  description:
    "For connect's own page: adds an account of a declared MCP server as an entry mcp-client keeps for connect, approves exactly that entry once agent-guard holds agents back from its tools, and answers the address where the person signs it in. A label that has an account already is refused as label_taken, so two pages never sign in to one account; with resume, an account whose adding stopped picks up where it was.",
  error: Schema.Union([UnknownService, McpAccountRefused, SignInFailed]),
  id: "connect::mcp-accounts::add",
  input: Schema.Struct({
    ...McpSignInInput.fields,
    resume: Schema.optionalKey(Schema.Boolean).annotate({
      description:
        "true: go on with an account the list shows, whose adding stopped halfway. Without it, only a label no account has.",
    }),
  }),
  internal: true,
  // The person's own setup: an entry in mcp-client for their account, reaching nobody else.
  onBehalf: "nobody_else",
  observable: false,
  output: Schema.Struct({
    attempt: AttemptId,
    authorize_url: Schema.String,
    label: Schema.String,
  }),
  visibility: ["app"],
});

/** `connect::mcp-accounts::sign-in-again`: the address to sign an account connect added in again. */
export const mcpAccountsSignIn = defineFunction({
  callers: "app",
  description:
    "For connect's own page: starts mcp-client's sign-in for an account connect added, and answers its address.",
  error: Schema.Union([UnknownService, McpAccountRefused, SignInFailed]),
  id: "connect::mcp-accounts::sign-in-again",
  input: McpSignInInput,
  internal: true,
  // Starts the person's own sign-in in mcp-client; reaches nobody else.
  onBehalf: "nobody_else",
  observable: false,
  output: Schema.Struct({ attempt: AttemptId, authorize_url: Schema.String }),
  visibility: ["app"],
});

/** `connect::mcp-accounts::sign-out`: an account connect added, signed out in mcp-client. */
export const mcpAccountsSignOut = defineFunction({
  callers: "app",
  description:
    "For connect's own page: signs an account connect added out in mcp-client, which ends its session, and answers its state after.",
  error: Schema.Union([UnknownService, McpAccountRefused]),
  id: "connect::mcp-accounts::sign-out",
  input: McpAccountRef,
  internal: true,
  // Ends the person's own session in mcp-client; reaches nobody else.
  onBehalf: "nobody_else",
  output: Schema.Struct({ state: McpAccountState }),
  visibility: ["app"],
});

/** `connect::mcp-accounts::rename`: the name the page shows for an account connect added. */
export const mcpAccountsRename = defineFunction({
  callers: "app",
  description:
    "For connect's own page: keeps the name the page shows for an account connect added. Its label, its entry in mcp-client and its sign-in stay as they are. title_taken when another account of the service shows that name already, title_reserved for the service's own name, alone or with a number, unless it is this account's automatic one. Without a title it goes by its automatic one again.",
  error: Schema.Union([UnknownService, McpAccountRefused]),
  id: "connect::mcp-accounts::rename",
  input: Schema.Struct({
    ...McpAccountRef.fields,
    title: Schema.optionalKey(ShownTitle),
  }),
  internal: true,
  // The person's own name for their own account, kept by connect; it reaches nobody else.
  onBehalf: "nobody_else",
  output: Schema.Struct({ renamed: Schema.Literal(true) }),
  visibility: ["app"],
});

/** `connect::mcp-accounts::remove`: an account connect added, signed out and its entry removed. */
export const mcpAccountsRemove = defineFunction({
  callers: "app",
  description:
    "For connect's own page: signs an account connect added out, removes its mcp-client entry, and forgets it once both of mcp-client's lists say it is gone. A step that did not finish is said (removal_incomplete) and picked up again on the next try.",
  error: Schema.Union([UnknownService, McpAccountRefused]),
  id: "connect::mcp-accounts::remove",
  input: McpAccountRef,
  internal: true,
  // Removes the person's own entry in mcp-client; reaches nobody else.
  calledBy:
    "The person, by a button on the Connections page, which no agent is",
  onBehalf: "deletes_for_good",
  output: Schema.Struct({ removed: Schema.Literal(true) }),
  visibility: ["app"],
});

/**
 * `connect::accounts::device`: the facts of the device an Amazon device sign-in registered as,
 * which an Audible download's voucher is sealed for. With a voucher they open that book, so they
 * go only to the worker that registered the service, never to an agent, and stay out of traces.
 */
export const accountDevice = defineFunction({
  title: "Show an account's device details",
  callerBound: true,
  description:
    "The device facts an Amazon device sign-in registered with: Amazon's customer id, the device type and serial number. Never its tokens or keys. Only the worker that registered the service may ask (NotOwner); not for agents.",
  error: Schema.Union([
    UnknownService,
    AccountNotFound,
    NotOwner,
    RequestRefused,
    SignInRequired,
    ServiceUnavailable,
  ]),
  id: "connect::accounts::device",
  input: Schema.Struct({
    account: Schema.optionalKey(AccountLabel),
    service: ServiceId,
  }),
  output: Schema.Struct({
    customer_id: Schema.String,
    device_serial_number: Schema.String,
    device_type: Schema.String,
  }),
  // With a voucher these open a book: no observer sees the answer.
  observable: false,
  readOnly: true,
});

const DeviceStartFields = {
  account: Schema.optionalKey(Schema.String),
  again: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Renew the named sign-in only. Refuse if the account is gone or no longer uses this service.",
    })
  ),
  region: Schema.optionalKey(Schema.String),
  service: ServiceId,
};

/** The registering worker can show a device sign-in on its own page. */
export const deviceStart = defineFunction({
  title: "Start a device sign-in",
  callerBound: true,
  description:
    "Start an IAM Identity Center sign-in for the service's own page. Only the registering worker may ask.",
  error: Schema.Union([UnknownService, NotOwner, SignInFailed, NameTaken]),
  id: "connect::accounts::device-start",
  input: Schema.Struct({ ...DeviceStartFields, site: Schema.String }),
  observable: false,
  onBehalf: "nobody_else",
  output: Schema.Struct({
    account: AccountLabel,
    attempt: Schema.String,
    code: Schema.String,
    expires_at: ExpiresAt,
    link: Schema.String,
  }),
});

/** The Connections page shows a sign-in by code on the service's own row. */
export const codeSignIn = defineFunction({
  callers: "app",
  description:
    "Start a sign-in the person approves with a code on the provider's site, for its row on Connections: an IAM Identity Center service's, a service's own by PIN, or an Amazon device's. Returns the code, what the person does with it, the provider's link and the attempt to follow.",
  error: deviceStart.error,
  id: "connect::accounts::code-sign-in",
  input: Schema.Struct({
    ...DeviceStartFields,
    console: Schema.optionalKey(ConsoleAddress),
    // Only a service whose address is each account's own asks for one, and only for a new account.
    site: Schema.optionalKey(Schema.String),
  }),
  internal: true,
  observable: false,
  onBehalf: "nobody_else",
  output: Schema.Struct({
    account: AccountLabel,
    attempt: AttemptId,
    code: Schema.String,
    link: Schema.String,
    use: Schema.Literals(["check", "enter", "if_asked"]).annotate({
      description:
        "What the person does with the code at link: check that the page shows it, enter it there, or enter it only if asked.",
    }),
  }),
  visibility: ["app"],
});

export const deviceState = defineFunction({
  title: "Check a device sign-in",
  callerBound: true,
  description:
    "Read a device sign-in for this IAM Identity Center service, as its registering worker.",
  error: Schema.Union([UnknownService, NotOwner, SignInFailed]),
  id: "connect::accounts::device-state",
  input: Schema.Struct({ attempt: Schema.String, service: ServiceId }),
  observable: false,
  output: Schema.Struct({
    account: Schema.optionalKey(AccountLabel),
    reason: Schema.optionalKey(SaidReason),
    state: Schema.Literals(["waiting", "connected", "failed", "over"]),
  }),
  readOnly: true,
});

const KeyRevision = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "The revision received with the key from auth::get_token. Connect ignores key reports without the current revision.",
  })
);

export const reportAccount = defineFunction({
  title: "Report whether an account works",
  callerBound: true,
  description:
    "A service's own worker says whether one of its accounts works, for the key revision it tested (auth.checked_by: worker) or an account its own steps signed in (auth.type: worker_steps): not ok sets the account to needs a sign-in, which the Accounts page shows in connect's words, but for an account its own steps signed in that was not reached or is held back, which stays signed in; ok sets it connected. Only the worker that registered the service may call it.",
  error: Schema.Union([UnknownService, AccountNotFound, NotOwner]),
  id: "connect::accounts::report",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account: AccountLabel,
    ends_at: Schema.optionalKey(
      Schema.String.check(
        Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u)
      ).annotate({
        description:
          "With ok: true, for an account its own steps signed in: when the service will end it (ISO 8601) unless the person opens the service's app on their phone. Left out, it has no known end.",
      })
    ),
    key_revision: KeyRevision,
    kind: Schema.optionalKey(
      Schema.Literals([
        "sign_in_again",
        "permission_missing",
        "service_unavailable",
        "held_by_service",
      ]).annotate({
        description:
          "What is wrong, as one of connect's own kinds: the key or sign-in is no longer accepted (sign_in_again), it lacks a permission the worker needs (permission_missing), the service could not be reached (service_unavailable), or the service holds the account back until its person has seen to it there (held_by_service). The row says what to do in connect's words for it. The last two take no sign-in from an account its own steps signed in.",
      })
    ),
    ok: Schema.Boolean,
    reason: Schema.optionalKey(
      Schema.String.check(Schema.isMaxLength(300)).annotate({
        description:
          "Why it does not work, such as the vault iii secrets was not found. Never a value. Connect keeps and shows its own sentence, not this one, since a worker's words may pass on its service's.",
      })
    ),
    service: ServiceId,
  }),
  output: Account,
});

/** A worker starts sign-in on the Connections page and has no sign-in URL. */
export class StepAccountNotFound extends Schema.TaggedError<StepAccountNotFound>()(
  "AccountNotFound",
  {
    account: Schema.optionalKey(Schema.String),
    available: Schema.Array(Schema.String),
    reason: SaidReason,
    said: SaidSpec,
    service: Schema.String,
  }
) {
  override get message() {
    if (this.account !== undefined) {
      return `No ${this.service} account is called ${this.account}. ${this.reason}`;
    }
    return this.available.length === 0
      ? `No ${this.service} account is connected. ${this.reason}`
      : `No ${this.service} account is the default, so name one: ${this.available.join(", ")}.`;
  }
}

export const getAccount = defineFunction({
  title: "Show an account",
  description:
    "Returns the named account or the default. A name is an account, or the title its person gave it; the answer's account is the one that stays. Name the account when no default is set and there are several. Worker-driven rows omit identity because a login can be a private phone number.",
  error: Schema.Union([UnknownService, AccountNotFound, StepAccountNotFound]),
  id: "connect::accounts::get",
  input: AccountRef,
  output: Schema.Union([AccountWithId, StepAccountRow]),
  readOnly: true,
});

/**
 * `connect::accounts::get-by-id`: `connect::accounts::get` for a caller that must not depend on what
 * an account is called now.
 */
export const getAccountById = defineFunction({
  title: "Show an account by its id",
  description:
    "Returns the account with this id, whatever it is called now. An id no account has is ExactAccountRefused, never the default account; while connect cannot read every account of the suite, an id it does not find is AccountsUnreadable instead.",
  error: Schema.Union([
    UnknownService,
    ExactAccountRefused,
    AccountsUnreadable,
  ]),
  id: "connect::accounts::get-by-id",
  input: Schema.Struct({ ...AccountById.fields, service: ServiceId }),
  output: AccountWithId,
  readOnly: true,
});

export const importAccount = defineFunction({
  title: "Bring in an account from elsewhere",
  description:
    "Brings in an account signed in elsewhere, in another product, so the person does not sign in again: the refresh token is named by reference (secret://NAME), put there by whoever exported it, and must belong to a client listed for this service and site by connect::clients::list. Connect renews it once, asks the service who it is, keeps the account as if it had been signed in here, and removes the imported copy. For operators; not for agents.",
  error: Schema.Union([UnknownService, SignInFailed]),
  id: "connect::accounts::import",
  // Only the Accounts page (and connect itself): another worker, an agent's session and iii call are refused.
  callers: "app",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account: Schema.optionalKey(AccountLabel),
    client_id: Schema.String.annotate({
      description:
        "The OAuth app the refresh token was issued to: a refresh token works only with it.",
    }),
    labels: Schema.optionalKey(Schema.Array(AccountLabel)),
    refresh_token: SecretReference.annotate({
      description:
        "Where the exported refresh token was put. Never the token itself.",
    }),
    service: ServiceId.annotate({
      description: "The suite, or any service of it.",
    }),
    site: Schema.optionalKey(Schema.String),
  }),
  output: Account,
});

/** One thing an import needs, as a dry run finds it. */
const ImportCheck = Schema.Struct({
  check: Schema.Literals(["service", "app", "export", "account"]).annotate({
    description:
      "service: it signs in with OAuth. app: the OAuth app set here is the one the token was issued to. export: the export is named for an import, stored, and nobody's key or app secret. account: the name and site are free, or this account's own.",
  }),
  detail: Schema.String,
  ok: Schema.Boolean,
});

export const checkImport = defineFunction({
  title: "Check an account before bringing it in",
  description:
    "A dry run of connect::accounts::import: checks what the import needs (the service, the OAuth app, the export, the account's name and site) and says what it would do, without renewing the token or sending anything to the service. Shows no token or secret.",
  error: Schema.Union([UnknownService]),
  id: "connect::accounts::import-check",
  input: Schema.Struct({
    account: Schema.optionalKey(AccountLabel),
    client_id: Schema.String,
    refresh_token: SecretReference,
    service: ServiceId,
    site: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    account: AccountLabel,
    checks: Schema.Array(ImportCheck),
    ready: Schema.Boolean.annotate({
      description:
        "Every check passed: the import would renew the token and ask the service who it is.",
    }),
    replaces: Schema.Boolean.annotate({
      description:
        "An account by that name is connected: the import replaces its sign-in, only if the same person signed in.",
    }),
    rotating: Schema.Boolean.annotate({
      description:
        "The service replaces its refresh token at every renewal: the import makes the other system's copy stop working.",
    }),
    service: ServiceId.annotate({
      description: "The suite the account belongs to.",
    }),
    site: Schema.optionalKey(Schema.String),
  }),
  readOnly: true,
});

export const labelAccount = defineFunction({
  title: "Label an account",
  description:
    "Sets the labels of one account, such as personal or work, replacing the ones it had.",
  error: Schema.Union([UnknownService, AccountNotFound]),
  id: "connect::accounts::label",
  // Only the Accounts page (and connect itself): another worker, an agent's session and iii call are refused.
  callers: "app",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account: AccountLabel,
    labels: Schema.Array(AccountLabel),
    service: ServiceId,
  }),
  output: Account,
});

export const leaveOutServices = defineFunction({
  title: "Leave services out of an account",
  description:
    "Keeps which of a suite's services the person leaves out for one account, replacing what was left out before. One of them that is on goes off at once: connect sends no request of it any more, and takes back what it had handed on for it. A sign-in kept apart with nothing left on is removed. It turns nothing on, and refuses to leave the account with nothing on.",
  error: Schema.Union([
    UnknownService,
    AccountNotFound,
    ServiceUnavailable,
    SignInFailed,
  ]),
  id: "connect::accounts::leave-out",
  // Only the Connections page: another worker, an agent's session and iii call are refused.
  callers: "app",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account: AccountLabel,
    left_out: Schema.Array(ServiceId).check(Schema.isMaxLength(64)),
    service: ServiceId,
  }),
  output: Account,
});

export const chooseAgentsWay = defineFunction({
  title: "Choose how agents use an account",
  description:
    "Save how agents use this account and what they do when a tool is missing or turned off. Choosing tools starts taking back copies and deliveries of the ordinary sign-in. The answer counts those still pending.",
  error: Schema.Union([
    UnknownService,
    AccountNotFound,
    ServiceUnavailable,
    SignInFailed,
  ]),
  id: "connect::accounts::agents-way",
  callers: "app",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    ...AgentsWayFields.fields,
    ...AccountById.fields,
    account: AccountLabel,
    service: ServiceId,
  }),
  output: Schema.Struct({
    ...AgentsWayFields.fields,
    still_out: Schema.Struct({
      copies: Schema.NullOr(Schema.Int),
      deliveries: Schema.NullOr(Schema.Int),
    }).annotate({
      description:
        "Copies and deliveries of this account's sign-in still to take back. A null count means Connect could not check it. Connect tries again at the next check.",
    }),
  }),
});

export class NotInList extends Schema.TaggedError<NotInList>()(
  "NotInList",
  {}
) {
  override readonly message =
    "That change is no longer in the list. Read the list again.";
}

export const agentsWaySeen = defineFunction({
  title: "Mark a change for agents as seen",
  id: "connect::accounts::agents-way-seen",
  description:
    "Mark this change towards the API and all earlier ones on this account as seen.",
  callers: "app",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    ...AccountById.fields,
    account: AccountLabel,
    service: ServiceId,
    at: Schema.String,
  }),
  error: Schema.Union([
    UnknownService,
    AccountNotFound,
    ServiceUnavailable,
    SignInFailed,
    NotInList,
  ]),
  output: Schema.Struct({}),
});

/** A client's name as the person gives it: connect's name rules. */
const ClientName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9 .&'+()-]{1,48}$/u),
  Schema.makeFilter((value: string) =>
    value.trim() === "" ? "a client's name is not blank" : undefined
  )
).annotate({
  description:
    "A name for the client, unique within its suite: 1 to 48 letters, digits, spaces and .&'+()-",
});

const ClientState = Schema.Struct({
  agents: Schema.optionalKey(
    Schema.Struct({
      client_id: Schema.optionalKey(Schema.String),
      how: Schema.String.annotate({
        description: "How it is made at the service, for the person.",
      }),
      secret_set: Schema.Boolean,
    }).annotate({
      description:
        "Its second client, marked for agents at the service, which only a sign-in for agents uses. Present where the suite's apps may have one here; without client_id none is set.",
    })
  ),
  first_sign_ins: Schema.optionalKey(
    Schema.Array(ProviderReview).annotate({
      description:
        "What the Connect button can confirm for a first account, by service. Contains no authorization URL or OAuth state.",
    })
  ),
  site: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The site label or host this client belongs to, when its saved sign-in still matches the service's site template.",
    })
  ),
  client_id: Schema.optionalKey(Schema.String),
  client_ref: Schema.optionalKey(
    ClientRef.annotate({
      description:
        "The client this row is, by connect's own id: give it to connect::accounts::sign-in, connect::clients::update and connect::clients::remove. Absent on a suite's row when it has no client.",
    })
  ),
  name: Schema.String.annotate({
    description: "The client's name, or the suite name when it has no client.",
  }),
  default: Schema.Boolean.annotate({
    description:
      "Whether a new sign-in at this client's site uses it when no client is chosen.",
  }),
  secret_set: Schema.Boolean.annotate({
    description: "Whether this client has a secret configured.",
  }),
  accounts_bound: Schema.Array(AccountLabel).annotate({
    description: "The accounts that signed in with this client, by label.",
  }),
  next_redirect_uri: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The planned callback from next_public_url, only when explicitly configured. Sign-ins still use redirect_uri.",
    })
  ),
  redirect_changed: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "Present only when the recorded callback is known and differs from the active one.",
    })
  ),
  redirect_uri: Schema.String.annotate({
    description:
      "The active callback Connect sends now. Add it to the app's allowed redirect URIs.",
  }),
  registered_redirect_uri: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The callback active when this app was given to Connect, if recorded. Only the provider knows which addresses it allows.",
    })
  ),
  services: Schema.Array(ServiceId),
  state: Schema.Literals(["set", "registers_itself", "needed"]).annotate({
    description:
      "set: the operator gave this client. registers_itself: the suite has no client and needs none. needed: the suite has no client, and nobody can sign in until one is added.",
  }),
  suite: ServiceId,
});

/** A write answers for a particular client, never a suite awaiting setup. */
const NamedClient = Schema.Struct({
  ...ClientState.fields,
  client_id: Schema.String,
  client_ref: ClientRef,
});

/** A client secret as pasted: not blank, and no longer than a key may be. */
const PastedSecret = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MOST_KEY_LENGTH),
  Schema.makeFilter((value: string) =>
    value.trim() === "" ? "a client secret is not blank" : undefined
  )
);

/** A client's secret as given: by reference, or pasted on connect's page. Never answered. */
const GivenClientSecret = Schema.Union([
  SecretReference,
  Schema.Struct({
    pasted: PastedSecret.annotate({
      description:
        "The client secret as the person pasted it: connect keeps it under a fresh name of its own, with itself as its only reader.",
    }),
  }),
]).annotate({
  description:
    "The client secret: a reference (secret://NAME, the name the page's field keeps it under) or, from connect's page, the value pasted. Write-only: no answer, failure or log carries it.",
});

const ClientSuite = ServiceId.annotate({
  description: "The suite, or any service of it.",
});

export const listClients = defineFunction({
  title: "List apps used for signing in",
  description:
    "Lists every OAuth client whoever runs the engine gave connect, one row per client with its name, ref, client id, whether it is the default and the accounts signed in with it, and one row for each suite with none, saying whether it still needs one. Never a secret. For operators.",
  id: "connect::clients::list",
  readOnly: true,
  input: Schema.Struct({}),
  output: Schema.Struct({ clients: Schema.Array(ClientState) }),
});

export const setClient = defineFunction({
  title: "Set the app used for signing in",
  description:
    "Sets a suite's default OAuth client (a suite such as google, or a single service): the client with this ID becomes the default or a new one is added. Pending sign-ins and existing accounts keep their client. Everyone on the engine then signs in with one click. The client secret is named by reference and never passed. For operators; not for agents.",
  error: Schema.Union([UnknownService, ServiceRejected]),
  id: "connect::clients::set",
  // Only the Accounts page (and connect itself): another worker, an agent's session and iii call are refused.
  callers: "app",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    client_id: Schema.String,
    client_secret: Schema.optionalKey(SecretReference),
    service: ServiceId.annotate({
      description: "The suite, or any service of it.",
    }),
    site: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "For a service whose address is each account's own: the site the app was registered at. Accounts at other sites do not get it.",
      })
    ),
  }),
  output: NamedClient,
});

/**
 * `connect::clients::keep-secret`: the Connections page's form for an OAuth app with its client
 * secret. Connect binds a fresh name of its own to that app and where it signs in, stores the value
 * under it, and sets the app with it in the same call. It deletes nothing: a secret a later save
 * displaced or a failed save left stays in the secret store until it is removed there.
 */
export const keepClientSecretFn = defineFunction({
  callers: "app",
  description:
    "Sets an OAuth app given on connect's page with its client secret: connect binds a fresh name of its own to that app and where it signs in, stores the secret under it and sets the app with it in one step. It deletes nothing; a secret left by a failed or a later save stays in the secret store. For connect's own page.",
  error: Schema.Union([UnknownService, ServiceRejected]),
  id: "connect::clients::keep-secret",
  input: Schema.Struct({
    client_id: Schema.String,
    secret: PastedSecret.annotate({
      description: "The client secret as the person pasted it.",
    }),
    service: ServiceId.annotate({
      description: "The suite, or any service of it.",
    }),
    site: Schema.optionalKey(Schema.String),
  }),
  internal: true,
  observable: false,
  onBehalf: "nobody_else",
  output: NamedClient,
  visibility: ["app"],
});

/**
 * `connect::clients::add`: one more OAuth client for a suite, under a name the person gives. It may
 * carry a pasted secret, so nobody observes it and the page alone calls it.
 */
export const addClient = defineFunction({
  callers: "app",
  description:
    "Adds an OAuth client to a suite under a name the person gives, with the client id the service issued and its secret (by reference, or pasted on connect's page). The first client at a sign-in address, or one added with make_default, is the default for new sign-ins. Accounts already signed in keep their own client. For connect's own page.",
  error: Schema.Union([UnknownService, ServiceRejected]),
  id: "connect::clients::add",
  input: Schema.Struct({
    client_id: Schema.String.check(Schema.isMinLength(1)),
    make_default: Schema.optionalKey(Schema.Boolean),
    name: ClientName,
    secret: Schema.optionalKey(GivenClientSecret),
    site: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "For a service whose address is each account's own: the site the client was registered at.",
      })
    ),
    suite: ClientSuite,
  }),
  internal: true,
  observable: false,
  onBehalf: "nobody_else",
  output: NamedClient,
  visibility: ["app"],
});

/**
 * `connect::clients::update`: a client's name, client id, secret or default changed. A client id
 * is the client's identity at the service, so it changes only on a client no account signed in
 * with.
 */
export const updateClient = defineFunction({
  callers: "app",
  description:
    "Changes one OAuth client of a suite: its name, its client for agents where the suite's apps may have one, its secret (accounts keep working and renew with the new secret), whether it is the default, or its client id, which is refused while any account signed in with it: add a new client instead. A change that fails leaves the client as it was. For connect's own page.",
  error: Schema.Union([UnknownService, ServiceRejected]),
  id: "connect::clients::update",
  input: Schema.Struct({
    agents: Schema.optionalKey(
      Schema.Union([
        Schema.Struct({
          client_id: Schema.String.check(Schema.isMinLength(1)),
          secret: Schema.optionalKey(GivenClientSecret),
        }),
        Schema.Literal("remove"),
      ]).annotate({
        description:
          "The app's second client, marked for agents at the service. Its id is no other client's, this one's own included, and stays while an account is signed in for agents with it; without secret the one it has is kept. remove takes it off the app, refused while an account is signed in for agents with it; its secret stays in the secret store.",
      })
    ),
    client_id: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
    client_ref: ClientRef,
    make_default: Schema.optionalKey(Schema.Literal(true)),
    name: Schema.optionalKey(ClientName),
    secret: Schema.optionalKey(GivenClientSecret),
    suite: ClientSuite,
  }),
  internal: true,
  observable: false,
  onBehalf: "nobody_else",
  output: NamedClient,
  visibility: ["app"],
});

/** `connect::clients::remove`: a client no account signed in with, removed. */
export const removeClient = defineFunction({
  callers: "app",
  description:
    "Removes one OAuth client of a suite, refused while any account signed in with it (connect::clients::list names them). Its secret stays in the secret store. For connect's own page.",
  error: Schema.Union([UnknownService, ServiceRejected]),
  id: "connect::clients::remove",
  input: Schema.Struct({ client_ref: ClientRef, suite: ClientSuite }),
  keeps:
    "Its secret stays in the secret store, no account signs in with it, and it can be set again.",
  onBehalf: "nobody_else",
  output: Schema.Struct({ client_ref: ClientRef, suite: ServiceId }),
  visibility: ["app"],
});

/** Why a web account's sign-in cannot start now, as connect names it. */
export const WebNotReady = Schema.Literals([
  "unknown_site",
  "route_unavailable",
  "browser_unavailable",
  "no_keeper",
  "not_answered",
  "other",
]).annotate({
  description:
    "unknown_site: no worker has described the site; route_unavailable: the route it needs is not up; browser_unavailable: iii's browser does not answer; no_keeper: the worker that keeps web sessions is not running; not_answered: it did not answer; other: it cannot start one now.",
});

/**
 * Why the route a web account's site goes out through is not up, with route_unavailable: from
 * web-sessions' code, with unfamiliar codes reported as unknown.
 */
export const WebRouteState = Schema.Literals([
  "not_set_up",
  "down",
  "exit_offline",
  "starting",
  "no_tailscale",
  "browser_takes_no_proxy",
  "elsewhere",
  "unknown",
]).annotate({
  description:
    "not_set_up: the server's connection to the exit node is not set up; down: that connection is not up, cause not stated; exit_offline: the exit node itself is offline; starting: the connection is starting; no_tailscale: Tailscale on the server does not answer; browser_takes_no_proxy: iii's browser here cannot go out through it; elsewhere: the site is set to sign in from another device; unknown: connect does not recognize the route state.",
});

/** Whether a web account's sign-in can start now, and what the row offers when it can. */
const WebReadiness = {
  ready: Schema.Boolean,
  reason: Schema.optionalKey(
    SaidReason.annotate({ description: "Why not, in connect's words." })
  ),
  default_home: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The site's first origin when absent from homes. Select it by omitting origin.",
    })
  ),
  homes: Schema.optionalKey(Schema.Array(Schema.String)),
  own_hosts: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description:
        "The hosts whose cookies make up a sign-in the person can bring from their own browser. Left out where they cannot.",
    })
  ),
  own_line: Schema.optionalKey(
    Schema.Struct({ host: Schema.String, name: Schema.String }).annotate({
      description:
        "Which request of the site's pages to copy, by the last part of its path and its host, where a page's own holds none of the sign-in. Left out where any page's will do.",
    })
  ),
  apps: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        account: AccountLabel,
        website: Schema.optionalKey(AccountLabel),
      })
    )
  ),
  why: Schema.optionalKey(WebNotReady),
  route_state: Schema.optionalKey(WebRouteState),
  route: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The site's egress route from web-sessions, such as home, when the name is plain enough to show on the page.",
    })
  ),
  tailscale: Schema.optionalKey(
    Schema.Struct({
      configuration_id: Schema.String.annotate({
        description: "The id of the tailscale worker's settings entry.",
      }),
      page: Schema.Literal(true).annotate({
        description: "The tailscale worker has a console page.",
      }),
    }).annotate({
      description:
        "Present with a route state when tailscale answers its configuration id.",
    })
  ),
};

/**
 * `connect::accounts::web-can-sign-in`: whether the Connections page can offer a web account's
 * sign-in now, and if not, why in connect's words. web-sessions' own words are never passed on.
 */
export const webCanSignInFn = defineFunction({
  callers: "app",
  description:
    "Whether a web account's sign-in can start now, from connect's page: the worker that keeps web sessions runs, the site is described and iii's browser answers. If not, why, in connect's words. Changes nothing. For connect's own page.",
  error: Schema.Union([UnknownService, SignInFailed]),
  id: "connect::accounts::web-can-sign-in",
  input: Schema.Struct({ service: ServiceId }),
  internal: true,
  output: Schema.Struct(WebReadiness),
  readOnly: true,
  visibility: ["app"],
});

/**
 * `connect::accounts::web-sign-in`: the Connections page's sign-in of a web account. Connect keeps
 * the account waiting for its sign-in and has web-sessions start it in a private tab of iii's
 * Browser app, which the page opens beside it; the account is taken back when that cannot start.
 */
export const webSignInFn = defineFunction({
  callers: "app",
  description:
    "Starts signing a web account in from connect's page: connect keeps the account waiting and the worker that keeps web sessions opens a private tab in iii's Browser app, where the person signs in. Signing a connected account in again replaces its session. For connect's own page.",
  error: Schema.Union([UnknownService, SignInFailed]),
  id: "connect::accounts::web-sign-in",
  input: Schema.Struct({
    app_account: Schema.optionalKey(
      AccountLabel.annotate({
        description:
          "The app account to link to a new website account. Reconnecting keeps the existing link.",
      })
    ),
    origin: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "An exact sign-in home offered by web-can-sign-in. Omit for the first website.",
      })
    ),
    again: Schema.optionalKey(Schema.Boolean),
    account: Schema.optionalKey(AccountLabel),
    service: ServiceId,
  }),
  internal: true,
  // Keeps the person's own account and starts their own sign-in; it reaches nobody else.
  onBehalf: "nobody_else",
  output: Schema.Struct({
    account: AccountLabel,
    attempt: AttemptId,
    expires_at: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "When the tab stops waiting (ISO 8601): the account needs a sign-in again if it was not finished by then.",
      })
    ),
    sign_in: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "The sign-in that waits for the person, as the list names it (signing_in.id): what connect::accounts::web-cancel ends, also before the page has read the list.",
      })
    ),
    state: Schema.Literals(["connected", "signing_in"]),
    tab: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "The Browser app's session the person signs in in, which the page opens.",
      })
    ),
  }),
  visibility: ["app"],
});

/** A cookie of the person's own browser, as the page read it. Never kept, logged or answered. */
export const OwnCookie = Schema.Struct({
  domain: Schema.NonEmptyString,
  expires: Schema.optionalKey(Schema.Finite),
  host_only: Schema.Boolean,
  http_only: Schema.optionalKey(Schema.Boolean),
  name: Schema.NonEmptyString,
  path: Schema.optionalKey(Schema.String),
  same_site: Schema.optionalKey(Schema.String),
  secure: Schema.optionalKey(Schema.Boolean),
  value: Schema.String,
});

/** Why a sign-in the person brought was not taken, as a code the page has words for. */
export const OwnSignInWhy = Schema.Literals([
  "asks_more",
  "no_cookies",
  "not_checked",
  "signed_out",
]);

/**
 * `connect::accounts::own-sign-in`: takes over the sign-in the person has in their own browser, for a
 * site that refuses a new one in iii's. web-sessions tries it once. Nothing is made, changed or ended
 * before `connect::accounts::own-sign-in-yes`. The cookies pass through and are kept nowhere here.
 */
export const ownSignInFn = defineFunction({
  callers: "app",
  description:
    "Tries a website sign-in the person brought from their own browser, from connect's page: the site is asked once, and the answer says whose account it is, for the person to confirm. Nothing is connected yet. For connect's own page.",
  error: Schema.Union([UnknownService, SignInFailed]),
  id: "connect::accounts::own-sign-in",
  input: Schema.Struct({
    app_account: Schema.optionalKey(
      AccountLabel.annotate({
        description: "The app account a new website account goes with.",
      })
    ),
    account: Schema.optionalKey(
      AccountLabel.annotate({
        description:
          "The account it is for: one that is there, or a new one's name. Left out only for a service's first account, never for its default.",
      })
    ),
    // iii's SDK blanks a field with `secret` in its name wherever it does record inputs.
    secret_cookies: Schema.Array(OwnCookie).check(Schema.isMaxLength(400)),
    origin: Schema.optionalKey(Schema.String),
    service: ServiceId,
  }),
  internal: true,
  // A cookie works as a sign-in for as long as it lives.
  observable: false,
  // The person's own sign-in, into their own account here; it reaches nobody else.
  onBehalf: "nobody_else",
  output: Schema.Union([
    Schema.Struct({
      account: AccountLabel,
      before: Schema.Literals(["new", "same", "other", "unknown"]).annotate({
        description:
          "Whose the account was until now: new, never signed in; same or other, by the names the site gave; unknown, one of them is missing.",
      }),
      expires_at: Schema.String,
      name: Schema.optionalKey(
        Schema.String.annotate({
          description: "Whose account it is, as the site itself says.",
        })
      ),
      outcome: Schema.Literal("ask"),
      sign_in: Schema.String.annotate({
        description: "What own-sign-in-yes or own-sign-in-no answers.",
      }),
    }),
    Schema.Struct({ outcome: Schema.Literal("refused"), why: OwnSignInWhy }),
  ]),
  visibility: ["app"],
});

const OwnAsked = {
  account: AccountLabel,
  service: ServiceId,
  sign_in: Schema.NonEmptyString,
};

/** `connect::accounts::own-sign-in-yes`: the person says that a brought sign-in's account is theirs. */
export const ownSignInYesFn = defineFunction({
  callers: "app",
  description:
    "The person's yes to whose account a sign-in from their own browser is: the account is connected with it, and one it has open in a tab ends. For connect's own page.",
  error: Schema.Union([UnknownService, SignInFailed]),
  id: "connect::accounts::own-sign-in-yes",
  input: Schema.Struct({
    ...OwnAsked,
    app_account: Schema.optionalKey(
      AccountLabel.annotate({
        description: "The app account to link a new website account to.",
      })
    ),
    named: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description: "The new account's name was asked for, not connect's own.",
      })
    ),
  }),
  internal: true,
  // The person's own sign-in, into their own account here; it reaches nobody else.
  onBehalf: "nobody_else",
  output: Schema.Struct({
    connected: Schema.Boolean.annotate({
      description: "False when it no longer waits: bring it again.",
    }),
  }),
  visibility: ["app"],
});

/** `connect::accounts::own-sign-in-no`: a no, or the page that asked is gone: it is forgotten. */
export const ownSignInNoFn = defineFunction({
  callers: "app",
  description:
    "The person's no to whose account a sign-in from their own browser is: it is forgotten, and everything stays as it was. For connect's own page.",
  error: Schema.Union([UnknownService, SignInFailed]),
  id: "connect::accounts::own-sign-in-no",
  input: Schema.Struct(OwnAsked),
  internal: true,
  // Forgets what the person just handed over; nothing of it was saved.
  onBehalf: "nobody_else",
  output: Schema.Struct({ dropped: Schema.Boolean }),
  visibility: ["app"],
});

/**
 * `connect::accounts::web-continue`: Continue on the Connections page's row, as the banner in the
 * sign-in's tab does.
 */
export const webContinueFn = defineFunction({
  callers: "app",
  description:
    "Presses “I'm signed in” on a web account's waiting sign-in, once the person has signed in in iii's Browser app: the account then turns connected or needs a sign-in. For connect's own page.",
  error: Schema.Union([UnknownService, SignInFailed]),
  id: "connect::accounts::web-continue",
  input: Schema.Struct({ account: AccountLabel, service: ServiceId }),
  internal: true,
  // Ends the person's own sign-in; it reaches nobody else.
  onBehalf: "nobody_else",
  output: Schema.Struct({
    checking: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description:
          "Nothing waited for Continue because the sign-in is still being checked: its result is on its way.",
      })
    ),
    continued: Schema.Boolean.annotate({
      description: "False when no sign-in of that account was waiting.",
    }),
  }),
  visibility: ["app"],
});

/** One web account, as its row on the Connections page names it. */
export const AccountAt = Schema.Struct({
  account: AccountLabel,
  service: ServiceId,
});

/**
 * `connect::accounts::web-check`: Check again on the row of a web account whose sign-in could not
 * be confirmed.
 */
export const webCheckFn = defineFunction({
  callers: "app",
  description:
    "Checks again a web account's sign-in that could not be confirmed, in a tab of its own: the account turns connected, still cannot be confirmed, or needs a new sign-in. An account that is connected keeps its own session unless the site confirms the kept one; dropped says that one is no good and the account goes on. Nothing is checked while another sign-in of the account is open or a check of it runs. For connect's own page.",
  error: Schema.Union([UnknownService, SignInFailed]),
  id: "connect::accounts::web-check",
  input: AccountAt,
  internal: true,
  // Looks at the person's own sign-in; it reaches nobody else.
  onBehalf: "nobody_else",
  output: Schema.Struct({
    retry_after_s: Schema.optionalKey(
      Schema.Int.annotate({
        description: "With too_soon, the seconds until it can be checked.",
      })
    ),
    state: Schema.Literals([
      "connected",
      "dropped",
      "not_confirmed",
      "needs_sign_in",
      "signing_in",
      "still_checking",
      "too_soon",
    ]).annotate({
      description:
        "still_checking: the check goes on, and the list says when it is done.",
    }),
  }),
  visibility: ["app"],
});

/** `connect::accounts::web-discard`: Discard beside Check again. */
export const webDiscardFn = defineFunction({
  callers: "app",
  description:
    "Discards a web account's sign-in that could not be confirmed. The account is connected on an older session where that still works. For connect's own page.",
  error: Schema.Union([UnknownService, SignInFailed]),
  id: "connect::accounts::web-discard",
  input: AccountAt,
  internal: true,
  // Drops the person's own unfinished sign-in; it reaches nobody else.
  keeps:
    "Only a sign-in the site never confirmed goes; the account's own session stays.",
  onBehalf: "nobody_else",
  output: Schema.Struct({
    discarded: Schema.Boolean.annotate({
      description: "False when no such sign-in was kept.",
    }),
  }),
  visibility: ["app"],
});

/** `connect::accounts::web-cancel`: Cancel on an account's open website sign-in. */
export const webCancelFn = defineFunction({
  callers: "app",
  description:
    "Ends the open sign-in of a web account and closes its tab, because the person chose to stop. An account that was there before stays as it was: connected, or needing its person for the same reason. Only a sign-in that made its account, while no session was ever placed for it, ends the account too. For connect's own page.",
  error: UnknownService,
  id: "connect::accounts::web-cancel",
  input: Schema.Struct({
    ...AccountAt.fields,
    sign_in: Schema.String.annotate({
      description: "The sign-in the page showed: signing_in.id in the list.",
    }),
  }),
  internal: true,
  keeps:
    "Only a sign-in that never finished ends; an account that ever had a session stays.",
  // Ends the person's own unfinished sign-in; it reaches nobody else.
  onBehalf: "nobody_else",
  output: Schema.Struct({
    cancelled: Schema.Boolean.annotate({
      description:
        "False when the sign-in was not ended: it is over, was replaced, is being checked or saved, or web-sessions could not end it.",
    }),
  }),
  visibility: ["app"],
});

/**
 * Why a sign-in does not open in iii's browser, by code: the page then opens it in a new tab as
 * before, and says why unless the code is `not_oauth`, which is no failure.
 */
export const NotHere = Schema.Literals([
  "not_oauth",
  "no_pkce",
  "not_configured",
  "no_browser",
  "unsupported",
  "not_allowed",
  "unknown",
  "moved",
  "other",
]).annotate({
  description:
    "not_oauth: the service does not sign in through a consent page that comes back to connect (a key, a code, a site's own pages); no_pkce: the service does not say it checks the PKCE verifier (its description's auth.checks_pkce is false); not_configured: connect's public_url is not an https address it can send the service back to; no_browser: iii's browser does not run; unsupported: iii's browser has no sign-in tabs that connect can close; not_allowed: iii's browser would not open one for connect, as when its operator has not listed connect's path for it; unknown: iii's browser did not say; moved: a service the sign-in asks for moved and the person confirms that on connect's own page; other: it cannot start here now.",
});

/** Whether a service's sign-in can open in iii's browser now. */
const HereReadiness = {
  ready: Schema.Boolean,
  reason: Schema.optionalKey(
    SaidReason.annotate({ description: "Why not, in connect's words." })
  ),
  why: Schema.optionalKey(NotHere),
};

/**
 * `connect::accounts::can-sign-in-here`: whether the Connections page can open a service's
 * sign-in in iii's browser, asked before the click, so a click that cannot opens a tab at once.
 */
export const canSignInHereFn = defineFunction({
  callers: "app",
  description:
    "Whether a service's sign-in can open in iii's browser from connect's page: it signs in through a consent page, connect's public_url is https, and iii's browser says it would open a sign-in tab for connect's path. If not, why, in connect's words. Changes nothing. For connect's own page.",
  error: UnknownService,
  id: "connect::accounts::can-sign-in-here",
  input: Schema.Struct({ service: ServiceId }),
  internal: true,
  output: Schema.Struct(HereReadiness),
  readOnly: true,
  visibility: ["app"],
});

/** More services than one engine offers; a page's list is never cut. */
const MOST_ROWS = 1000;
const Asked = Schema.optionalKey(
  Schema.Array(ServiceId).check(Schema.isMaxLength(MOST_ROWS))
);

/**
 * `connect::accounts::sign-in-readiness`: can-sign-in-here and web-can-sign-in for every row of the
 * Connections page in one call.
 */
export const signInReadiness = defineFunction({
  callers: "app",
  description:
    "Whether the sign-ins of many services can start from connect's page, in one call: for those in here, whether they can open in iii's browser (as can-sign-in-here answers one), and for those in web, whether a web account's sign-in can start (as web-can-sign-in answers one). A service connect does not know, or that is not signed in that way, is left out. Changes nothing. For connect's own page.",
  id: "connect::accounts::sign-in-readiness",
  input: Schema.Struct({ here: Asked, web: Asked }),
  internal: true,
  output: Schema.Struct({
    here: Schema.Array(Schema.Struct({ ...HereReadiness, service: ServiceId })),
    web: Schema.Array(Schema.Struct({ ...WebReadiness, service: ServiceId })),
  }),
  readOnly: true,
  visibility: ["app"],
});

/**
 * `connect::accounts::sign-in-here`: the Connections page's sign-in in iii's browser. Connect
 * starts the sign-in itself (its state and PKCE verifier stay in connect) and opens the vendor's
 * consent page in a tab of iii's browser allowed back to connect's callback only; the callback
 * finishes the sign-in and closes the tab. The page gets the tab and nothing of the sign-in.
 */
export const signInHereFn = defineFunction({
  callers: "app",
  description:
    "Starts signing an account in from connect's page, with the service's consent page in a tab of iii's browser, which the page opens beside it: the person's own browser profile, so their sign-ins there work, or a private tab. Connect finishes the sign-in when the service sends the tab back and then closes it; past expires_at the sign-in is forgotten and the tab closes. For connect's own page.",
  error: Schema.Union([UnknownService, SignInFailed]),
  id: "connect::accounts::sign-in-here",
  input: Schema.Struct({
    ...SignInChoice,
    confirm: Schema.optionalKey(Schema.String),
    account: Schema.optionalKey(AccountLabel),
    client_ref: Schema.optionalKey(
      ClientRef.annotate({
        description:
          "For a suite with several OAuth clients: the one to sign in with, by its ref from connect::clients::list. Left out, an account that exists signs in with the client it signed in with before, and a new one with the suite's default client. The sign-in keeps this client even if the default changes meanwhile.",
      })
    ),
    again: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Signing an existing account in again: it renews what the account has on and asks for nothing more. A service not on for the account is refused.",
      })
    ),
    private: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "A private tab, which shares no sign-in with the browser's profile: for signing in as another account of the service.",
      })
    ),
    replace: Schema.optionalKey(
      ConsentId.annotate({
        description:
          "For a declared service: the consent connect::accounts::replace-consent gave for this account's copy, which the person's yes on the page presents. It goes with this sign-in alone, and is used as it starts.",
      })
    ),
    service: ServiceId,
    site: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "For a service whose address is each account's own: the new account's.",
      })
    ),
  }),
  internal: true,
  // Starts the person's own sign-in in a tab of their own; it reaches nobody else.
  onBehalf: "nobody_else",
  output: Schema.Union([
    Schema.Struct({
      account: AccountLabel,
      attempt: AttemptId,
      expires_at: Schema.String.annotate({
        description:
          "When the sign-in runs out (ISO 8601), with the time of every page it goes through: the tab closes then at the latest. One whose first page nobody answers ends sooner, at that page's own time. A connect that restarts meanwhile keeps it.",
      }),
      outcome: Schema.Literal("opened"),
      tab: Schema.String.annotate({
        description: "iii's browser's tab, which the page opens.",
      }),
    }),
    Schema.Struct({
      outcome: Schema.Literal("elsewhere"),
      reason: SaidReason.annotate({
        description: "Why not here, in connect's words.",
      }),
      why: NotHere,
    }),
  ]),
  visibility: ["app"],
});

/** Why a request goes to a service's API on an account whose agents use the service's own tools. */
const InsteadOfTools = Schema.Union([
  Schema.Struct({
    function: FunctionWithNoTool,
    reason: Schema.Literal("no_tool"),
  }),
  Schema.Struct({ reason: Schema.Literals(["tools_off", "watch"]) }),
]);
export type InsteadOfTools = typeof InsteadOfTools.Type;

/**
 * `connect::accounts::on-sign-in-ended`: a sign-in started in iii's browser that ended at its
 * callback without connecting. It says which suite and account and how, in a word: never the
 * service's reason, never anything the callback carried.
 */
export const SignInEnded = Schema.Struct({
  redirect_mismatch: Schema.optionalKey(Schema.Literal(true)),
  app_lacks_rights: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "The service refused the rights the sign-in asks for, which its OAuth app may lack.",
    })
  ),
  not_completed: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "The service sent the person back without completing the sign-in, as it does when it refuses what was asked for. Absent when connect ended it, such as for an account connected already.",
    })
  ),
  account: AccountLabel,
  outcome: Schema.Literals(["declined", "failed"]).annotate({
    description:
      "declined: the person said no at the service; failed: the service or connect did not complete it.",
  }),
  service: ServiceId.annotate({
    description: "The suite the sign-in was for.",
  }),
  tab: Schema.String.annotate({
    description:
      "iii's browser's tab the sign-in was in, as sign-in-here answered it: which attempt ended.",
  }),
});

export const signInEnded = defineFunction({
  description:
    "Called by connect when a sign-in started in iii's browser ends at its callback without connecting: the person declined, or it did not complete. Its tab is closed. Only connect calls it; the Connections page observes it to stop waiting.",
  id: "connect::accounts::on-sign-in-ended",
  input: SignInEnded,
  output: SignInEnded,
  private: true,
});

const AttemptEnded = Schema.Struct({ attempt: AttemptId });

export const attemptEnded = defineFunction({
  description:
    "Called by connect when the tab of a sign-in started on Connections comes back, connected or not. It names the attempt alone. Only connect calls it; the Connections page observes it to ask how its sign-in ended.",
  id: "connect::accounts::on-attempt-ended",
  input: AttemptEnded,
  output: AttemptEnded,
  private: true,
});

export const accountChanged = defineFunction({
  description:
    "Called by connect when an account is connected, needs a person, or is removed. Observe it and filter on input.status to react, for example needs_sign_in. A status may be told again, such as connected once a sign-in of several pages is over, or needs_sign_in with another reason: event_id is then the same, so act once per event_id. Only connect calls it.",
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
  AnswerTooLarge,
]);

export const request = defineFunction({
  title: "Send a request as an account",
  callerBound: true,
  description:
    "Sends one HTTP request to a service's API as one of its accounts and returns the response. The token is added here and never leaves this worker; an expired one is renewed first. Service workers build their functions on it. Only the service's own worker may send, or one whoever runs the engine lists beside it (CONNECT_SENDERS); a service only its own worker reads (auth.read_by: owner) takes no list. Any other caller is refused (NotOwner, before any account is read).",
  error: Schema.Union([...RequestFailure.members, NotOwner]),
  id: "connect::request",
  input: Schema.Struct({
    account: Schema.optionalKey(AccountLabel),
    accept: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "The Accept header for this request, for an API that picks what to send by it, such as GitHub's application/vnd.github.raw. Without it, the description's, else application/json.",
      })
    ),
    answer: Schema.optionalKey(
      Schema.Literals(["json", "base64"]).annotate({
        description:
          "How the answer's body comes back: json (the default) parses JSON and passes text on as text; base64 passes the bytes on as they are, base64-encoded, for a file or an image.",
      })
    ),
    body: Schema.optionalKey(
      Schema.Unknown.annotate({ description: "Sent as JSON." })
    ),
    body_base64: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "In place of body: bytes to send as they are, base64-encoded, with content_type. For uploading a file.",
      })
    ),
    content_type: Schema.optionalKey(
      Schema.String.annotate({
        description: "The type of body_base64, such as image/png.",
      })
    ),
    headers: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.String).annotate({
        description:
          "Protocol headers this request carries, only those the service's api.send_headers names, such as mcp-session-id. Never a credential.",
      })
    ),
    instead_of_tools: Schema.optionalKey(
      InsteadOfTools.annotate({
        description:
          "The reason for using the API. The service lists a function without a tool (no_tool), the person turned tools off (tools_off), or a watch is checking for changes (watch).",
      })
    ),
    method: Schema.Literals(["GET", "POST", "PUT", "PATCH", "DELETE"]),
    params: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.String).annotate({
        description:
          "The values of path's placeholders, by name: {name} is filled with the value encoded as one segment (a / in it sent as %2F), {name*} with the value split on / and each segment encoded, {+name} with a path a caller gave whole and already encoded, as it is, only after a fixed prefix such as /api/v4/ and only of a path's characters and %XX. A value or segment that is empty, . or .. is refused, and so is a value that holds a control character such as a line break, as it is or percent-encoded: that includes an ordinary name with a % before 00 to 1F, such as 90%10. Each placeholder needs its param and each param its placeholder. What connect records of the request names the template, not the values: put a person's words (an address, a calendar id, a file's name) here, never in path itself.",
      })
    ),
    path: Schema.String.annotate({
      description:
        "A path under the service's base_url, such as /api/v1/tasks; with params, a template of one, such as /api/v1/projects/{project}/tasks.",
    }),
    query: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    reads: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description:
          "On a POST that only reads, such as a search; with any other method it counts for nothing. Any other request but a GET is taken for one that changes something. That decides two things when its answer is missing and it may have gone out: the failure says that nobody can tell whether the change was made, and with target it is not sent to the item's next address, where one that reads is. So a change marked as a read can be made twice.",
      })
    ),
    redirects: Schema.optionalKey(
      Schema.Literals(["away", "none"]).annotate({
        description:
          "Which redirects to follow, for a caller that has its own rules. Without it, connect follows one within the service, and for a GET with answer base64 also one that leaves it, where nothing of the credential goes: an answer that is read comes from the service it was asked of, a file may lie elsewhere. For a request that changes something (any method but GET) it follows only a 307 or 308 within the service, which asks for the same request again: any other does not say whether the change was made, and is the answer. One that leaves the service is the answer to every other request, and for one that changes something redirect_host names its host. away: one within the service is the answer too, which names it in redirect. Not with media, sign or target, nor for a service that lists discovered origins. none: none at all, so that any redirect is the answer; redirect names one within the service, redirect_host the host of one that leaves it. With media, sign or target, for a service that lists discovered origins, or for a request that carries one of the person's inputs, no redirect is followed whatever this says.",
      })
    ),
    service: ServiceId,
    target: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1)).annotate({
        description:
          "For a service whose api declares discovered origins: the id of the item (a server) to send to. Connect reads the account's items itself, sends to one of that item's addresses inside the declared bounds, with the item's own token, and follows no redirect. Not with sign.",
      })
    ),
    site: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "For an Amazon device sign-in: the host the request goes to, one of the service's auth.sites, such as api.audible.de. Any other host is refused before the token is added. Without it, api.base_url.",
      })
    ),
    media: Schema.optionalKey(
      Schema.Struct({
        origin: Schema.String.annotate({
          description:
            "One of the service's api.media_origins, as the description writes it, such as https://lh3.googleusercontent.com for Google Photos",
        }),
      }).annotate({
        description:
          "For a file the API hands out at another origin, such as a Google Photos picked item's baseUrl: send the request to that origin, one the service's api.media_origins lists, at path (a template with params, such as /ppa/{+item} for a Picker baseUrl's path after /ppa/, with =d). Only a GET with answer base64 and nothing else to send: no body, bytes or query. The account's own token goes with it, and a redirect is the answer. Not with target, site or sign.",
      })
    ),
    sign: Schema.optionalKey(
      Schema.Struct({
        account_id: Schema.String.check(Schema.isPattern(/^\d{12}$/u)).annotate(
          { description: "The AWS account, 12 digits." }
        ),
        origin: slug("The api.signed origin it goes to, such as mcp."),
        role: Schema.String.check(
          Schema.isPattern(/^[\w+=,.@-]{1,64}$/u)
        ).annotate({ description: "The role assigned in that account." }),
        wait_seconds: Schema.Int.check(
          Schema.isBetween({ maximum: 3600, minimum: 1 })
        ).annotate({
          description:
            "How long to wait for the answer, up to an hour. An answer lost after the request went out is not sent again.",
        }),
      }).annotate({
        description:
          "For an Identity Center sign-in: send the request to the named signed origin, signed (SigV4) as this account and role. The role's credentials stay in connect; a role the portal refuses comes back as status 403.",
      })
    ),
  }),
  output: Schema.Struct({
    account: AccountLabel.annotate({
      description: "The account the request was made as.",
    }),
    body: Schema.Unknown.annotate({
      description:
        "Parsed JSON, or text, or null when the response was empty or redirects out of the service. With answer base64, the bytes base64-encoded.",
    }),
    blanked: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description:
          "Something in the file was changed, so it is not byte for byte what the service sent (once any Content-Encoding is undone): a field was withheld, JSON was written anew, a note stands in place of what could not be read, or a credential connect put into the request was blanked. Only with answer base64.",
      })
    ),
    // Optional so a stand-in written before they existed still answers: connect always fills them.
    content_type: Schema.optionalKey(
      Schema.NullOr(Schema.String).annotate({
        description: "The answer's Content-Type, when the service gave one.",
      })
    ),
    headers: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.String).annotate({
        description:
          "The answer's headers a caller may need: link (the next page) and location, neither beside a redirect that leaves the service, retry-after, and the rate limits (x-ratelimit-*, ratelimit-*). Never one that could carry a credential.",
      })
    ),
    labels: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description:
          "The labels of the account the request was made as, such as personal or work.",
      })
    ),
    redirect: Schema.optionalKey(
      Schema.NullOr(Schema.String).annotate({
        description:
          "For a request with redirects away or none: the path and query within the service that this answer redirects to, which was not followed, or null when there is none. Absent when connect did not hold to redirects: such an answer may come from another path than the one asked for.",
      })
    ),
    redirect_host: Schema.optionalKey(
      Schema.NullOr(RedirectHost).annotate({
        description:
          "For a request with redirects none, and for one that changes something whose redirect out of the service was not followed: the other host that this answer redirects to, or null when it redirects to no other host or to none with a name on the internet.",
      })
    ),
    status: Schema.Int,
  }),
});

/**
 * `connect::request-exact`: a read through `connect::request` for a caller that has already decided
 * which account and which host it may use. A function of its own, so a connect from before it
 * answers nothing, where an unknown field would be dropped and the default account used.
 */
export const requestExact = defineFunction({
  title: "Send a request as exactly one account",
  callerBound: true,
  description:
    "One GET as one exact account, named by its id, to one exact host, following no redirect, or a refusal (ExactAccountRefused): never as another account or to another host. Only for a service people sign in to, not one with a key or AWS Identity Center. The kit calls it for a worker that passes an ExactAccount. The same workers may call it as connect::request. Not for agents.",
  error: Schema.Union([
    UnknownService,
    ServiceUnavailable,
    RequestRefused,
    AnswerTooLarge,
    NotOwner,
    ExactAccountRefused,
  ]),
  id: "connect::request-exact",
  // Each field but the account as connect::request takes it.
  input: Schema.Struct({
    accept: Schema.optionalKey(Schema.String),
    account: ExactAccount,
    answer: Schema.optionalKey(Schema.Literals(["json", "base64"])),
    headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    params: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.String).annotate({
        description:
          "The values of path's placeholders. Connect records the template and never these.",
      })
    ),
    path: Schema.String.annotate({
      description:
        "A path under the service's base_url; with params, a template of one. Without params it is not recorded.",
    }),
    query: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    service: ServiceId,
  }),
  // What an account may read is for the worker that asked, not for whoever observes connect.
  observable: false,
  // Neither the account's name nor its labels: the caller named it by its id.
  output: Schema.Struct({
    blanked: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description: "As in connect::request.",
      })
    ),
    body: Schema.Unknown,
    content_type: Schema.NullOr(Schema.String),
    headers: Schema.Record(Schema.String, Schema.String),
    status: Schema.Int,
  }),
  readOnly: true,
});

/**
 * `connect::git-relay::open`: a port on this machine through which Git fetches one repository as one
 * account. Whoever fetches made a secret, of which only the SHA-256 comes here, so no trace of a call
 * can open the relay. For the service's own worker, which opens one once the person asked for that
 * repository; an agent asks for a clone in its chat.
 */
export const openGitRelay = defineFunction({
  title: "Open a way for Git to fetch",
  callerBound: true,
  description:
    "Opens a port on 127.0.0.1 through which Git fetches one repository of a service as one of its accounts, without getting to know the account's token. Only for a service whose description says git, and only for its own worker, or one listed beside it as for connect::request. It takes the two requests of a fetch and none that changes anything. It closes with connect::git-relay::close, after two minutes of silence, once the account is not connected any more, and when connect ends. Not for agents.",
  error: Schema.Union([
    UnknownService,
    AccountNotFound,
    SignInRequired,
    ServiceUnavailable,
    RequestRefused,
    NotOwner,
  ]),
  id: "connect::git-relay::open",
  input: Schema.Struct({
    account: Schema.optionalKey(AccountLabel),
    host: Schema.String.check(Schema.isMaxLength(262)).annotate({
      description:
        "The host the repository is on. Refused unless it is the one the account is connected at.",
    }),
    path: Schema.String.check(Schema.isMaxLength(1024)).annotate({
      description:
        "The repository's path on that host as the service gives it, without .git: group/project, or group/subgroup/project.",
    }),
    secret_sha256: Schema.String.check(
      Schema.isPattern(/^[0-9a-f]{64}$/u)
    ).annotate({
      description:
        "The SHA-256 of the secret Git sends with each request, as 64 hexadecimal digits. The secret itself is not sent.",
    }),
    service: ServiceId,
  }),
  // Which repository a person fetches is for the worker that asked.
  observable: false,
  onBehalf: "nobody_else",
  output: Schema.Struct({
    account: AccountLabel.annotate({
      description: "The account it is fetched as.",
    }),
    id: Schema.String.annotate({
      description: "For connect::git-relay::close.",
    }),
    port: Schema.Int.annotate({
      description: "On 127.0.0.1 of the machine connect runs on.",
    }),
  }),
});

export const closeGitRelay = defineFunction({
  title: "Close a way for Git to fetch",
  callerBound: true,
  description:
    "Closes a relay of connect::git-relay::open. Once it answers, nothing listens any more. closed: false when it was closed before, or is another service's. Not for agents.",
  error: Schema.Union([UnknownService, ServiceUnavailable, NotOwner]),
  id: "connect::git-relay::close",
  input: Schema.Struct({
    id: Schema.String.check(Schema.isMaxLength(64)),
    service: ServiceId,
  }),
  observable: false,
  onBehalf: "nobody_else",
  output: Schema.Struct({ closed: Schema.Boolean }),
});

/**
 * `connect::request-secret`: `connect::request` for the answers a service's description names in
 * `api.secret_answers`, which hold key material (an Audible download's voucher). The engine lets no
 * observer see its input or output, it sends only those paths, and `connect::request` refuses
 * them, so such an answer never crosses an observable function. Not for agents.
 */
export const requestSecret = defineFunction({
  title: "Send a request whose answer is secret",
  callerBound: true,
  description:
    "connect::request for an answer that holds key material, at a path the service's description names in api.secret_answers: the same input and answer, and no observer sees either. connect::request refuses those paths and this refuses every other. Only the worker that registered the service may call it (NotOwner, before any account is read); its kit chooses it. Never for agents.",
  error: Schema.Union([...RequestFailure.members, NotOwner]),
  id: "connect::request-secret",
  input: request.input,
  observable: false,
  // It reads key material of the person's own account, such as a book's voucher, and reaches
  // nobody else: the paths it sends are only those a description names as such.
  onBehalf: "nobody_else",
  output: request.output,
  returnsCredential:
    "the service worker that asked, for key material only its own SDK uses, such as an Audible voucher; never an agent",
});

/**
 * `connect::call-tool`: `connect::request` for a service whose worker calls the tools of the
 * service's own MCP server. The engine lets no observer see its input or output: arguments and
 * answers are what the person wrote and reads. It never falls back to the service's API. Not for
 * agents.
 */
export const callTool = defineFunction({
  title: "Use a tool of a connected service",
  callerBound: true,
  description:
    "Calls one tool of a service's own MCP server as one of its accounts, for the service's own worker. The sign-in for tools is added here and goes to the one address the description names (api.tools). A failure says whether anything can have been done (may_have_run), and connect never sends a call again after one that may have. Only the workers that may ask connect::request for the service may ask this (NotOwner for any other, before any account is read); its kit (connect/tools) calls it. Never for agents.",
  error: Schema.Union([
    ...RequestFailure.members,
    NotOwner,
    ServiceRefused,
    ToolRefused,
    QuestionOpen,
    ToolNotListed,
  ]),
  id: "connect::call-tool",
  input: Schema.Struct({
    account: Schema.optionalKey(AccountLabel),
    arguments: Schema.Record(Schema.String, Schema.Unknown).annotate({
      description: "The tool's arguments, as its input schema has them.",
    }),
    fresh: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description:
          "What it says has to be so now, as a look right before a send: never answered with what an earlier run of the function got.",
      })
    ),
    reads: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description:
          "The tool changes nothing, so asking it again does nothing twice. Said by the kit, from how the worker marks the tool.",
      })
    ),
    service: ServiceId,
    tool: Schema.String.annotate({
      description:
        "One of the names the service's api.tools lists. Any other is ToolNotListed, before anything is sent.",
    }),
    unattended: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description:
          "Nobody's call waits for this one, as in what a timer runs: where the service would ask the person first, it is refused.",
      })
    ),
  }),
  observable: false,
  output: Schema.Struct({
    content: Schema.Array(Schema.Unknown).annotate({
      description: "The answer's content blocks, as the service wrote them.",
    }),
    structured: Schema.optionalKey(
      Schema.Unknown.annotate({
        description: "The answer as data, when the tool gives it.",
      })
    ),
  }),
});

/** A request's body as iii's http worker hands it over: a stream connect reads once, as text. */
export interface BodyStream {
  readonly text: () => Promise<string>;
}

const isBodyStream = (value: unknown): value is BodyStream =>
  typeof value === "object" &&
  value !== null &&
  "text" in value &&
  typeof value.text === "function";

/** One request as iii's http worker hands it to a route's function. */
const HttpRequest = Schema.Struct({
  headers: Schema.Record(Schema.String, Schema.String),
  method: Schema.optionalKey(Schema.String),
  query_params: Schema.Record(Schema.String, Schema.String),
  // A stream has no JSON form: its JSON codec leaves it out.
  request_body: Schema.optionalKey(
    Schema.declare(isBodyStream, {
      description: "The exact request bytes, as a stream",
      toCodecJson: constUndefined,
    })
  ),
});
const HttpResponse = Schema.Struct({
  body: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
  status_code: Schema.Int,
});

const page = (id: string, description: string, observable?: false) =>
  defineFunction({
    // Its handler answers iii's http worker alone (page-caller.ts).
    callerBound: true,
    description: `${description} Served by iii's http worker; not for agents.`,
    id,
    // Set for a page whose request carries a key: no other worker may be handed it.
    observable,
    input: HttpRequest,
    // A route's target: default listings leave it out, as iii's workers do with theirs.
    internal: true,
    // A page finishes what a person does on it in their browser; it reaches nobody else.
    onBehalf: "nobody_else",
    output: HttpResponse,
  });

export const startPage = page(
  "connect::pages::start",
  "Starts a sign-in and sends the browser to the service (GET or POST /connect/start)."
);
export const linkPage = page(
  "connect::pages::link",
  "Links the key a person picked on a form of connect's own (POST /connect/link)."
);
export const mcpCallbackPage = page(
  "connect::pages::mcp-callback",
  "Where mcp-client's sign-in sends the browser back; mcp-client finishes it (GET /connect/mcp/callback)."
);
export const deliverPage = page(
  "connect::pages::deliver",
  "Where a person allows a stock worker to read a service's sign-in (GET /connect/deliver)."
);
export const deliverAllowPage = page(
  "connect::pages::deliver-allow",
  "A person's allow, from the deliver page's own form with its one-time token (POST /connect/deliver)."
);
export const agentKeyPage = page(
  "connect::pages::agent-key",
  "Where a person makes a key for a coding agent, shown once in their browser (GET /connect/agents/new).",
  false
);
export const agentKeyMadePage = page(
  "connect::pages::agent-key-made",
  "Saves a key that page made in the person's browser, then lets it work; the answer never holds it (POST /connect/agents/new).",
  false
);
export const pickPage = page(
  "connect::pages::pick",
  "Sends the person to their vault's pick page for a service (GET /connect/pick)."
);
export const markerPage = page(
  "connect::pages::marker",
  "This process's random marker, by which connect tells the http worker serving it from anything else at an address (GET /connect/marker)."
);
export const callbackPage = page(
  "connect::pages::callback",
  "Where the service sends the browser back; finishes the sign-in, then, at the same path with the attempt alone, closes its tab or returns it to the console it was started in (GET /connect/callback)."
);

export class NotAKeeper extends Schema.TaggedError<NotAKeeper>()("NotAKeeper", {
  reason: SaidReason,
  said: Schema.optionalKey(SaidSpec),
}) {
  override get message() {
    return `No session is kept for this caller: ${this.reason}`;
  }
}

export const webClaim = defineFunction({
  callerBound: true,
  description:
    "Keep a new waiting web account while a keeper starts a sign-in. Only keepers may call this. Creates no account or session.",
  error: Schema.Union([
    NotAKeeper,
    UnknownService,
    AccountNotFound,
    ServiceUnavailable,
  ]),
  id: "connect::web-sessions::claim",
  input: Schema.Struct({
    account: AccountLabel,
    opening_id: Schema.optionalKey(Schema.String),
    site: Schema.String,
  }),
  output: Schema.Struct({}),
  internal: true,
  guard: { facts: ({ account }) => ({ account, effect: "write" }) },
  onBehalf: "nobody_else",
});

export const webSession = defineFunction({
  title: "Show where a website sign-in is kept",
  callerBound: true,
  description:
    "Where a web account's session is kept: the name of a secret connect owns, which only connect and the worker that keeps web sessions (web-sessions) can read and replace, created as {} (no session yet; the secrets worker refuses an empty value) the first time. Only for an account connect keeps: a person makes one by asking to connect it on connect's page (AccountNotFound otherwise). That worker reads and writes it through iii's secrets worker with compare-and-set; connect never reads it. Only that worker may call this; not for agents.",
  error: Schema.Union([
    NotAKeeper,
    UnknownService,
    AccountNotFound,
    ServiceUnavailable,
  ]),
  // Creates the account's secret.
  guard: { facts: ({ account }) => ({ account, effect: "write" }) },
  id: "connect::web-sessions::session",
  // Changes connect's own records of the person's accounts and where their sessions are kept.
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account: AccountLabel,
    site: Schema.String.annotate({
      description:
        "The site's id in web-sessions, as a service of connect names it.",
    }),
  }),
  output: Schema.Struct({
    consumers: Schema.Array(Schema.String).annotate({
      description:
        "Who may read it, as every compare-and-set on it must name them: connect and the keepers.",
    }),
    secret: Schema.String.annotate({
      description: "secret://connect.web.<site>.<account>",
    }),
  }),
});

export const webAccountChanged = defineFunction({
  callerBound: true,
  description:
    "Brings connect's accounts of a web-sessions site in step with web-sessions: told by an observer of web-sessions::accounts::on-changed which site changed, it reads web-sessions::accounts::list and keeps what that answers. Not for agents.",
  // Updates accounts connect keeps.
  guard: { facts: () => ({ effect: "write" }) },
  id: "connect::web-sessions::on-changed",
  // Changes connect's own records of the person's accounts and where their sessions are kept.
  onBehalf: "nobody_else",
  // An observer's target: default listings leave it out.
  internal: true,
  // Only the site is read, as a hint of what to read again: the rest of an event is not believed.
  input: Schema.Struct({ input: Schema.Struct({ site: Schema.String }) }),
  output: Schema.Struct({}),
});

/**
 * What auth::get_token answers, in the shape the stock workers that ask it read: an OAuth access
 * token (email's XOAUTH2, tailscale's admin API) or a key (email's password, tailscale's api_key).
 */
export const IssuedCredential = Schema.Struct({
  type: Schema.Literals(["oauth", "api_key"]),
  access_token: Schema.optionalKey(Schema.String),
  api_key: Schema.optionalKey(Schema.String),
  key_revision: KeyRevision,
  password: Schema.optionalKey(Schema.String),
  username: Schema.optionalKey(Schema.String),
  fields: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.String).annotate({
      description:
        "For a key read by its service's own worker: the plain fields given beside it.",
    })
  ),
  origin: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "For a key read by its service's own worker: the account's address (scheme, host and port), for a connection connect cannot carry (a WebSocket).",
    })
  ),
  expires_at: Schema.optionalKey(
    Schema.Int.annotate({
      description: "When the access token ends, in Unix seconds.",
    })
  ),
});

export const authGetToken = defineFunction({
  callerBound: true,
  description:
    "The stock credential slot iii's own workers ask for a sign-in (auth::get_token): the account's current token or key, only to a worker a person allowed that account on connect's page, by the engine's name for the caller; RequestRefused for accounts used only through their allowed copy, null for any other caller, provider or account. Never for agents.",
  error: Schema.Union([ServiceUnavailable, RequestRefused]),
  id: "auth::get_token",
  input: Schema.Struct({
    provider: Schema.String.annotate({
      description:
        "What the caller asks for: a suite or service (tailscale), or <what for>::<account> (email::work), the account by its stored name in connect. The part before :: is a suite or service, which means that one alone, or a word connect knows as neither, which means whichever one allowed account has the name.",
    }),
  }),
  // Not internal: the stock workers that ask it look in the engine's default listing first
  // (engine::functions::list { prefix: "auth::" }), which leaves internal functions out.
  // It may renew the account's token: connect's own state, nobody else's.
  onBehalf: "nobody_else",
  output: Schema.NullOr(IssuedCredential),
});

export const storeChanged = defineFunction({
  description:
    "Tells connect that a sign-in changed in the token store, so it reads it again. Run by an observer of secrets::on-changed; not for agents.",
  id: "connect::tokens::on-store-changed",
  onBehalf: "nobody_else",
  // An observer's target: default listings leave it out.
  internal: true,
  // The change as an observer's target receives it; only the name is read.
  input: Schema.Struct({ input: Schema.Struct({ name: Schema.String }) }),
  output: Schema.Struct({}),
});

/**
 * One page of connect's for as long as it is open: an id it makes at random when it loads and
 * keeps only in memory. A sign-in its worker drives is the page's that started it.
 */
const PageId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{16,64}$/u)
).annotate({
  description:
    "The page asking, by the id it made at random when it loaded: a sign-in in progress is the page's that started it, and no other page sees what it shows.",
});

const Why = (description: string) => Text(MOST_WHY, description);

/**
 * What connect's page draws for one step of a sign-in a worker drives: something to show, fields
 * to ask, a tab of iii's browser to sign in in, done, or why it stopped. What a step shows exists
 * only in this answer and on the page that asked.
 */
export const StepShown = Schema.Union([
  Schema.Struct({
    account: AccountLabel,
    data: DrawnQr,
    expires_at: ExpiresAt,
    instead: Schema.optionalKey(Instead),
    show: Schema.Literal("qr"),
    attempt: Schema.optionalKey(AttemptId),
    sign_in_id: SignInId,
  }),
  Schema.Struct({
    account: AccountLabel,
    code: Text(MOST_CODE, "The code the person types at the network."),
    expires_at: ExpiresAt,
    instead: Schema.optionalKey(Instead),
    show: Schema.Literal("code"),
    attempt: Schema.optionalKey(AttemptId),
    sign_in_id: SignInId,
  }),
  Schema.Struct({
    account: AccountLabel,
    ask: Schema.Array(AskedField).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MOST_ASKED)
    ),
    attempt: Schema.optionalKey(AttemptId),
    sign_in_id: SignInId,
  }),
  Schema.Struct({
    account: AccountLabel,
    browser: Schema.Struct({ tab: TabId }),
    attempt: Schema.optionalKey(AttemptId),
    sign_in_id: SignInId,
  }),
  Schema.Struct({
    account: AccountLabel,
    done: Schema.Struct({
      name: Schema.optionalKey(
        Text(
          MOST_TEXT,
          "Who signed in, as the person knows them; left out when the worker's name for them says how the sign-in is built."
        )
      ),
    }),
  }),
  Schema.Struct({
    refused: Schema.Struct({
      why: Why("Why the sign-in stopped, in plain words."),
    }),
  }),
  Schema.Struct({
    account: AccountLabel,
    whose: Schema.Struct({
      name: Schema.String.annotate({
        description:
          "Whose account it is, as the network says it; empty when that could not be shown.",
      }),
    }),
  }).annotate({
    description:
      "The network took the sign-in of the person's own browser. Nobody uses the account before connect::steps::confirm says that it is theirs.",
  }),
  Schema.Struct({
    ended: Schema.Struct({
      why: Why(
        "Why connect has no such sign-in for this page any more, in connect's words."
      ),
    }),
  }),
  Schema.Struct({
    elsewhere: Schema.Struct({
      why: Why(
        "This service's sign-in is in progress on another page; replace: true starts one here and stops that one."
      ),
    }),
  }),
  Schema.Struct({
    unavailable: Schema.Struct({
      why: Why(
        "Nothing was decided: the sign-in's worker could not be reached. Ask again."
      ),
    }),
  }),
]);
export type StepShown = typeof StepShown.Type;

export const stepsList = defineFunction({
  callers: "app",
  description:
    "The services whose own worker signs their accounts in step by step, each with its accounts as the person knows them and their state. For connect's own page.",
  id: "connect::steps::list",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({
    services: Schema.Array(
      Schema.Struct({
        accounts: Schema.Array(
          Schema.Struct({
            account: AccountLabel,
            checked_at: Schema.optionalKey(
              Schema.String.annotate({
                description: "When its worker last said how it is.",
              })
            ),
            display_name: DisplayName,
            name: Schema.String.annotate({
              description:
                "Who it is, as the network named them when they signed in, such as a phone number; empty when that name could not be shown.",
            }),
            ends: Schema.optionalKey(Ends),
            reason: Schema.optionalKey(
              SaidReason.annotate({
                description:
                  "Why it needs signing in again, or does not work though it is signed in, in connect's words.",
              })
            ),
            reason_key: Schema.optionalKey(
              Schema.String.annotate({
                description:
                  "Which of connect's sentences reason is, such as steps.report.held.",
              })
            ),
            status: AccountStatus,
            title: Schema.optionalKey(
              Schema.String.annotate({
                description:
                  "What the person calls it: the name they gave it when they added it, or one Rename gave. Left out until they named it.",
              })
            ),
          })
        ),
        accounts_kept: Schema.Literals(["one", "several"]).annotate({
          description:
            "How many accounts the network keeps on this machine, as its worker registered it: with one, no other account is offered while one is there.",
        }),
        id: ServiceId,
        name: Schema.String,
        own_hosts: Schema.optionalKey(
          Schema.Array(Schema.String).annotate({
            description:
              "The hosts whose cookies make up a sign-in the person can bring from their own browser. Left out where they cannot.",
          })
        ),
        unconfirmed: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              account: AccountLabel,
              name: Schema.String,
              sign_in: Schema.String.annotate({
                description: "Which one it is, for connect::steps::confirm.",
              }),
            })
          ).annotate({
            description:
              "The accounts signed in from the person's own browser that wait for their yes. Nobody uses one before.",
          })
        ),
        note: Schema.optionalKey(
          Schema.String.annotate({
            description:
              "What the person should know of it now, as its running worker says (<worker>::sign-in::available), such as a session an unfinished sign-in may have left at the service.",
          })
        ),
        reach: Schema.Literals(["running", "not_running", "unknown"]).annotate({
          description:
            "Whether its worker runs now and serves its steps (running: a sign-in can start), does not (not_running), or the engine could not say (unknown). Only running vouches for its accounts.",
        }),
        removing: Schema.optionalKey(
          Schema.String.annotate({
            description:
              "What removing one of its accounts does beyond this machine, as its running worker says (<worker>::sign-in::available); the page says it before an account is removed.",
          })
        ),
        unavailable: Schema.optionalKey(
          Schema.String.annotate({
            description:
              "Why no sign-in of it can start on this machine now, in the person's words, when its running worker says so (<worker>::sign-in::available); absent when one can.",
          })
        ),
        worker: Schema.String.annotate({
          description:
            "The worker that signs it in, never drawn: the page lists it once, as this row, and not again among every installed worker.",
        }),
      })
    ),
  }),
  readOnly: true,
  visibility: ["app"],
});

/** What a step function answers where nothing came of it. */
const NOTHING = [
  Schema.Struct({ refused: Schema.Struct({ why: Schema.String }) }),
  Schema.Struct({ unavailable: Schema.Struct({ why: Schema.String }) }),
] as const;

/** `connect::steps::bring`: the sign-in of the person's own browser, for the next step that starts one. */
export const stepsBring = defineFunction({
  callers: "app",
  description:
    "Hands a service's own worker the cookies of a sign-in the person has in their own browser, from connect's page: the next sign-in of the service uses them in place of a new one. For connect's own page.",
  error: UnknownService,
  id: "connect::steps::bring",
  input: Schema.Struct({
    // iii's SDK blanks a field with `secret` in its name wherever it does record inputs.
    secret_cookies: Schema.Array(OwnCookie).check(Schema.isMaxLength(400)),
    service: ServiceId,
  }),
  internal: true,
  // A cookie works as a sign-in for as long as it lives.
  observable: false,
  // The person's own sign-in, on the machine; it reaches nobody else.
  onBehalf: "nobody_else",
  output: Schema.Union([
    Schema.Struct({
      brought: Schema.Literal(true),
      mark: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "Which one it is, for connect::steps::drop-brought: a keyed fingerprint and when it was kept, nothing of the cookies.",
        })
      ),
    }),
    ...NOTHING,
  ]),
  visibility: ["app"],
});

/** `connect::steps::drop-brought`: a brought sign-in nobody waits for, before anything used it. */
export const stepsDropBrought = defineFunction({
  callers: "app",
  description:
    "Has a service's own worker forget the cookies connect::steps::bring gave it, when the person left before they were used. A newer one stays. For connect's own page.",
  error: UnknownService,
  id: "connect::steps::drop-brought",
  input: Schema.Struct({
    mark: Schema.NonEmptyString.annotate({
      description: "What connect::steps::bring answered",
    }),
    service: ServiceId,
  }),
  internal: true,
  keeps:
    "Only this machine's unused copy goes: the person's own browser stays signed in, and they can hand it over again.",
  // The person's own sign-in, on the machine; it reaches nobody else.
  onBehalf: "nobody_else",
  output: Schema.Struct({ dropped: Schema.Boolean }),
  visibility: ["app"],
});

/** `connect::steps::confirm`: whether an account brought from the person's own browser is theirs. */
export const stepsConfirm = defineFunction({
  callers: "app",
  description:
    "The person's answer to whose account a sign-in from their own browser is. A yes connects it. A no signs it out at the service, in the browser it came from too. For connect's own page.",
  error: UnknownService,
  id: "connect::steps::confirm",
  input: Schema.Struct({
    account: AccountLabel,
    service: ServiceId,
    sign_in: Schema.NonEmptyString.annotate({
      description:
        "Which one the person saw, from the list. An answer to one that waits no more is over and changes nothing.",
    }),
    yes: Schema.Boolean,
  }),
  internal: true,
  // The person's own sign-in, on the machine; it reaches nobody else.
  onBehalf: "nobody_else",
  output: Schema.Union([
    Schema.Struct({
      account: AccountLabel,
      done: Schema.Struct({ name: Schema.optionalKey(Schema.String) }),
    }),
    Schema.Struct({
      over: Schema.Literal(true).annotate({
        description: "It waits no more: ended by the no, or gone before it.",
      }),
    }),
    ...NOTHING,
  ]),
  visibility: ["app"],
});

export const stepsStep = defineFunction({
  callers: "app",
  description:
    "The next step of signing an account in through the service's own worker, for connect's page: something to show, fields to ask, a tab of iii's browser, done, or why it stopped. Without sign_in_id it starts one; with input it answers the fields asked. What it shows reaches only the page that asked. For connect's own page.",
  error: UnknownService,
  id: "connect::steps::step",
  input: Schema.Struct({
    account: Schema.optionalKey(
      AccountLabel.annotate({
        description:
          "Signing this account in again. Without it, a new account of the service.",
      })
    ),
    input: Schema.optionalKey(Answers),
    page: PageId,
    replace: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Start here and stop the sign-in another page has in progress for this service.",
      })
    ),
    service: ServiceId,
    sign_in_id: Schema.optionalKey(SignInId),
  }),
  internal: true,
  // An answer can hold a password, and what a step shows works as a sign-in while it lives.
  observable: false,
  // The person's own sign-in, on the machine; it reaches nobody else.
  onBehalf: "nobody_else",
  output: StepShown,
  visibility: ["app"],
});

/**
 * `connect::steps::on-engine-workers-changed`: connect's observer of the engine's worker changes,
 * which tell of every connection. Connect looks at the workers itself after it (worker-changes.ts).
 */
export const engineWorkersChanged = defineFunction({
  description:
    "Told by the engine that a connection came or went, a command line's or a page's among them; connect then looks which workers run. Not for agents.",
  id: "connect::steps::on-engine-workers-changed",
  // An observer's target: default listings leave it out.
  internal: true,
  // Nothing of the change is read: it only says the workers may have changed.
  input: Schema.Struct({}),
  output: Schema.Struct({}),
  readOnly: true,
});

/**
 * `connect::steps::on-workers-changed`: connect raises it when a worker came, went or started
 * again (worker-changes.ts). It changes nothing; the Connections page observes its calls and reads
 * its rows again, so a row whose worker went soon stops offering a sign-in. The page carries only
 * connect's own ids.
 */
export const stepsWorkersChanged = defineFunction({
  description:
    "Told by connect that a worker connected or went; changes nothing. The Connections page observes it to read its rows again. Not for agents.",
  id: "connect::steps::on-workers-changed",
  // For connect's own page: default listings leave it out.
  internal: true,
  // Nothing of the change is read: it only says the rows may have changed.
  input: Schema.Struct({}),
  output: Schema.Struct({}),
  readOnly: true,
});

export const mcpAccountsChanged = defineFunction({
  description:
    "Told by connect's observer of mcp-client that one of its servers changed, a sign-in there included; changes nothing. The Connections page observes it to read the MCP accounts again. Not for agents.",
  id: "connect::mcp-accounts::on-changed",
  // An observer's target: default listings leave it out.
  internal: true,
  // Nothing of the change is read: it only says the accounts may have changed.
  input: Schema.Struct({}),
  output: Schema.Struct({}),
  readOnly: true,
});

export const mcpLoginChanged = defineFunction({
  description:
    "Told by connect's observer of mcp-client that a sign-in to one of its servers began or ended: what a check said of that account before no longer counts once the sign-in changed it. Not for agents.",
  // Updates what connect keeps of an account's checks.
  guard: { facts: () => ({ effect: "write" }) },
  id: "connect::mcp-accounts::on-login",
  // An observer's target: default listings leave it out.
  internal: true,
  // Only the server is read, as a hint of what to read again.
  input: Schema.Struct({ input: Schema.Struct({ server: Schema.String }) }),
  // Changes connect's own record of the person's account; it reaches nobody else.
  onBehalf: "nobody_else",
  output: Schema.Struct({}),
});

export const stepsCancel = defineFunction({
  callers: "app",
  description:
    "Stops this page's sign-in in progress for a service; its worker forgets it. Without sign_in_id, this page's sign-in whose first step has not answered yet. Cancelling one that is gone answers cancelled: false. For connect's own page.",
  id: "connect::steps::cancel",
  input: Schema.Struct({
    page: PageId,
    service: ServiceId,
    sign_in_id: Schema.optionalKey(SignInId),
  }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ cancelled: Schema.Boolean }),
  visibility: ["app"],
});

export const stepsCheck = defineFunction({
  callers: "app",
  description:
    "Asks the worker that signed an account in whether it still works, now, and keeps what it answered. checked: false when it is not running, did not answer or serves no check; the account then stays as it was. For connect's own page.",
  error: UnknownService,
  id: "connect::steps::check",
  input: Schema.Struct({ account: AccountLabel, service: ServiceId }),
  internal: true,
  // Reads how the person's own account is and keeps when; it reaches nobody else.
  onBehalf: "nobody_else",
  output: Schema.Struct({ checked: Schema.Boolean }),
  visibility: ["app"],
});

export const stepsRename = defineFunction({
  callers: "app",
  description:
    "Gives an account whose worker signs it in the name the page shows for it. Only that name changes: the account, its sign-in and its worker are untouched, and the worker is not asked. Without a title it goes by who it is again. renamed: false when no such account is kept. For connect's own page.",
  id: "connect::steps::rename",
  input: Schema.Struct({
    account: AccountLabel,
    service: ServiceId,
    title: Schema.optionalKey(ShownTitle),
  }),
  internal: true,
  // The person's own name for their own account, kept by connect; it reaches nobody else.
  onBehalf: "nobody_else",
  output: Schema.Struct({ renamed: Schema.Boolean }),
  visibility: ["app"],
});

export const stepsForget = defineFunction({
  callers: "app",
  description:
    "Removes an account whose worker signs it in, once that worker has signed it out where it keeps it. While the worker does not answer or is not running, the account stays and why is said, since its login may still be on and nothing else would show it; Remove asks again. Removing one that is gone answers removed: true. For connect's own page.",
  error: UnknownService,
  id: "connect::steps::forget",
  input: Schema.Struct({
    account: AccountLabel,
    service: ServiceId,
  }),
  internal: true,
  calledBy:
    "The person, by a button on the Connections page, which no agent is",
  onBehalf: "deletes_for_good",
  output: Schema.Struct({
    removed: Schema.Boolean,
    why: Schema.optionalKey(
      SaidReason.annotate({
        description: "Why it was not removed, in connect's words.",
      })
    ),
  }),
  visibility: ["app"],
});
