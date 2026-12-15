/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The shapes every Audible function shares: a book as the catalogue and the library describe it,
// its price, and the failures. Fields are the ones this worker stands behind; Audible's answers
// carry many more, which are dropped.
import { Schema } from "effect";

import { MARKETPLACES, service } from "../service.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";

/** What any Audible function can fail with. The first two say what a person has to do. */
export const { Failure, account } = service;

export const Asin = Schema.String.check(
  Schema.isPattern(/^[A-Z0-9]{10}$/u)
).annotate({
  description: "A book's ASIN, Audible's ten-character id, such as B0EXAMPLE1.",
});

export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

/** One of Audible's marketplaces, each its own store: us, uk, de, fr, ca, au, in, it, es, jp, br. */
export const Marketplace = Schema.Literals(MARKETPLACES).annotate({
  description:
    "An Audible marketplace: us, uk, de, fr, ca, au, in, it, es, jp or br.",
});

/** The marketplace a call for one title or list asks: the title's own, us unless given. */
export const marketplace = optional(
  Marketplace,
  "The marketplace to ask, us unless given. A title's own is on every library item, product and order: pass it on."
);

const Positive = Schema.Int.check(
  Schema.isBetween({ maximum: 50, minimum: 1 })
);
export const paging = {
  limit: optional(
    Positive,
    "Most items to return, 20 unless given; at most 50."
  ),
  page: optional(
    Schema.Int.check(Schema.isBetween({ maximum: 1000, minimum: 1 })),
    "Which page, from 1."
  ),
};

export const Money = Schema.Struct({
  amount: Schema.Finite,
  currency: Schema.String.annotate({
    description: "ISO 4217, such as USD or EUR.",
  }),
});
export type Money = typeof Money.Type;

export const Price = Schema.Struct({
  credits: Schema.NullOr(Schema.Finite).annotate({
    description:
      "What it costs in credits, usually 1; null when a credit cannot buy it.",
  }),
  list: Schema.NullOr(Money).annotate({ description: "The list price." }),
  lowest: Schema.NullOr(Money).annotate({
    description:
      "The lowest price open to this account now: a sale or a member price.",
  }),
  on_sale: Schema.Boolean.annotate({
    description: "Whether the lowest price is below the list price.",
  }),
});
export type Price = typeof Price.Type;

export const Series = Schema.Struct({
  asin: Schema.optionalKey(Schema.String),
  position: Schema.optionalKey(
    Schema.String.annotate({
      description: "Its place in the series, such as 3 or 2.5.",
    })
  ),
  title: Schema.String,
});

export const Book = Schema.Struct({
  asin: Asin,
  authors: Schema.Array(Schema.String),
  cover_url: Schema.optionalKey(Schema.String),
  language: Schema.optionalKey(Schema.String),
  narrators: Schema.Array(Schema.String),
  publisher: Schema.optionalKey(Schema.String),
  rating: Schema.optionalKey(
    Schema.Struct({ average: Schema.Finite, count: Schema.Int }).annotate({
      description: "Listeners' overall rating out of 5.",
    })
  ),
  release_date: Schema.optionalKey(
    Schema.String.annotate({ description: "YYYY-MM-DD." })
  ),
  runtime_minutes: Schema.optionalKey(Schema.Int),
  series: Schema.Array(Series),
  subtitle: Schema.optionalKey(Schema.String),
  summary: Schema.optionalKey(
    Schema.String.annotate({
      description: "Plain text, without Audible's HTML.",
    })
  ),
  title: Schema.String,
});
export type Book = typeof Book.Type;

/** Something a person can do in Audible that this function cannot do yet, and the route planned. */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  reason: Schema.String,
  route: Schema.String,
}) {
  override get message() {
    return `${this.capability} is not possible yet: ${this.reason} Planned route: ${this.route}`;
  }
}

/** Why a capability waits, and the route that will serve it. */
export interface Plan {
  readonly capability: string;
  readonly reason: string;
  readonly route: string;
}

export const Refusal = Schema.Union([Failure, NotOffered]);
