import type { ServiceCall } from "connect/service";
// The two kinds of read every handler makes: one thing, or one page of a list. Each answer's schema
// is built once, when the worker loads, and each call puts where it looked on its wide event.
import { Effect } from "effect";
import type { Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import type { At } from "./paths.ts";
import { listOf } from "./schemas.ts";
import { planetscale } from "./service.ts";

type Query = NonNullable<ServiceCall["query"]>;

/** Where a call looks, as its wide event records it. */
export interface Where {
  readonly organization?: string;
  readonly database?: string;
  readonly branch?: string;
}

/** What one GET needs: the account, where it looks, the path and its values, and the query. */
export interface Get {
  readonly account: string | undefined;
  readonly where: Where;
  readonly at: At;
  readonly query?: Query;
}

/** Put fields on the invocation's wide event, under `planetscale`. */
export const note = (fields: object) =>
  Effect.gen(function* noteFields() {
    const log = yield* EvlogLogger;
    log.set({ planetscale: fields });
  });

const get = ({ account, at, query, where }: Get) =>
  note(where).pipe(
    Effect.andThen(
      planetscale.send({
        account,
        method: "GET",
        ...at,
        ...(query === undefined ? {} : { query }),
      })
    )
  );

/** A GET of one thing, decoded with `item`. */
export const reader =
  <A>(item: Schema.Codec<A, unknown>) =>
  (request: Get) =>
    get(request).pipe(planetscale.as(item));

/** A GET of one page of a list of `item`: its items and the next page, null on the last. */
export const lister = <A>(item: Schema.Codec<A, unknown>) => {
  const page = listOf(item);
  return (request: Get) =>
    get(request).pipe(
      planetscale.as(page),
      Effect.tap(({ data }) => note({ found: data.length })),
      Effect.map(({ data, next_page }) => ({
        items: data,
        next_page: next_page ?? null,
      }))
    );
};
