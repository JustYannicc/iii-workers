// What web-sessions offers: a website's own pages, signed in as an account, for a service worker
// whose service has no API for that account. A service worker imports `web-sessions/site`
// (src/site.ts), not these contracts directly; agents use the service worker's functions.
import { Schema } from "effect";
import { CallFailed, defineFunction } from "iii-effect/contract";

import { Failure, NotAllowed, SiteUnavailable } from "./failures.ts";
import { AccountName, Guest } from "./fields.ts";
import { Site, SiteId } from "./site-shape.ts";
import { acts, Intent, Method, Path, Step } from "./step-shape.ts";

export { CONTRACT, Site, SiteId } from "./site-shape.ts";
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
  changed,
  check,
  discover,
  discoveries,
  listAccounts,
  Login,
  Seen,
  signIn,
  signOut,
} from "./account-contracts.ts";
export {
  Failure,
  NeedsPerson,
  NotAllowed,
  NotAsAgreed,
  PageChanged,
  RouteUnavailable,
  SiteUnavailable,
  TooFast,
  UnknownSite,
  Why,
} from "./failures.ts";
export { AccountName, Guest, RequestHeader } from "./fields.ts";

// ── Functions ───────────────────────────────────────────────────────────────────────────────

const Results = Schema.Record(Schema.String, Schema.Json).annotate({
  description: "Each read or json step's result, under its `as`",
});

export const run = defineFunction({
  description:
    "Runs steps on a website's own pages, signed in as an account, and returns what they read. Its effect is read from its steps: one that clicks, types or calls a non-GET endpoint is a write, refused under intent read, and must show a preview before it acts. web-sessions cannot know a person approved anything: intent.approved is the caller echoing a digest web-sessions computed, so the calling service worker succeeds only on a person's recorded allow for exactly the preview's words, used once. For service workers, not agents: an agent calls the service worker's function.",
  error: Failure,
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
    require_egress: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "Refuse with RouteUnavailable, before anything is sent, unless the account is set to leave by this egress route",
      })
    ),
    site: SiteId,
    steps: Schema.Array(Step).check(Schema.isMinLength(1)),
  }),
  output: Schema.Struct({
    account: Schema.String,
    previews: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.String).annotate({
        description:
          "Each preview step's digest, by its `as`: what the person approves is passed back as intent.approved",
      })
    ),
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
  description:
    "Calls one of a website's own JSON endpoints as a signed-in account, without opening a page. For service workers, not agents.",
  error: Failure,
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
    origin: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "The endpoint's host, when two of the site's hosts declare the same path",
      })
    ),
    path: Path,
    query: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    require_egress: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "Refuse with RouteUnavailable, before anything is sent, unless the account is set to leave by this egress route",
      })
    ),
    site: SiteId,
  }),
  output: Schema.Struct({
    account: Schema.String,
    body: Schema.Json,
    content_type: Schema.optionalKey(Schema.String),
    status: Schema.Int,
  }),
});

export const register = defineFunction({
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
  description:
    "Downloads a file one of the site's own pages offers (a ticket's PDF, a receipt) as an account, as base64. For service workers, not agents.",
  error: Failure,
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
    origin: Schema.optionalKey(Schema.String),
    path: Path,
    query: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    require_egress: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "Refuse with RouteUnavailable, before anything is sent, unless the account is set to leave by this egress route",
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
