// What web-sessions offers: a website's own pages, signed in as an account, for a service worker
// whose service has no API for that account. A service worker imports `web-sessions/site`
// (src/site.ts), not these contracts directly; agents use the service worker's functions.
import { Schema } from "effect";
import { CallFailed, defineFunction } from "iii-effect/contract";

import {
  CallFailure,
  NotAllowed,
  RunFailure,
  SiteUnavailable,
} from "./failures.ts";
import { AccountName, Guest } from "./fields.ts";
import { Site, SiteId } from "./site-shape.ts";
import { acts, Intent, Method, Path, Step } from "./step-shape.ts";

export {
  CONTRACT,
  CONTRACTS,
  registrationContract,
  Site,
  SiteId,
} from "./site-shape.ts";
export {
  acts,
  Field,
  Intent,
  Method,
  Path,
  Step,
  Target,
} from "./step-shape.ts";
export {
  AccountState,
  canSignIn,
  changed,
  continueSignIn,
  check,
  CheckMissed,
  discard,
  discover,
  discoveries,
  endSignIn,
  listAccounts,
  Login,
  Seen,
  signIn,
  signOut,
} from "./account-contracts.ts";
export {
  bringSignIn,
  confirmBrought,
  dropBrought,
} from "./brought-contracts.ts";
export {
  CallFailure,
  Failure,
  MaybeDone,
  NeedsPerson,
  NotAllowed,
  NotAllowedCode,
  NotAsAgreed,
  PageChanged,
  RouteUnavailable,
  RunFailure,
  SiteUnavailable,
  TooFast,
  UnknownSite,
  Why,
} from "./failures.ts";
export { AccountName, Guest, RequestHeader } from "./fields.ts";
export {
  handOverCancel,
  handOverOnDone,
  handOverStart,
  handOverStatus,
} from "./hand-over-contracts.ts";

// ── Functions ───────────────────────────────────────────────────────────────────────────────

const Results = Schema.Record(Schema.String, Schema.Json).annotate({
  description: "Each read or json step's result, under its `as`",
});

/** The origin a run acts on: its home, where its pages and paths go. */
const RunOrigin = Schema.String.annotate({
  description:
    "Which of the site's origins the run acts on: its pages, go steps and endpoints without a host of their own go there. Exactly one of the site's origins, else NotAllowed with nothing sent; its first when left out. An approved write runs only on the origin it was approved for",
});

/** The origin a JSON call or a download acts on, or the host of the endpoint it means. */
const CallOrigin = Schema.String.annotate({
  description:
    "Which of the site's origins the call acts on, as a run's origin: endpoints without a host of their own go there. Also the endpoint's host when two of the site's hosts declare the same path (an API host the site lists in apis). Its first origin when left out; any other host is refused with nothing sent",
});

export const run = defineFunction({
  title: "Do steps on a website",
  callerBound: true,
  description:
    "Runs steps on a website's own pages, signed in as an account, and returns what they read. Its effect is read from its steps: one that clicks, types or calls a non-GET endpoint is a write, refused under intent read, and must show a preview before it acts. web-sessions cannot know a person approved anything: the calling service worker builds intent.approved with its kit's approvedWrite from the facts the person approved, its own arguments, and succeeds only on a person's recorded allow for exactly those, used once. A failure after the step marked commits is MaybeDone: read the site back before trying again. For service workers, not agents: an agent calls the service worker's function.",
  error: RunFailure,
  guard: {
    // From the steps, never from the caller's word: a run that acts is a write.
    facts: ({ account, steps }) => ({
      ...(account === undefined ? {} : { account }),
      effect: steps.some(acts) ? "write" : "read",
    }),
  },
  id: "web-sessions::run",
  input: Schema.Struct({
    account: Schema.optionalKey(AccountName),
    guest: Schema.optionalKey(Guest),
    intent: Intent,
    origin: Schema.optionalKey(RunOrigin),
    require_egress: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "Accepted and ignored: a call does not choose where it leaves. The person sets that in web-sessions' routes setting",
      })
    ),
    site: SiteId,
    steps: Schema.Array(Step).check(Schema.isMinLength(1)),
  }),
  output: Schema.Struct({
    account: Schema.String,
    results: Results,
    stopped: Schema.optionalKey(
      Schema.Literal("preview").annotate({
        description:
          "The write run stopped at a preview that waits for the person's approval; nothing after it ran",
      })
    ),
  }),
});

export const json = defineFunction({
  title: "Read or change data on a website",
  callerBound: true,
  description:
    "Calls one of a website's own JSON endpoints as a signed-in account, without opening a page. For service workers, not agents.",
  error: CallFailure,
  guard: {
    facts: ({ account, method }) => ({
      ...(account === undefined ? {} : { account }),
      effect: method === "GET" ? "read" : "write",
    }),
  },
  id: "web-sessions::json",
  input: Schema.Struct({
    account: Schema.optionalKey(AccountName),
    body: Schema.optionalKey(Schema.Json),
    guest: Schema.optionalKey(Guest),
    headers: Schema.optionalKey(
      // Any name decodes, so a refused one reaches the handler and is refused, not dropped.
      Schema.Record(Schema.String, Schema.String).annotate({
        description:
          "Headers the site's own pages send that the description lets a caller set on this endpoint (endpoints[].headers), such as a signed-out visitor's token; anything else is refused",
      })
    ),
    method: Method,
    origin: Schema.optionalKey(CallOrigin),
    path: Path,
    query: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    require_egress: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "Accepted and ignored: a call does not choose where it leaves. The person sets that in web-sessions' routes setting",
      })
    ),
    approved: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)).annotate({
        description:
          "Set by the kit from approvedJson, never by hand: the digest of exactly this request, for a write the person approved. A request that differs is refused before anything is sent",
      })
    ),
    nonce: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/u)).annotate({
        description:
          "Set by the kit from approvedJson with approved, never by hand: the write is sent once. web-sessions spends it as it sends, and a call with one already spent is refused with nothing sent",
      })
    ),
    site: SiteId,
  }),
  output: Schema.Struct({
    account: Schema.String,
    body: Schema.Json.annotate({
      description:
        "The site's JSON; null when it was empty, and for a redirect",
    }),
    content_type: Schema.optionalKey(Schema.String),
    status: Schema.Int,
  }),
});

export const register = defineFunction({
  title: "Register a website",
  callerBound: true,
  // Writes web-sessions' own registry of the site; no account is touched.
  onBehalf: "nobody_else",
  description:
    "A service worker declaring its website: origins, the paths its pages use, how to tell it is signed in, and how fast a person goes.",
  error: Schema.Union([NotAllowed, SiteUnavailable, CallFailed]),
  guard: { unguarded: "Describes a site; reads and acts on no account." },
  id: "web-sessions::sites::register",
  input: Site,
  output: Schema.Struct({
    contract: Schema.Int.annotate({
      description: "The contract this web-sessions speaks",
    }),
    site: SiteId,
  }),
});

export const download = defineFunction({
  title: "Download a file from a website",
  callerBound: true,
  // A file the account's pages offer, fetched with GET: nothing changes.
  readOnly: true,
  description:
    "Downloads a file one of the site's own pages offers (a ticket's PDF, a receipt) as an account, as base64. For service workers, not agents.",
  error: CallFailure,
  guard: {
    facts: ({ account }) => ({
      ...(account === undefined ? {} : { account }),
      effect: "read",
    }),
  },
  id: "web-sessions::download",
  input: Schema.Struct({
    account: Schema.optionalKey(AccountName),
    guest: Schema.optionalKey(Guest),
    headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    origin: Schema.optionalKey(CallOrigin),
    path: Path,
    query: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    require_egress: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "Accepted and ignored: a call does not choose where it leaves. The person sets that in web-sessions' routes setting",
      })
    ),
    site: SiteId,
  }),
  output: Schema.Struct({
    account: Schema.String,
    base64: Schema.String,
    content_type: Schema.optionalKey(Schema.String),
    status: Schema.Int,
  }),
});

export const forHost = defineFunction({
  title: "Decide how the browser reaches a website",
  callerBound: true,
  description:
    "Answers iii's browser filtering proxy before it dials a new host: whether the host uses the engine or a named egress route. It matches registered site origins to site-level routes, and returns a route only while the tailscale worker holds its SOCKS gate and proves the exit address. Only the browser worker may call it.",
  error: NotAllowed,
  id: "web-sessions::routes::for-host",
  input: Schema.Struct({
    host: Schema.NonEmptyString.annotate({
      description: "The host iii's browser filtering proxy is about to dial",
    }),
  }),
  output: Schema.Union([
    Schema.Struct({ via: Schema.Literal("engine") }),
    Schema.Struct({
      proxy: Schema.String,
      route: Schema.String,
      via: Schema.Literal("route"),
    }),
    Schema.Struct({
      reason: Schema.String,
      route: Schema.String,
      via: Schema.Literal("refused"),
    }),
  ]),
  readOnly: true,
});

/** Where the person set traffic to leave; without one it leaves from the engine. */
const RouteSet = Schema.Struct({
  egress: Schema.optionalKey(
    Schema.String.annotate({
      description: "The egress route of iii's tailscale worker, by its name.",
    })
  ),
  on_down: Schema.Literals(["fail", "direct"]).annotate({
    description:
      "While the route is not available: fail refuses the call, direct lets it leave from the engine.",
  }),
  runs_on: Schema.Literals(["engine", "device", "hosted"]),
});

export const listRoutes = defineFunction({
  callerBound: true,
  description:
    "Which egress route each registered site and account is set to, for the map in apps. What the person set, never whether traffic took it. No sign-in data.",
  error: Schema.Union([NotAllowed, SiteUnavailable, CallFailed]),
  guard: {
    unguarded:
      "Only apps may read which route a site is set to. No accounts are read.",
  },
  id: "web-sessions::routes::list",
  input: Schema.Struct({}),
  internal: true,
  // An observer would be told as well.
  observable: false,
  output: Schema.Struct({
    sites: Schema.Array(
      Schema.Struct({
        accounts: Schema.Array(
          Schema.Struct({ account: Schema.String, route: RouteSet })
        ).annotate({
          description:
            "The accounts with a route of their own, which wins over the site's.",
        }),
        id: Schema.String,
        owner: Schema.optionalKey(
          Schema.String.annotate({
            description:
              "The worker that registered the site; absent for one that is only named in the setting.",
          })
        ),
        route: Schema.optionalKey(RouteSet),
      })
    ),
  }),
  readOnly: true,
});

export const siteHosts = defineFunction({
  callerBound: true,
  description:
    "Page hosts and their registered workers for browser-hints. No account, API or sign-in data.",
  id: "web-sessions::sites::hosts",
  internal: true,
  input: Schema.Struct({}),
  output: Schema.Struct({
    sites: Schema.Array(
      Schema.Struct({
        id: SiteId,
        owner: Schema.String,
        hosts: Schema.Array(Schema.String),
      })
    ),
  }),
  readOnly: true,
  guard: {
    unguarded:
      "Only browser-hints may read these page hostnames. No accounts are read.",
  },
  error: Schema.Union([NotAllowed, SiteUnavailable, CallFailed]),
});
