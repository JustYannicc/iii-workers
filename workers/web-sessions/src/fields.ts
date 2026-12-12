// Input fields more than one contract takes.
import { Schema } from "effect";

export const AccountName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/u)
).annotate({
  description:
    "The account's name, such as personal or work, as Connect names it: lowercase letters, digits and dashes. Left out: the site's only account.",
});

/** Signed out: the site as a visitor sees it, with a visitor's session of its own. */
export const Guest = Schema.Boolean.annotate({
  description:
    "Run signed out, as a visitor: no account; the visitor's own cookies are kept between calls. Leave out account",
});

/** Headers nobody but web-sessions sets: credentials, and method overrides that turn a GET into a write. */
export const RESERVED_HEADERS = new Set([
  "authorization",
  "cookie",
  "x-http-method",
  "x-http-method-override",
  "x-method-override",
  "x-original-method",
]);

/** A plain header name a description may let a caller set, or fix: lower case, never reserved. */
export const RequestHeader = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,63}$/u),
  Schema.makeFilter((name: string) =>
    RESERVED_HEADERS.has(name) ? "a reserved header" : undefined
  )
).annotate({
  description:
    "A header name in lower case; never cookie, authorization or a method override",
});
