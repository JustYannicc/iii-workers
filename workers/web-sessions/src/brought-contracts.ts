/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Taking over the sign-in a person already has in a browser of their own, for a site that refuses a
// new one in iii's browser. One call brings its cookies and asks the site once; the person's yes or
// no to whose account it is comes in another. Nothing of the account changes before the yes.
import { Schema } from "effect";
import { CallFailed, defineFunction } from "iii-effect/contract";

import { CallOrigin } from "./account-contracts.ts";
import {
  NotAllowed,
  RouteUnavailable,
  SiteUnavailable,
  UnknownSite,
  Why,
} from "./failures.ts";
import { AccountName } from "./fields.ts";
import { SiteId } from "./site-shape.ts";

/** More than any site sets, and a bound on what one call can make this worker hold. */
const MOST_COOKIES = 400;

export const BroughtCookie = Schema.Struct({
  domain: Schema.NonEmptyString,
  expires: Schema.optionalKey(
    Schema.Finite.annotate({
      description: "Seconds since 1970; left out for a session cookie",
    })
  ),
  host_only: Schema.Boolean.annotate({
    description: "Whether domain alone gets it (true), or its subdomains too",
  }),
  http_only: Schema.optionalKey(Schema.Boolean),
  name: Schema.NonEmptyString,
  path: Schema.optionalKey(Schema.String),
  same_site: Schema.optionalKey(Schema.String),
  secure: Schema.optionalKey(Schema.Boolean),
  value: Schema.String,
});
export type BroughtCookie = typeof BroughtCookie.Type;

export const bringSignIn = defineFunction({
  callerBound: true,
  description:
    "Takes over a sign-in the person already has in a browser of their own: its cookies are tried once, in a private tab, against the site's own check. Nothing is saved yet. A yes waits, in memory alone, for accounts::confirm-brought; the account, its session and a sign-in it has open in a tab stay as they are until then. For an account manager's page only.",
  error: Schema.Union([
    UnknownSite,
    SiteUnavailable,
    RouteUnavailable,
    NotAllowed,
    CallFailed,
  ]),
  guard: { facts: ({ account }) => ({ account, effect: "write" }) },
  id: "web-sessions::accounts::bring-sign-in",
  input: Schema.Struct({
    account: AccountName,
    // iii's SDK blanks a field with `secret` in its name wherever it does record inputs.
    secret_cookies: Schema.Array(BroughtCookie)
      .check(Schema.isMaxLength(MOST_COOKIES))
      .annotate({
        description:
          "The site's cookies. One for a host the site's description does not name is left out, whoever sends it",
      }),
    origin: Schema.optionalKey(CallOrigin),
    site: SiteId,
  }),
  internal: true,
  // A cookie works as a sign-in for as long as it lives.
  observable: false,
  // The person's own sign-in, into their own account here; it reaches nobody else.
  onBehalf: "nobody_else",
  output: Schema.Union([
    Schema.Struct({
      before: Schema.Literals(["new", "same", "other", "unknown"]).annotate({
        description:
          "Whose the account was until now: new, it was never signed in; same or other, by the name the site gave then and now; unknown, one of the two names is missing",
      }),
      expires_at: Schema.String.annotate({
        description: "When it is forgotten without a yes (ISO 8601)",
      }),
      ignored: Schema.Int,
      name: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "Whose account it is, as the site itself says; left out where the site's description does not say where that stands",
        })
      ),
      outcome: Schema.Literal("ask"),
      sign_in_id: Schema.String,
    }),
    Schema.Struct({
      ignored: Schema.Int,
      outcome: Schema.Literal("refused"),
      why: Schema.Literals(["no_cookies", ...Why.literals]).annotate({
        description:
          "no_cookies: none of them is this site's; otherwise what the site's check said, as for any sign-in. The account is as it was",
      }),
    }),
  ]),
});

const Held = {
  account: AccountName,
  sign_in: Schema.NonEmptyString.annotate({
    description: "The sign_in_id accounts::bring-sign-in answered",
  }),
  site: SiteId,
};

export const confirmBrought = defineFunction({
  callerBound: true,
  description:
    "The person's yes to whose account a brought sign-in is: the account is connected with it, and a sign-in it has open in a tab ends. For an account manager's page only.",
  error: Schema.Union([UnknownSite, SiteUnavailable, NotAllowed, CallFailed]),
  guard: { facts: ({ account }) => ({ account, effect: "write" }) },
  id: "web-sessions::accounts::confirm-brought",
  input: Schema.Struct({
    ...Held,
    opening_id: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Connect's own reference for a first sign-in. Other callers omit it.",
      })
    ),
  }),
  internal: true,
  // The person's own sign-in, into their own account here; it reaches nobody else.
  onBehalf: "nobody_else",
  output: Schema.Struct({
    connected: Schema.Boolean.annotate({
      description:
        "False when that sign-in no longer waits: it was dropped, replaced by a newer one, forgotten after its time, or lost with a restart, or the account was signed in or removed since the person was asked",
    }),
  }),
});

export const dropBrought = defineFunction({
  callerBound: true,
  description:
    "The person's no to whose account a brought sign-in is, or nobody waits for it any more: it is forgotten at once. For an account manager's page only.",
  error: Schema.Union([UnknownSite, SiteUnavailable, NotAllowed, CallFailed]),
  guard: { facts: ({ account }) => ({ account, effect: "write" }) },
  id: "web-sessions::accounts::drop-brought",
  input: Schema.Struct(Held),
  internal: true,
  keeps:
    "Only this worker's copy goes, which was never saved: the person's own browser stays signed in, and they can hand it over again.",
  onBehalf: "nobody_else",
  output: Schema.Struct({
    dropped: Schema.Boolean.annotate({
      description: "False when it no longer waited",
    }),
  }),
});
