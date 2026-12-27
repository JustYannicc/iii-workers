// What of a question a site does not know. Jira refuses all of a JQL query for one project or issue it
// does not show this account, and says so with a bare 400. Its parser says it of each by itself, of all
// in one request. https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-jql/
import { ServiceRefused } from "connect/service";
import { Effect, Schema } from "effect";

import { service } from "../service.ts";
import { API } from "../site.ts";
import { at } from "./accounts.ts";
import type { Source } from "./accounts.ts";

const NOT_VALID = 400;
/** Whether Jira called the question itself wrong, rather than being unable to answer. */
export const isNotValid = (failure: Error) =>
  failure instanceof ServiceRefused && failure.status === NOT_VALID;

const Parsed = Schema.Struct({
  queries: Schema.Array(
    Schema.Struct({
      errors: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Json))),
    })
  ),
});

/** Those of these clauses the site finds nothing wrong with, by their places in the list. */
export const validOf = (who: Source, clauses: readonly string[]) =>
  Effect.gen(function* askParser() {
    if (clauses.length === 0) {
      return [];
    }
    const { send } = yield* at(who);
    const { queries } = yield* send({
      body: { queries: clauses },
      method: "POST",
      path: `${API}/jql/parse`,
      query: { validation: "strict" },
      reads: true,
    }).pipe(service.as(Parsed));
    return clauses.map(
      (_, index) => (queries[index]?.errors ?? []).length === 0
    );
  });
