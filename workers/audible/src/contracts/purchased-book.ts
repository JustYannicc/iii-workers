/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// A book the person got on Audible, as `audible::on-purchase` hands it on, and the marketplaces.
// Nothing here runs or needs Node, so a worker whose console page imports its own contracts can
// build on these (`audible/purchased-book`); `audible/contracts` has them too.
import * as Schema from "effect/Schema";

/**
 * Audible's marketplaces. One Amazon sign-in reaches every one, each at its own API host; the list
 * is fixed, and a host is only ever taken from it, never built from a caller's words.
 */
export const MARKETPLACES = [
  "us",
  "uk",
  "de",
  "fr",
  "ca",
  "au",
  "in",
  "it",
  "es",
  "jp",
  "br",
] as const;

/** One of Audible's marketplaces, each its own store: us, uk, de, fr, ca, au, in, it, es, jp, br. */
export const Marketplace = Schema.Literals(MARKETPLACES).annotate({
  description:
    "An Audible marketplace: us, uk, de, fr, ca, au, in, it, es, jp or br.",
});
export type Marketplace = typeof Marketplace.Type;

export const Asin = Schema.String.check(
  Schema.isPattern(/^[A-Z0-9]{10}$/u)
).annotate({
  description: "A book's ASIN, Audible's ten-character id, such as B0EXAMPLE1.",
});

/** What every event about a book says of it. */
export const about = {
  account: Schema.String.annotate({
    description: "The account's name in connect.",
  }),
  asin: Asin,
  authors: Schema.Array(Schema.String),
  marketplace: Marketplace,
  title: Schema.String,
};

export const Purchase = Schema.Struct({
  ...about,
  kind: Schema.Literals(["owned", "plus", "free"]),
  purchased_at: Schema.optionalKey(Schema.String),
});
