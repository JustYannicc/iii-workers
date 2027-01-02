/* oxlint-disable max-classes-per-file, no-redeclare -- the two failures are one-line tagged classes callers import from one place; a schema and its type share a name. */
// Zoho People's own pages, for what its API does not show: the route is iii's browser worker on
// the web app, signed in once by the person in the browser worker's profile.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Failure, account, optional, reads } from "../shapes.ts";
import { closed } from "./asking.ts";

/** The browser worker is not running, or could not open the page. */
export class BrowserUnavailable extends Schema.TaggedError<BrowserUnavailable>()(
  "BrowserUnavailable",
  { reason: Schema.String }
) {
  override get message() {
    return `iii's browser worker could not open Zoho People: ${this.reason}`;
  }
}

/** The browser worker's profile is not signed in to Zoho. Only the person can sign in. */
export class WebSignInRequired extends Schema.TaggedError<WebSignInRequired>()(
  "WebSignInRequired",
  { reason: Schema.String }
) {
  override get message() {
    return `${this.reason} A person signs in once with zoho-people::pages::sign-in, in the browser tab it opens.`;
  }
}

export const WebFailure = Schema.Union([
  Failure,
  BrowserUnavailable,
  WebSignInRequired,
]);

export const Page = Schema.Struct({
  text: Schema.String.annotate({ description: "The page's visible text." }),
  title: Schema.String,
  url: Schema.String,
});
export type Page = typeof Page.Type;

export const readPage = defineFunction({
  title: "Read a page of Zoho People",
  ...reads,
  description:
    "Reads a page of Zoho People's web app as the person sees it, for what the API does not give: audit history, reports, team views, the approvals inbox, settings pages. The page is named by its address after zp#, such as attendance/entry/summary-mode:list or home/dashboard.",
  error: WebFailure,
  id: "zoho-people::pages::read",
  input: Schema.Struct({
    account,
    page: Schema.String.check(
      Schema.isPattern(/^[A-Za-z][\w/:=&.-]{0,200}$/u)
    ).annotate({
      description:
        "The page's address after zp#, such as leavetracker/holiday/list.",
    }),
  }),
  output: Page,
});

export const signIn = defineFunction({
  title: "Sign in to the Zoho People website",
  description:
    "Opens Zoho People in iii's browser worker and waits for the person to sign in there, once: the browser keeps the sign-in for zoho-people::pages::read and for what the API refuses. It never sees or types a password; the person does, in the browser tab the console shows.",
  error: WebFailure,
  id: "zoho-people::pages::sign-in",
  input: closed(
    Schema.Struct({
      account,
      minutes: optional(
        Schema.Int.check(Schema.isBetween({ maximum: 60, minimum: 1 })),
        "How long to wait for the person; the sign_in_minutes setting unless given."
      ),
    })
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    signed_in: Schema.Boolean,
    url: Schema.String.annotate({
      description: "Where the tab was when the wait ended.",
    }),
  }),
});
