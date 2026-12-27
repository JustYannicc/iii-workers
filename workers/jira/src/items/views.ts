// The person's saved filters, as views to pick. A filter is asked for by its number, so its own JQL is
// run by Jira and never becomes a part of ours.
import { Effect, Schema } from "effect";
import { invalid, keeping } from "item-pages";

import { service } from "../service.ts";
import { API } from "../site.ts";
import { at } from "./accounts.ts";
import type { Source } from "./accounts.ts";
import { asPage } from "./problems.ts";

const AGE = 300_000;
const WITHIN = 8000;

const Filters = Schema.Array(
  Schema.Struct({ id: Schema.String, name: Schema.String })
);
export interface View {
  readonly id: string;
  readonly name: string;
}
const filters = keeping<readonly View[]>();

const ID = /^(?<source>[0-9a-f]{16}):(?<filter>[1-9]\d{0,19})$/u;

/** The site and the number a view names: two sites can have a filter of the same number. */
export const viewIn = (view: string) => {
  const { filter, source } = ID.exec(view)?.groups ?? {};
  return filter === undefined || source === undefined
    ? invalid("There is no such view: jira::items::sources names them.")
    : { filter, source };
};

/** Those the person owns and those they starred. */
export const viewsOf = (who: Source) =>
  filters(
    who,
    "views",
    { age: AGE, isList: true },
    Effect.gen(function* listFilters() {
      const { send } = yield* at(who);
      const mine = yield* send({
        method: "GET",
        path: `${API}/filter/my`,
        query: { includeFavourites: true },
      }).pipe(service.as(Filters));
      return mine
        .map(({ id, name }) => ({ id: `${who.source}:${id}`, name }))
        .filter(({ id }) => ID.test(id));
    }).pipe(
      asPage(who, {
        what: `the saved filters of ${who.account}`,
        within: WITHIN,
      })
    )
  ).pipe(Effect.map(({ value }) => value));
