/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The account-facing contracts: listing, signing in, checking and forgetting accounts, and
// recording what a site's own pages call.
import { Schema } from "effect";
import { CallFailed, defineFunction, SecretRef } from "iii-effect";

import {
  CheckStatus,
  Failure,
  NeedsPerson,
  NotAllowed,
  RouteState,
  RouteUnavailable,
  SiteUnavailable,
  TooFast,
  UnknownSite,
  Why,
} from "./failures.ts";
import { AccountName, Guest } from "./fields.ts";
import { SiteId } from "./site-shape.ts";

export const AccountState = Schema.Struct({
  account: Schema.String,
  checked_at: Schema.optionalKey(Schema.String),
  check_status: CheckStatus,
  ends_at: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "When a connected account's sign-in ends for good, as ISO 8601: the site's login page holds no login that could renew it. Absent when it can renew and when nobody can tell",
    })
  ),
  fix: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "What the person does to bring a needs_person account back, in a sentence",
    })
  ),
  site: Schema.String,
  state: Schema.Literals(["connected", "needs_person", "signing_in"]),
  why: Schema.optionalKey(Why),
});
export type AccountState = typeof AccountState.Type;

/** Checks of a connected account that could not finish, in a row (missed.ts). */
export const CheckMissed = Schema.Struct({
  since: Schema.String.annotate({
    description: "When the first of them was, as ISO 8601",
  }),
});
export type CheckMissed = typeof CheckMissed.Type;

const Misses = {
  check_missed: Schema.optionalKey(
    CheckMissed.annotate({
      description:
        "Every check of this connected account since then could not finish (the site or the browser did not answer, or the answer could not be read). That says nothing of the sign-in: state and checked_at are the last finished check's. Checks go on by themselves, further and further apart. Absent once one finishes, and from a web-sessions older than this field",
    })
  ),
};

const Looks = {
  looks_again: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "On a needs_person account whose why is signed_out: its site can say so for a while when it is not, and web-sessions still looks again by itself over the next hours, so the account may come back without its person. Absent once no look is left, on a site whose description does not ask for them, and from a web-sessions older than this field",
    })
  ),
};

/** A sign-in kept beside the account's session, since the site's check could not confirm it. */
export const KeptSignIn = Schema.Struct({
  checking: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description: "It is being checked now",
    })
  ),
  since: Schema.String.annotate({
    description: "When the person signed in, as ISO 8601",
  }),
});
export type KeptSignIn = typeof KeptSignIn.Type;

const Keeps = {
  kept_sign_in: Schema.optionalKey(
    KeptSignIn.annotate({
      description:
        "A sign-in the person finished and the site's check could not confirm, whether or not the account works without it. accounts::check with kept: true checks it, accounts::discard drops it, and it ends by itself after seven days. Absent when none is kept, and from a web-sessions older than this field",
    })
  ),
};

export const listAccounts = defineFunction({
  title: "List website accounts",
  callerBound: true,
  description:
    "Signed-in web accounts of the sites the calling worker registered (every site for an account manager such as connect), with their state (connected, needs_person and why, signing_in), never their sessions.",
  guard: { facts: () => ({ effect: "read" }) },
  id: "web-sessions::accounts::list",
  input: Schema.Struct({
    site: Schema.optionalKey(SiteId),
    include_active: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "For account managers, include each account's current sign-in id or null when no sign-in is active.",
      })
    ),
  }),
  output: Schema.Struct({
    accounts: Schema.Array(
      Schema.Struct({
        ...AccountState.fields,
        ...Misses,
        ...Looks,
        ...Keeps,
        active_sign_in: Schema.optionalKey(Schema.NullOr(Schema.String)),
        active_tab: Schema.optionalKey(
          Schema.String.annotate({
            description:
              "The browser tab the active sign-in waits in, once it is open.",
          })
        ),
        active_until: Schema.optionalKey(
          Schema.String.annotate({
            description: "When that tab stops waiting, as ISO 8601.",
          })
        ),
        sign_ins: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              id: Schema.String,
              state: Schema.Literals(["connected", "needs_person"]),
              why: Schema.optionalKey(Why),
            })
          ).annotate({
            description:
              "Recent tab outcomes by sign_in_id, for account managers.",
          })
        ),
      })
    ),
    sites: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          origins: Schema.Array(Schema.String).annotate({
            description:
              "Where the site lives: a sign-in may name any of these as its origin",
          }),
          sign_in_at: Schema.optionalKey(
            Schema.Record(Schema.String, Schema.String).annotate({
              description:
                "Which origin signs in on which provider, for a site whose origins sign in on their own (one store per country); each is signed in separately",
            })
          ),
          site: Schema.String,
        })
      ).annotate({
        description:
          "Each site listed (the accounts' sites, and the one asked for), with its origins; absent from a web-sessions older than origins",
      })
    ),
  }),
  readOnly: true,
});

/** An origin a call acts on, from the site's description; its first when left out. */
export const CallOrigin = Schema.String.annotate({
  description:
    "Which of the site's origins to sign in on (its sign-in page, on that origin's provider where the site names one); exactly one of the site's origins, its first when left out",
});

/**
 * Where a password manager keeps the account's login, by reference; given only when the
 * person allowed signing in without them. The values are read only to fill the sign-in form.
 */
export const Login = Schema.Struct({
  one_time_code: Schema.optionalKey(
    SecretRef.annotate({
      description:
        "The one-time-code seed (a base32 TOTP secret, or its otpauth://totp/ address), when the site asks for a code",
    })
  ),
  password: SecretRef,
  username: SecretRef,
});
export type Login = typeof Login.Type;

export const signIn = defineFunction({
  title: "Sign in to a website",
  callerBound: true,
  // Signs the person's own account in.
  onBehalf: "nobody_else",
  description:
    "Starts signing an account in to a site: from the vault when a login is given, else in a browser tab the person finishes in iii's Browser app. Returns at once; the account turns connected or needs_person.",
  error: Schema.Union([
    UnknownSite,
    SiteUnavailable,
    RouteUnavailable,
    TooFast,
    NotAllowed,
    CallFailed,
  ]),
  guard: {
    facts: ({ account }) => ({ account, effect: "write" }),
  },
  id: "web-sessions::accounts::sign-in",
  input: Schema.Struct({
    account: AccountName,
    again: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Set only when the person asked to replace a connected session.",
      })
    ),
    login: Schema.optionalKey(Login),
    opening_id: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Connect's own reference for a first sign-in. Other callers omit it.",
      })
    ),
    origin: Schema.optionalKey(CallOrigin),
    site: SiteId,
  }),
  output: Schema.Struct({
    how: Schema.String.annotate({
      description: "What the person does next, if anything",
    }),
    sign_in_id: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Matches this tab to its result in accounts::list, independent of the account's current state.",
      })
    ),
    state: Schema.Literals(["connected", "signing_in"]),
    tab: Schema.optionalKey(
      Schema.String.annotate({
        description:
          'The browser tab the person finishes in: its session id, which the console\'s Browser app selects from #/worker/browser/browser?context={"sessionId":"<tab>"}',
      })
    ),
    expires_at: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "When the tab stops waiting (ISO 8601): an open tab is checked once even without Continue",
      })
    ),
  }),
});

export const check = defineFunction({
  title: "Check whether a website is signed in",
  callerBound: true,
  // Renews the person's own session.
  onBehalf: "nobody_else",
  description:
    "Opens a site as an account to see whether it is still signed in, letting its pages renew the session and saving it; call it shortly before a call that must not wait for a renewal.",
  error: Failure,
  guard: { facts: ({ account }) => ({ account, effect: "read" }) },
  id: "web-sessions::accounts::check",
  input: Schema.Struct({
    account: AccountName,
    kept: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description:
          "Check the sign-in kept as not confirmed, on a connected account too: its own session stays as it is unless the site says yes to the kept one. Without one kept, the account is checked as usual",
      })
    ),
    site: SiteId,
  }),
  output: Schema.Struct({
    ...AccountState.fields,
    ...Misses,
    kept_check: Schema.optionalKey(
      Schema.Literals(["confirmed", "dropped", "running", "unclear"]).annotate({
        description:
          "What became of the kept sign-in, when that was checked: confirmed, the account now uses it; dropped, it is no good; unclear, it is still kept; running, another check of it has not ended and this call started none",
      })
    ),
    fresh_until: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "When the first credential the site's API takes runs out, where it says so itself (a token with an expiry); absent when it does not say",
      })
    ),
  }),
});

export const canSignIn = defineFunction({
  title: "Check whether a sign-in can start",
  callerBound: true,
  description:
    "Whether a sign-in to a site can start now, and if not, why in words: the site described to web-sessions, its route available, the browser answering. For an account manager (Connect) to offer a sign-in only when it can start. Changes nothing.",
  error: Schema.Union([UnknownSite, SiteUnavailable, NotAllowed, CallFailed]),
  guard: {
    facts: ({ account }) =>
      account === undefined ? { effect: "read" } : { account, effect: "read" },
  },
  id: "web-sessions::accounts::can-sign-in",
  input: Schema.Struct({
    account: Schema.optionalKey(AccountName),
    origin: Schema.optionalKey(CallOrigin),
    site: SiteId,
  }),
  output: Schema.Struct({
    brings: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description:
          "With ready: the hosts whose cookies accounts::bring-sign-in takes for this site. Left out where the site keeps its sign-in in the page's storage, which cookies do not carry",
      })
    ),
    brings_line: Schema.optionalKey(
      Schema.Struct({ host: Schema.String, name: Schema.String }).annotate({
        description:
          "With brings: the one request of the site's pages whose cookies hold the sign-in, by the last part of its path and its host, where the pages fetch the account's token from a host of its own. Left out where any page's request will do",
      })
    ),
    ready: Schema.Boolean,
    why: Schema.optionalKey(
      Schema.Literals([
        "unknown_site",
        "route_unavailable",
        "browser_unavailable",
      ]).annotate({
        description:
          "unknown_site: no worker has described the site; route_unavailable: the egress route it needs is not up; browser_unavailable: iii's browser does not answer",
      })
    ),
    reason: Schema.optionalKey(
      Schema.String.annotate({
        description: "What is missing, in words a person reads",
      })
    ),
    route_state: Schema.optionalKey(
      RouteState.annotate({
        description:
          "With route_unavailable, why, as a code: down (not up, cause not stated), exit_offline (its exit node is offline), starting (up, gates or proxy or exit proof not there yet), no_tailscale (the tailscale worker does not answer), browser_takes_no_proxy (iii's browser here takes no proxy per tab), elsewhere (the route runs on another device)",
      })
    ),
    route: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "With route_unavailable, the egress route's name as the person set it in web-sessions' routes setting, such as home",
      })
    ),
  }),
  readOnly: true,
});

export const continueSignIn = defineFunction({
  title: "Continue a waiting sign-in",
  callerBound: true,
  // Ends the person's own sign-in, as the Continue banner in its tab does.
  onBehalf: "nobody_else",
  description:
    "Presses Continue on an account's waiting sign-in tab, as the banner in the tab does, once the person has signed in there: for an account manager's page (Connect's row). The account then turns connected or needs_person.",
  error: Schema.Union([UnknownSite, SiteUnavailable, NotAllowed, CallFailed]),
  guard: { facts: ({ account }) => ({ account, effect: "write" }) },
  id: "web-sessions::accounts::continue",
  input: Schema.Struct({ account: AccountName, site: SiteId }),
  output: Schema.Struct({
    checking: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "True when nothing waited for Continue because the sign-in is still going on, such as while the site is asked whether it worked. Keep waiting for its result.",
      })
    ),
    continued: Schema.Boolean.annotate({
      description: "False when no sign-in of that account was waiting",
    }),
  }),
});

export const endSignIn = defineFunction({
  title: "End an open sign-in",
  callerBound: true,
  // Ends the person's own open sign-in; nothing saved is lost, and nobody else is reached.
  onBehalf: "nobody_else",
  description:
    "Ends one open sign-in of an account and closes its tab, because the person chose to stop. The account and its saved session stay as they were before it, and no failure is recorded. For an account manager's page only.",
  error: Schema.Union([UnknownSite, SiteUnavailable, NotAllowed, CallFailed]),
  guard: { facts: ({ account }) => ({ account, effect: "write" }) },
  id: "web-sessions::accounts::end-sign-in",
  input: Schema.Struct({
    account: AccountName,
    sign_in: Schema.NonEmptyString.annotate({
      description:
        "The sign-in to end: the sign_in_id accounts::sign-in answered, which accounts::list gives as active_sign_in",
    }),
    site: SiteId,
  }),
  output: Schema.Struct({
    ended: Schema.Boolean.annotate({
      description:
        "False, with nothing changed, unless the tab of exactly that sign-in was waiting for the person: its tab may still be opening, the site may be being asked whether it worked, or it was replaced or is over. Read the account again then",
    }),
  }),
});

export const discard = defineFunction({
  title: "Discard a sign-in that can't be checked",
  callerBound: true,
  // Drops the person's own unfinished sign-in; it reaches nobody else.
  keeps:
    "Only a sign-in the site never confirmed goes; the account's own session stays.",
  onBehalf: "nobody_else",
  description:
    "Discards the sign-in kept for an account because the site's check could not confirm it. The account's own session, where it has one, stays: the site is opened to see whether it still works. For an account manager's page only.",
  error: Schema.Union([UnknownSite, SiteUnavailable, NotAllowed, CallFailed]),
  guard: { facts: ({ account }) => ({ account, effect: "write" }) },
  id: "web-sessions::accounts::discard",
  input: Schema.Struct({ account: AccountName, site: SiteId }),
  output: Schema.Struct({
    discarded: Schema.Boolean.annotate({
      description: "False when no such sign-in was kept",
    }),
  }),
});

export const signOut = defineFunction({
  title: "Forget a website sign-in",
  callerBound: true,
  // Forgets the person's own session; the site is not told.
  calledBy:
    "Connect, once the person removed the account on its page; agents are denied it",
  onBehalf: "deletes_for_good",
  description:
    "Forgets an account's saved session. The site itself is not told.",
  error: Schema.Union([UnknownSite, SiteUnavailable, NotAllowed, CallFailed]),
  guard: { facts: ({ account }) => ({ account, effect: "write" }) },
  id: "web-sessions::accounts::forget",
  input: Schema.Struct({ account: AccountName, site: SiteId }),
  output: Schema.Struct({ forgotten: Schema.Boolean }),
});

export const changed = defineFunction({
  description:
    "Event: a web account turned connected or needs_person, its reason changed, its checks began or stopped being missed, the last look at one called signed out left it so, or a sign-in kept as not confirmed came, went, or began or ended being checked (the list says which). Only web-sessions calls it, and a call from any other worker is refused: observe its successful calls, from the worker web-sessions.",
  error: NotAllowed,
  id: "web-sessions::accounts::on-changed",
  input: Schema.Struct({ ...AccountState.fields, ...Misses, ...Looks }),
  output: Schema.Struct({}),
  private: true,
});

export const Seen = Schema.Struct({
  count: Schema.Int,
  method: Schema.String,
  origin: Schema.String,
  path: Schema.String.annotate({
    description:
      "The path with ids, numbers and tokens replaced by *, query left out",
  }),
  statuses: Schema.Array(Schema.Int),
});

export const discover = defineFunction({
  title: "Explore a website while signed in",
  callerBound: true,
  // Opens the person's own account for them and keeps which endpoints its pages call.
  onBehalf: "nobody_else",
  description:
    "Opens a site in a private tab in iii's Browser app, signed in as an account (or as a visitor), and records which JSON endpoints its own pages call while the person uses it; read the list with web-sessions::discoveries::get. For writing a site's description.",
  error: Schema.Union([
    UnknownSite,
    SiteUnavailable,
    RouteUnavailable,
    TooFast,
    NeedsPerson,
    NotAllowed,
    CallFailed,
  ]),
  guard: { facts: () => ({ effect: "read" }) },
  id: "web-sessions::discover",
  input: Schema.Struct({
    account: Schema.optionalKey(AccountName),
    guest: Schema.optionalKey(Guest),
    site: SiteId,
  }),
  output: Schema.Struct({ how: Schema.String, tab: Schema.String }),
});

export const discoveries = defineFunction({
  title: "Show what a website called",
  callerBound: true,
  description:
    "What the site's own pages called during the last web-sessions::discover for an account: method, host, path pattern, statuses. Never a body, a header or a query.",
  error: Schema.Union([UnknownSite, SiteUnavailable, NotAllowed, CallFailed]),
  guard: { facts: () => ({ effect: "read" }) },
  id: "web-sessions::discoveries::get",
  input: Schema.Struct({
    account: Schema.optionalKey(AccountName),
    guest: Schema.optionalKey(Guest),
    site: SiteId,
  }),
  output: Schema.Struct({
    at: Schema.optionalKey(Schema.String),
    dropped: Schema.Int,
    problems: Schema.Array(
      Schema.Literals([
        "accounts_unavailable",
        "account_required",
        "discovery_unreadable",
      ])
    ).annotate({
      description:
        "If the accounts could not be listed, there was no single account to choose, or the saved discovery could not be read, say so. Only say nothing was saved when `seen` and `problems` are empty and `at` is absent.",
    }),
    seen: Schema.Array(Seen),
  }),
  readOnly: true,
});
