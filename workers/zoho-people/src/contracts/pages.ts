/* oxlint-disable max-classes-per-file, no-redeclare -- the two failures are one-line tagged classes callers import from one place; a schema and its type share a name. */
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Failure, account, reads } from "../shapes.ts";

/** The browser worker is not running, or could not open the page. */
export class BrowserUnavailable extends Schema.TaggedError<BrowserUnavailable>()(
  "BrowserUnavailable",
  { reason: Schema.String }
) {
  override get message() {
    return `iii's browser worker could not open Zoho People: ${this.reason}`;
  }
}

/** The linked website sign-in is missing or no longer works. */
export class WebSignInRequired extends Schema.TaggedError<WebSignInRequired>()(
  "WebSignInRequired",
  { reason: Schema.String }
) {
  override get message() {
    return `${this.reason} On Connections, open Zoho People and choose the website for this account at its data centre. Finish signing in in iii's Browser app.`;
  }
}

export const WebFailure = Schema.Union([
  Failure,
  BrowserUnavailable,
  WebSignInRequired,
]);

export const Page = Schema.Struct({
  text: Schema.String.annotate({
    description: "Text of the page's main view.",
  }),
  title: Schema.String,
});
export type Page = typeof Page.Type;

export const readPage = defineFunction({
  ...reads,
  description:
    "Reads the title and main text of a Zoho People website view. The url field has been removed because the address contains the organisation.",
  error: WebFailure,
  id: "zoho-people::pages::read",
  input: Schema.Struct({
    account,
    page: Schema.String.annotate({
      description:
        "Choose home/dashboard, attendance/entry/summary-mode:list or leavetracker/holiday/list.",
    }),
  }),
  output: Page,
});
