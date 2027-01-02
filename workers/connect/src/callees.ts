import { Schema } from "effect";
// Functions of other workers that connect calls: iii's stock mcp-client, and the secrets layer's
// pick page. Their contracts live here, where they are called, not in contracts.ts, which holds
// connect's own.
import { defineFunction } from "iii-effect/contract";

import { McpFingerprint, OwnCookie } from "./contracts.ts";
import { NotTold } from "./nowhere-to-tell.ts";

// A client too old to check a manual entry must reject it for lack of "server".
const ManualServer = Schema.Struct({
  manual_server: Schema.String,
  manual_fingerprint: McpFingerprint,
});
const LoginServer = Schema.Union([
  Schema.Struct({ server: Schema.String }),
  ManualServer,
]);

/** iii-workers' notify: tells the person something, and reaches nobody but them. `details` stay in iii. */
export const notifyPerson = defineFunction({
  description: "Tells the person something.",
  error: NotTold,
  id: "notify::send",
  input: Schema.Struct({
    body: Schema.String,
    deliveryId: Schema.String,
    details: Schema.String,
    link: Schema.optionalKey(Schema.String),
    title: Schema.String,
  }),
  output: Schema.Unknown,
});

/**
 * The function a worker names to tell whether its own key works (`connections.works.read`). Of its
 * failure only the tag is read, and its answer is never looked at.
 */
export const ownRead = (id: string) =>
  defineFunction({
    description: "Succeeds only while its worker's own key works.",
    error: Schema.Struct({ _tag: Schema.String }),
    id,
    input: Schema.Struct({}),
    output: Schema.Unknown,
    readOnly: true,
  });

/**
 * The function a declared entry names to say who its worker acts as (`acts_as.read`). Its answer is
 * looked into for ids alone, and of a failure nothing is read. Whatever it says of itself, connect
 * takes it for a read: whoever runs the engine named it as one.
 */
export const whoActs = (id: string) =>
  defineFunction({
    description: "Says who its worker acts as.",
    id,
    input: Schema.Struct({}),
    output: Schema.Json,
  });

/** The same worker: takes back a notice of connect's own once what it was about is over. */
export const withdrawNotice = defineFunction({
  description: "Takes back one of the calling worker's own notices.",
  id: "notify::withdraw",
  input: Schema.Struct({ deliveryId: Schema.String }),
  output: Schema.Unknown,
});

export const mcpServersReconnect = defineFunction({
  description:
    "Retries an approved HTTP connection with the existing credentials.",
  id: "mcp-client::servers::reconnect",
  input: ManualServer,
  output: Schema.Struct({ state: Schema.String }),
});

/**
 * mcp-client: has a server list its tools once on the live session, and says what came of it.
 * `outcome` is read as any text, so one a later client adds counts as no usable answer.
 */
export const mcpServersCheck = defineFunction({
  description: "Asks one of mcp-client's servers for its list of tools.",
  id: "mcp-client::servers::check",
  input: LoginServer,
  output: Schema.Struct({
    outcome: Schema.String,
    retry_after_secs: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  }),
});

/** mcp-client (iii's stock worker): start a sign-in to one of its servers. */
export const mcpLoginStart = defineFunction({
  description: "Starts mcp-client's sign-in to one server.",
  id: "mcp-client::login::start",
  input: Schema.Union([
    Schema.Struct({
      return_to: Schema.optionalKey(Schema.String),
      server: Schema.String,
    }),
    Schema.Struct({
      ...ManualServer.fields,
      return_to: Schema.optionalKey(Schema.String),
    }),
  ]),
  output: Schema.Struct({
    authorize_url: Schema.String,
    expires_at: Schema.Finite,
    redirect_uri: Schema.String,
  }),
});

/** mcp-client: finish a sign-in with the address the browser came back to. */
export const mcpLoginComplete = defineFunction({
  description: "Finishes mcp-client's sign-in.",
  id: "mcp-client::login::complete",
  input: Schema.Struct({ callback_url: Schema.String }),
  output: Schema.Unknown,
});

/**
 * mcp-client: its servers and the state of each (disabled, config_error, unapproved, connecting,
 * ready, unavailable, auth_failed, needs_login, as mcp-client's README lists them). `state` is
 * read as any text so a state a later client adds reads as unknown. Use the target only for an origin
 * check. Leave out diagnostics and everything reported by the remote server.
 */
export const mcpServersList = defineFunction({
  description: "Lists mcp-client's servers.",
  id: "mcp-client::servers::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    callback_url: Schema.optionalKey(Schema.String),
    private_addresses: Schema.optionalKey(Schema.String),
    servers: Schema.Array(
      Schema.Struct({
        approved: Schema.optionalKey(Schema.Boolean),
        auth: Schema.optionalKey(Schema.String),
        fingerprint: Schema.optionalKey(Schema.String),
        login: Schema.optionalKey(
          Schema.NullOr(
            Schema.Struct({
              expires_at: Schema.optionalKey(Schema.Finite),
              pending: Schema.Boolean,
            })
          )
        ),
        manual: Schema.optionalKey(Schema.Boolean),
        since: Schema.optionalKey(Schema.Finite),
        transport: Schema.optionalKey(Schema.String),
        target: Schema.optionalKey(Schema.String),
        name: Schema.String,
        state: Schema.String,
      })
    ),
  }),
});

/** An entry without credentials. The client discovers whether it needs a sign-in.
 * The marker distinguishes a new entry set up elsewhere even at the same address.
 */
export const SuggestedEntry = Schema.Struct({
  type: Schema.Literal("http"),
  url: Schema.String,
  "x-connect-id": Schema.String,
});

export const mcpConfigurationId = defineFunction({
  id: "mcp-client::configuration-id",
  description: "The id of mcp-client's own settings.",
  input: Schema.Struct({}),
  output: Schema.Struct({ id: Schema.String }),
});

export const configurationSet = defineFunction({
  id: "configuration::set",
  description: "Replace one settings entry.",
  input: Schema.Struct({ id: Schema.String, value: Schema.Json }),
  output: Schema.Unknown,
});

const GuardServer = Schema.Struct({ server: Schema.String });
const ServerNotHeld = Schema.TaggedStruct("ServerNotHeld", {
  code: Schema.Literals([
    "not_connect",
    "name_invalid",
    "named_already",
    "gate_unavailable",
  ]),
});

export const guardHold = defineFunction({
  id: "agent-guard::servers::hold",
  description: "Have agents ask before using this server's tools.",
  input: GuardServer,
  error: ServerNotHeld,
  output: Schema.Struct({
    server: Schema.String,
    held: Schema.Literal(true),
    added_to_gate: Schema.Boolean,
  }),
});

export const guardRelease = defineFunction({
  id: "agent-guard::servers::release",
  description: "Stop holding a removed server's tools.",
  input: GuardServer,
  error: ServerNotHeld,
  output: Schema.Struct({ server: Schema.String, held: Schema.Literal(false) }),
});

// Read just these fields until the guard's exported contract includes held_servers.
export const guardStatus = defineFunction({
  id: "agent-guard::status",
  description:
    "How agents may use MCP tools and which servers the guard holds.",
  input: Schema.Struct({}),
  output: Schema.Struct({
    hooked: Schema.Boolean,
    mode: Schema.Literals(["default_deny", "list"]),
    deny: Schema.Array(Schema.String),
    readOnlyOnly: Schema.Array(Schema.String),
    held_servers: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
});

/** One mcp-client entry for an account connect adds: always exactly this shape. */
export const McpEntry = Schema.Struct({
  auth: Schema.Struct({
    client_metadata_url: Schema.optionalKey(Schema.String),
    scopes: Schema.optionalKey(Schema.Array(Schema.String)),
    type: Schema.Literal("oauth"),
  }),
  type: Schema.Literal("http"),
  url: Schema.String,
});

/**
 * mcp-client: checks entries without keeping them, and answers each one's fingerprint, the
 * value approve binds. Shaped from mcp-client's README; `errors`, `warnings` and `effects` are
 * mcp-client's words and are only decoded leniently, never shown.
 */
export const mcpConfigValidate = defineFunction({
  description: "Checks mcp-client entries without keeping them.",
  id: "mcp-client::config::validate",
  input: Schema.Struct({
    mcpServers: Schema.Record(
      Schema.String,
      Schema.Union([McpEntry, SuggestedEntry])
    ),
  }),
  output: Schema.Struct({
    servers: Schema.Record(
      Schema.String,
      Schema.Struct({
        effects: Schema.optionalKey(Schema.Unknown),
        errors: Schema.optionalKey(Schema.Unknown),
        fingerprint: Schema.optionalKey(Schema.String),
        ok: Schema.Boolean,
        warnings: Schema.optionalKey(Schema.Unknown),
      })
    ),
  }),
});

/** mcp-client: approves exactly one entry, by its name and the fingerprint validate gave. */
export const mcpServersApprove = defineFunction({
  description: "Approves one mcp-client entry by name and fingerprint.",
  id: "mcp-client::servers::approve",
  input: Schema.Struct({ fingerprint: Schema.String, server: Schema.String }),
  output: Schema.Struct({ approved: Schema.Boolean }),
});

/**
 * mcp-client: signs one entry out: its session goes, nothing is deleted (credentials: null). The
 * state after is read as any text, as servers::list's is.
 */
export const mcpLoginSignOut = defineFunction({
  description: "Signs one mcp-client entry out.",
  id: "mcp-client::login::sign-out",
  input: LoginServer,
  output: Schema.Struct({ state: Schema.String }),
});

// The managed entries below are the interface agreed with the mcp-client side (a fork of stock
// mcp-client 0.2.5, not yet released); their final names and codes may still be adjusted there.
// A managed::* call that fails still answers over the wire, with { error: { code } }: each output
// is the success shape or that. A code not listed here fails decoding, which connect treats as a
// refusal that changes nothing. A mcp-client without them answers function_not_found.

/** Why mcp-client did not do what a managed::* call asked. */
export const McpManagedCode = Schema.Literals([
  // An entry set up by hand has that name.
  "MANUAL_CONFLICT",
  // The fingerprint is not the entry's, or not the one kept under the name.
  "FINGERPRINT_MISMATCH",
  // The name is kept for another worker.
  "NOT_OWNER",
  // The entry is not one mcp-client takes.
  "INVALID_ENTRY",
  // mcp-client's storage cannot be read or kept now.
  "UNAVAILABLE",
]);

const ManagedError = Schema.Struct({
  error: Schema.Struct({ code: McpManagedCode }),
});

/**
 * mcp-client: keeps one entry for the calling worker. The same caller, name, entry and fingerprint
 * again answers created: false. A stale entry can move to the current operator template.
 */
export const mcpManagedPut = defineFunction({
  description: "Keeps one mcp-client entry for the calling worker.",
  id: "mcp-client::managed::put",
  input: Schema.Struct({
    entry: McpEntry,
    fingerprint: Schema.String,
    server: Schema.String,
  }),
  output: Schema.Union([
    Schema.Struct({
      created: Schema.Boolean,
      fingerprint: Schema.String,
      server: Schema.String,
    }),
    ManagedError,
  ]),
});

/**
 * mcp-client: signs out and removes one entry the calling worker keeps. A name with no entry, and
 * none set up by hand, answers removed: false.
 */
export const mcpManagedRemove = defineFunction({
  description: "Removes one mcp-client entry the calling worker keeps.",
  id: "mcp-client::managed::remove",
  input: Schema.Struct({ fingerprint: Schema.String, server: Schema.String }),
  output: Schema.Union([
    Schema.Struct({ removed: Schema.Boolean }),
    ManagedError,
  ]),
});

/**
 * mcp-client: the entries the calling worker keeps. conflict: an entry set up by hand has the
 * same name.
 */
export const mcpManagedList = defineFunction({
  description: "Lists the mcp-client entries the calling worker keeps.",
  id: "mcp-client::managed::list",
  input: Schema.Struct({}),
  output: Schema.Union([
    Schema.Struct({
      servers: Schema.Array(
        Schema.Struct({
          conflict: Schema.Boolean,
          fingerprint: Schema.String,
          server: Schema.String,
          stale: Schema.optionalKey(Schema.Boolean),
        })
      ),
      // Keep the whole value for exact comparison. Decoding as McpEntry would drop extra keys.
      templates: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({ entry: Schema.Unknown, prefix: Schema.String })
        )
      ),
    }),
    ManagedError,
  ]),
});

/** The secrets layer's pick page, where a person chooses an item from their vault for a service. */
export const vaultPickOffer = defineFunction({
  description: "Offers a page to pick a vault item for a service.",
  id: "vault::pick::offer",
  input: Schema.Struct({
    account: Schema.optionalKey(Schema.String),
    for: Schema.String,
  }),
  output: Schema.Struct({ url: Schema.String }),
});

/**
 * iii's secrets worker: every secret's record, metadata only. Only the fields read here: `store`
 * (`vault` or `env`) and `backend`, the worker that keeps a vault value when it is not in the
 * secrets worker's own file, as SecretMeta in its src/api.rs serializes them (absent for one kept
 * there). Never a value.
 */
export const secretsList = defineFunction({
  description: "List secrets, metadata only.",
  id: "secrets::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    secrets: Schema.Array(
      Schema.Struct({
        backend: Schema.optionalKey(Schema.String),
        consumers: Schema.Array(Schema.String),
        name: Schema.String,
        store: Schema.optionalKey(Schema.String),
      })
    ),
  }),
});

/** The stock TypeSafe provider's model selector. Ignore stats, model details and provider text. */
export const typeSafeModels = defineFunction({
  description: "Lists TypeSafe models without running an evaluation.",
  id: "judge-typesafe::models::list",
  input: Schema.Struct({ timeout_ms: Schema.Int }),
  output: Schema.Union([
    Schema.Struct({
      status: Schema.Literal("ok"),
      models: Schema.Array(Schema.Struct({ name: Schema.String })),
    }),
    Schema.Struct({
      status: Schema.Literal("error"),
      code: Schema.String,
      http_status: Schema.optionalKey(Schema.NullOr(Schema.Int)),
    }),
  ]),
});

/** iii's browser: how the worker its chromium_provider names fared at the latest launch. */
export const browserChromium = defineFunction({
  description: "Says which Chromium iii's browser launches, and how it went.",
  id: "browser::chromium::status",
  input: Schema.Struct({}),
  output: Schema.Struct({
    /** What the browser runs its tabs in. Only Chromium has a program another worker supplies. */
    engine: Schema.optionalKey(Schema.String),
    provider: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          // Named as soon as the provider has answered, whether or not it is launched then.
          build: Schema.optionalKey(Schema.NullOr(Schema.String)),
          code: Schema.optionalKey(Schema.NullOr(Schema.String)),
          exit_code: Schema.optionalKey(Schema.NullOr(Schema.Int)),
          state: Schema.String,
          timestamp: Schema.Finite,
          worker: Schema.String,
        })
      )
    ),
  }),
});

/** The engine's settings entries and form registrations, without stored values. */
export const configurationList = defineFunction({
  description: "Lists the engine's settings entries.",
  id: "configuration::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    configurations: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        metadata: Schema.optionalKey(Schema.Unknown),
      })
    ),
  }),
});

/** iii's configuration: one entry's value as stored, its secret:// references unresolved. */
export const configurationGet = defineFunction({
  description: "Reads one settings entry as stored.",
  id: "configuration::get",
  input: Schema.Struct({ id: Schema.String, raw: Schema.Boolean }),
  output: Schema.Struct({ id: Schema.String, value: Schema.Unknown }),
});

/**
 * The engine: the workers connected to it, by the name each runs under, with the version each
 * reports when it connects. A name is one worker's only within a namespace, and `id` is the
 * connection's (calling-worker.ts). Only the fields read here; agent-guard reads `version` (a string, or null or absent for a worker that reports none).
 */
export const workersList = defineFunction({
  description: "Lists the workers connected to the engine.",
  id: "engine::workers::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    workers: Schema.Array(
      Schema.Struct({
        connected_at_ms: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
        id: Schema.optionalKey(Schema.String),
        name: Schema.NullOr(Schema.String),
        namespace: Schema.optionalKey(Schema.NullOr(Schema.String)),
        status: Schema.String,
        version: Schema.optionalKey(Schema.NullOr(Schema.String)),
      })
    ),
  }),
});

/** The engine: every registered function, with the worker that serves it. */
export const functionsList = defineFunction({
  description: "Lists the functions registered with the engine.",
  id: "engine::functions::list",
  input: Schema.Struct({
    // Lists internal functions too, which the engine leaves out unless asked.
    include_internal: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Struct({
    functions: Schema.Array(
      Schema.Struct({
        function_id: Schema.String,
        worker_name: Schema.NullOr(Schema.String),
      })
    ),
  }),
});

/** iii's web worker: one outbound request through its address guard, with only the fields used here. */
export const webFetch = defineFunction({
  description: "Outbound HTTP with an address guard (iii's web worker).",
  id: "web::fetch",
  input: Schema.Struct({
    follow_redirects: Schema.Boolean,
    max_bytes: Schema.Int,
    response_format: Schema.Literal("text"),
    timeout_ms: Schema.Int,
    url: Schema.String,
  }),
  output: Schema.Struct({
    error: Schema.optionalKey(Schema.NullOr(Schema.String)),
    ok: Schema.Boolean,
    status: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  }),
});

/**
 * web-sessions: start signing an account in to a site; the person finishes in iii's Browser app.
 * Only what connect uses is read: web-sessions' own sentence of what to do next (`how`) is another
 * worker's words, so it is left out of the answer as decoded and never reaches anyone.
 */
export const webSignIn = defineFunction({
  description: "Starts signing an account in to a site in web-sessions.",
  id: "web-sessions::accounts::sign-in",
  input: Schema.Struct({
    account: Schema.String,
    again: Schema.optionalKey(Schema.Boolean),
    opening_id: Schema.optionalKey(Schema.String),
    origin: Schema.optionalKey(Schema.String),
    site: Schema.String,
  }),
  output: Schema.Struct({
    expires_at: Schema.optionalKey(Schema.String),
    sign_in_id: Schema.optionalKey(Schema.String),
    state: Schema.Literals(["connected", "signing_in"]),
    tab: Schema.optionalKey(Schema.String),
  }),
});

/**
 * web-sessions: whether a sign-in to a site can start now. Only its code is read: its `reason` is
 * web-sessions' words, so it is left out of the answer as decoded; a code connect does not know is
 * said as one of its own.
 */
export const webCanSignIn = defineFunction({
  description: "Whether web-sessions can start a sign-in to a site now.",
  id: "web-sessions::accounts::can-sign-in",
  input: Schema.Struct({ site: Schema.String }),
  output: Schema.Struct({
    brings: Schema.optionalKey(Schema.Array(Schema.String)),
    brings_line: Schema.optionalKey(
      Schema.Struct({ host: Schema.String, name: Schema.String })
    ),
    ready: Schema.Boolean,
    why: Schema.optionalKey(Schema.String),
    route_state: Schema.optionalKey(Schema.String),
    route: Schema.optionalKey(Schema.String),
  }),
});

/** Only a tailscale worker with a console page serves this read. */
export const tailscaleConfigurationId = defineFunction({
  description: "The id of the tailscale worker's settings entry.",
  id: "tailscale::configuration-id",
  input: Schema.Struct({}),
  output: Schema.Struct({
    id: Schema.NonEmptyString.check(Schema.isTrimmed()),
  }),
  readOnly: true,
});

/** web-sessions: press the button of an account's waiting sign-in tab, as the tab's own does. */
export const webContinue = defineFunction({
  description: "Presses the button of a waiting sign-in in web-sessions.",
  id: "web-sessions::accounts::continue",
  input: Schema.Struct({ account: Schema.String, site: Schema.String }),
  output: Schema.Struct({
    checking: Schema.optionalKey(Schema.Boolean),
    continued: Schema.Boolean,
  }),
});

/**
 * web-sessions: try a sign-in the person already has elsewhere. Its reason is read as a code alone.
 * An older web-sessions has no such function.
 */
export const webBringSignIn = defineFunction({
  description: "Tries a sign-in the person brought, in web-sessions.",
  id: "web-sessions::accounts::bring-sign-in",
  input: Schema.Struct({
    account: Schema.String,
    secret_cookies: Schema.Array(OwnCookie),
    origin: Schema.optionalKey(Schema.String),
    site: Schema.String,
  }),
  output: Schema.Union([
    Schema.Struct({
      before: Schema.Literals(["new", "same", "other", "unknown"]),
      expires_at: Schema.String,
      name: Schema.optionalKey(Schema.String),
      outcome: Schema.Literal("ask"),
      sign_in_id: Schema.String,
    }),
    Schema.Struct({ outcome: Schema.Literal("refused"), why: Schema.String }),
  ]),
});

/** web-sessions: the person's yes to whose account a brought sign-in is. */
export const webConfirmBrought = defineFunction({
  description: "Connects an account on a sign-in the person brought.",
  id: "web-sessions::accounts::confirm-brought",
  input: Schema.Struct({
    account: Schema.String,
    opening_id: Schema.optionalKey(Schema.String),
    sign_in: Schema.String,
    site: Schema.String,
  }),
  output: Schema.Struct({ connected: Schema.Boolean }),
});

/** web-sessions: the person's no to it, or nobody waits for it any more. */
export const webDropBrought = defineFunction({
  description: "Forgets a sign-in the person brought.",
  id: "web-sessions::accounts::drop-brought",
  input: Schema.Struct({
    account: Schema.String,
    sign_in: Schema.String,
    site: Schema.String,
  }),
  output: Schema.Struct({ dropped: Schema.Boolean }),
});

/**
 * web-sessions: end one open sign-in because its person chose to stop. The account is then what it was
 * before. `ended: false` changed nothing. An older web-sessions has no such function.
 */
export const webEndSignIn = defineFunction({
  description: "Ends one open sign-in in web-sessions, keeping the account.",
  id: "web-sessions::accounts::end-sign-in",
  input: Schema.Struct({
    account: Schema.String,
    sign_in: Schema.String,
    site: Schema.String,
  }),
  output: Schema.Struct({ ended: Schema.Boolean }),
});

/** web-sessions: a check asked for again too soon, and when it may be made. */
export class WebTooFast extends Schema.TaggedError<WebTooFast>()("TooFast", {
  retry_after_ms: Schema.Int,
}) {}

/**
 * web-sessions: open the site as an account and ask whether it is signed in. On an account whose
 * sign-in could not be confirmed, that is the sign-in kept for it. Only its codes are read.
 */
export const webCheck = defineFunction({
  description: "Checks an account's sign-in to a site in web-sessions.",
  error: WebTooFast,
  id: "web-sessions::accounts::check",
  input: Schema.Struct({
    account: Schema.String,
    // The sign-in kept for it, where there is one, though the account is connected. A web-sessions
    // from before checks the account.
    kept: Schema.optionalKey(Schema.Literal(true)),
    site: Schema.String,
  }),
  output: Schema.Struct({
    kept_check: Schema.optionalKey(Schema.String),
    state: Schema.String,
    why: Schema.optionalKey(Schema.String),
  }),
});

/** web-sessions: drop the sign-in kept for an account because it could not be confirmed. */
export const webDiscard = defineFunction({
  description: "Discards a sign-in web-sessions could not confirm.",
  id: "web-sessions::accounts::discard",
  input: Schema.Struct({ account: Schema.String, site: Schema.String }),
  output: Schema.Struct({ discarded: Schema.Boolean }),
});

/**
 * What web-sessions says of one of its accounts, as web-sessions::accounts::list answers: connect
 * believes this list, read from the worker that keeps web sessions, and nothing an event carries.
 */
export const WebAccountState = Schema.Struct({
  active_sign_in: Schema.optionalKey(Schema.NullOr(Schema.String)),
  // Only while one is open: its tab in iii's browser, and when the wait for the person ends.
  active_tab: Schema.optionalKey(Schema.String),
  active_until: Schema.optionalKey(Schema.String),
  check_status: Schema.optionalKey(Schema.Int),
  // Its checks since then could not finish. An older web-sessions does not say so.
  check_missed: Schema.optionalKey(Schema.Struct({ since: Schema.String })),
  // Kept because the site could not confirm it. An older web-sessions does not say so.
  kept_sign_in: Schema.optionalKey(
    Schema.Struct({
      checking: Schema.optionalKey(Schema.Boolean),
      since: Schema.String,
    })
  ),
  // Called signed out, and still looked at again by itself. An older web-sessions does not say so.
  looks_again: Schema.optionalKey(Schema.Boolean),
  account: Schema.String,
  checked_at: Schema.optionalKey(Schema.String),
  // Only for a connected account whose sign-in cannot renew itself.
  ends_at: Schema.optionalKey(Schema.String),
  fix: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "What the person does to fix it, in a sentence, when it needs them.",
    })
  ),
  site: Schema.String,
  sign_ins: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        state: Schema.Literals(["connected", "needs_person"]),
        why: Schema.optionalKey(Schema.String),
      })
    )
  ),
  state: Schema.Literals(["connected", "needs_person", "signing_in"]),
  why: Schema.optionalKey(Schema.String),
});
export type WebState = typeof WebAccountState.Type;

/** web-sessions: every site's accounts and their state, for an account manager such as connect. */
export const webAccountsList = defineFunction({
  description: "Lists web-sessions' accounts and their state.",
  id: "web-sessions::accounts::list",
  input: Schema.Struct({
    site: Schema.optionalKey(Schema.String),
    include_active: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Struct({
    accounts: Schema.Array(WebAccountState),
    sites: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          site: Schema.String,
          origins: Schema.Array(Schema.String),
          sign_in_at: Schema.optionalKey(
            Schema.Record(Schema.String, Schema.String)
          ),
        })
      )
    ),
  }),
});

/** web-sessions: forget an account's saved session (the site itself is not told). */
export const webForget = defineFunction({
  description: "Forgets an account's saved session in web-sessions.",
  id: "web-sessions::accounts::forget",
  input: Schema.Struct({ account: Schema.String, site: Schema.String }),
  output: Schema.Struct({ forgotten: Schema.Boolean }),
});

/**
 * iii's stock browser: open a tab. Connect opens a sign-in's consent page in it with `allow`, the
 * one path of the hub its operator lists for connect (`host_exceptions`), so the vendor can send
 * the tab back to connect's callback; the browser refuses an `allow` its operator did not list for
 * the caller. Only what connect sends and reads is declared (browser/src/functions/sessions.rs).
 */
export const browserStart = defineFunction({
  description: "Opens a tab in iii's browser.",
  id: "browser::sessions::start",
  input: Schema.Struct({
    allow: Schema.Array(Schema.String),
    incognito: Schema.Boolean,
    preview: Schema.Boolean,
    ttl_ms: Schema.Int,
    url: Schema.String,
  }),
  output: Schema.Struct({
    error: Schema.optionalKey(Schema.NullOr(Schema.String)),
    session_id: Schema.String,
  }),
});

/** iii's stock browser: close a tab. The profile and its cookies stay. */
export const browserStop = defineFunction({
  description: "Closes a tab in iii's browser.",
  id: "browser::sessions::stop",
  input: Schema.Struct({ session_id: Schema.String }),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

/**
 * iii's stock browser: whether it would open a tab with this `allow` for the caller, opening
 * none. `exception_tabs: 1` says the browser has excepted tabs that `sessions::stop` closes; a
 * browser without this function, or that does not say so, has not.
 */
export const browserCanStart = defineFunction({
  description: "Whether iii's browser would open a tab with this allow.",
  id: "browser::sessions::can-start",
  input: Schema.Struct({ allow: Schema.Array(Schema.String) }),
  output: Schema.Struct({
    exception_tabs: Schema.optionalKey(Schema.Int),
    granted: Schema.Boolean,
  }),
});

/** iii's console: its tabs and the screens each shows, as far as connect reads them. */
export const workspaceList = defineFunction({
  description: "Lists what iii's console shows.",
  id: "ade::workspace::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    tabs: Schema.Array(
      Schema.Struct({ screens: Schema.Array(Schema.NullOr(Schema.String)) })
    ),
  }),
});

/** iii's console: show a screen, where it is already open or beside the chat. */
export const workspaceOpen = defineFunction({
  description: "Shows a screen in iii's console.",
  id: "ade::workspace::open",
  input: Schema.Struct({ screen: Schema.String }),
  output: Schema.Struct({ tab_id: Schema.String }),
});

/** iii's console: take a screen away wherever it is shown. */
export const workspaceClose = defineFunction({
  description: "Closes a screen in iii's console.",
  id: "ade::workspace::close",
  input: Schema.Struct({ screen: Schema.String }),
  output: Schema.Struct({ tab_ids: Schema.Array(Schema.String) }),
});

/** iii's stock browser: its open tabs, as far as connect reads them. */
export const browserSessions = defineFunction({
  description: "Lists iii's browser's tabs.",
  id: "browser::sessions::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    sessions: Schema.Array(
      Schema.Struct({
        host_exception: Schema.optionalKey(Schema.Boolean),
        host_exception_starter: Schema.optionalKey(
          Schema.NullOr(Schema.String)
        ),
        session_id: Schema.String,
      })
    ),
  }),
});
