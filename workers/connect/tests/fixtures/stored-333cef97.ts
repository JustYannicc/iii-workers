// FROZEN: the stored schemas of connect at commit 333cef97, the connect a deployment may roll back
// to, copied verbatim from that commit and never edited since: service-contract.ts (slug,
// AccountLabel), answer-kept.ts (Kept), contracts.ts (from ServiceId to Account, without the type
// aliases and predicates beside them) and accounts.ts (AccountRecord, and the defaults record,
// named here as its collection names it). records.ts at that commit decodes a stored value with
// `Schema.decodeUnknownOption(schema)` and drops one that does not decode, so a record a newer
// connect writes must decode here or that connect's rollback loses it. Exports are renamed only at
// the end of this file.
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

/** A lowercase name of letters, digits and dashes, at most 32 long. */
export const slug = (description: string) =>
  Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/u)).annotate({
    description,
  });

export const AccountLabel = slug(
  "The account's name, such as personal or work: lowercase letters, digits and dashes."
);

/**
 * What an answer, or part of one, keeps: a string, a number or a yes or no; a list of one kind;
 * or an object, of which only the named fields, each of its kind, are kept.
 */
export type Kept =
  | "boolean"
  | "number"
  | "string"
  | { readonly list: Kept }
  | { readonly fields: { readonly [name: string]: Kept } };

export const KeptSchema: Schema.Codec<Kept> = Schema.Union([
  Schema.Literals(["boolean", "number", "string"]),
  Schema.Struct({
    list: Schema.suspend((): Schema.Codec<Kept> => KeptSchema),
  }),
  Schema.Struct({
    fields: Schema.Record(
      Schema.String,
      Schema.suspend((): Schema.Codec<Kept> => KeptSchema)
    ),
  }),
]).annotate({
  description:
    'What an answer keeps: "string", "number", "boolean", { list: <kept> }, or { fields: { <name>: <kept> } }, of which only the named fields are kept.',
  identifier: "Kept",
});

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

/**
 * What the Connections page tells a person about connecting this service: where each thing it asks
 * for comes from, that it cannot be connected yet and why, or the service whose row it belongs on.
 */
export const Connecting = Schema.Struct({
  app_from: Schema.optionalKey(
    GetIt.annotate({
      description:
        "For a sign-in through an OAuth app whoever runs the engine registers: where it is registered.",
    })
  ),
  fields_from: Schema.optionalKey(
    Schema.Record(slug("A field's name."), GetIt).annotate({
      description:
        "For each plain field asked beside a key: where it is found.",
    })
  ),
  key_from: Schema.optionalKey(
    GetIt.annotate({ description: "For a key: where it is made." })
  ),
  not_yet: Schema.optionalKey(
    ConnectingText(
      "Why it cannot be connected yet, and what it waits for, in plain words. The page offers no form while it is set."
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
});

/** A reference to a secret in the engine's secret store, never the value. */
export const SecretReference = Schema.String.check(
  Schema.isPattern(/^secret:\/\/[A-Za-z_][A-Za-z0-9_.-]{0,127}$/u)
).annotate({
  description:
    "A secret by reference, secret://NAME, as iii's secrets worker names it. Never the value.",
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
      "What this service needs, as the service spells it in its answers. In a suite, a sign-in asks for the scopes of the services a person turns on, and no more.",
  }),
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

const ApiKey = Schema.Struct({
  checked_by: Schema.optionalKey(
    Schema.Literal("worker").annotate({
      description:
        "The service's own worker checks the key and reports it (connect::accounts::report), for a key no HTTP request can test: connect links it untested and shows the worker's report.",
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

/** The most a file input may hold, whatever a service declares: 5 MiB. */
export const MOST_INPUT_BYTES = 5 * 1024 * 1024;
/** What a file input may hold when its service declares no less: 1 MiB. */
export const DEFAULT_INPUT_BYTES = 1024 * 1024;

/**
 * A secret of the person's that a request of this service may carry: the person gives it on the
 * Accounts page, connect keeps it for itself alone, and a request names it as {"$input": name}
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
        "Deleted after the first request that carried it was answered with success, such as a new user's password.",
    })
  ),
  fills: Schema.Array(
    Schema.Struct({
      path: Schema.String.annotate({
        description:
          "A request path template under api.base_url, as a request writes it, such as /users/{user}. Never {+name} or {name*}.",
      }),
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

/** How a service signs people in and where its API lives. A service worker registers one. */
/** A JSON pointer into an answer, such as /connections; "" is the answer itself. */
const Pointer = (description: string) =>
  Schema.String.check(Schema.isPattern(/^(?:\/[^/]*)*$/u)).annotate({
    description,
  });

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

export const Service = Schema.Struct({
  api: Schema.Struct({
    discovered: Schema.optionalKey(Discovered),
    base_url: Schema.String.annotate({
      description:
        "The only origin connect::request sends this service's tokens to: https://api.todoist.com for Todoist.",
    }),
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
          "For an API that answers a refused token with 200: the answer's field and the values that mean the token was refused, such as Slack's error with invalid_auth and token_revoked. Connect treats such an answer as a 401.",
      })
    ),
    inputs: Schema.optionalKey(
      Schema.Array(ServiceInput).annotate({
        description:
          "Secrets of the person's a request may carry, each given on the Accounts page and named in a request's body as {\"$input\": name}; connect fills it in only at its declared paths.",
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
    withhold: Schema.optionalKey(
      Schema.Array(Withheld).annotate({
        description:
          "Fields removed from answers wherever they appear, for an API that hands out a credential of its own, such as a permanent token in a profile. A name is removed from every answer; { path, fields } only from the answers of the endpoints the path names.",
      })
    ),
  }),
  auth: Schema.Union([
    OAuth2,
    ApiKey,
    ClientCredentials,
    McpServer,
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
  id: ServiceId,
  identity: Schema.optionalKey(
    Schema.Struct({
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
  opt_in: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "A product of a suite few accounts need, such as Google Admin: the page leaves it unticked, so a sign-in asks for its scopes only when the person ticks it or turns it on for an account.",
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
  labels: Schema.Array(Schema.String).annotate({
    description:
      "Words a person put on the account, such as personal or work, for rules that treat accounts alike across services.",
  }),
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
        "For a key sent as basic auth: the user it goes with, such as an email.",
    })
  ),
  services: Schema.Array(ServiceId).annotate({
    description: "The services turned on for this account.",
  }),
  sign_in_url: Schema.String.annotate({
    description: "The link a person opens to sign this account in again.",
  }),
  status: AccountStatus,
});

/**
 * An account as connect keeps it: what anyone may see, plus the OAuth client its grant belongs
 * to and, for each service turned on, the API origin it was turned on for, the only place its
 * token is sent. `service` is the suite the account belongs to.
 */
export const AccountRecord = Schema.Struct({
  ...Struct.omit(Account.fields, [
    "default",
    "sign_in_url",
    "services",
    "labels",
  ]),
  client_id: Schema.optionalKey(Schema.String),
  // The origin of the suite's identity address, when it has one of its own (identity.url).
  identity_origin: Schema.optionalKey(Schema.String),
  // Where the sign-in was made: the issuer and token endpoint its refresh token goes back to.
  signed_in_at: Schema.optionalKey(Schema.String),
  labels: Schema.optionalKey(Schema.Array(Schema.String)),
  on: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  // For an Identity Center sign-in: the region Identity Center lives in, beside the site.
  region: Schema.optionalKey(Schema.String),
  // For an Amazon device sign-in: the hosts its token was connected for. A request's site must be
  // one of them as well as one the description lists now.
  sites: Schema.optionalKey(Schema.Array(Schema.String)),
  // Records written before suites: one service, one origin.
  origin: Schema.optionalKey(Schema.String),
  // For a web account: when web-sessions last checked it, by its own clock, so an older state of
  // web-sessions' never overwrites a newer one.
  web_checked_at: Schema.optionalKey(Schema.String),
  // For a web account: when connect first told a keeper where its session is kept. Until then
  // no state connects it, so a state read before an account was removed cannot connect the one
  // made under its name since.
  web_session_at: Schema.optionalKey(Schema.String),
});

/** connect.defaults at 333cef97. */
export const OldDefault = Schema.Struct({
  account: AccountLabel,
  service: ServiceId,
});

/** connect.accounts at 333cef97. */
export const OldAccountRecord = AccountRecord;

/** connect.services at 333cef97. */
export const OldService = Service;
