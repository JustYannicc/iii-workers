// Every operation of Atlassian's three Service Management documents as a function, generated
// from Atlassian's own OpenAPI documents (packages/atlassian): the REST API
// (`jira-service-management::api::<operation>`), Assets (`::assets::`, under the site's
// /jsm/assets/workspace/{workspaceId}/v1) and the Operations API (`::ops::`, on-call, alerts and
// incidents under api.atlassian.com/jsm/ops/api/<cloud id>/v1, the cloud id the chosen site's).
// A read takes the operation's documented parameters plus account and site; a write takes the
// fields its entry in marks.ts lists, and runs, asks the person or refuses as that entry says.
// Each sends as the account the site was chosen for; a file answer is downloaded.
//
// An operation a sign-in cannot call at all fails with NotOffered, and one whose account was not
// granted what it needs with SignInRequired, both unsent: Atlassian would answer 401, and two of
// those make connect mark the sign-in broken.
import { grantedLater, markedFunctions } from "atlassian";
import type { Operation, Refusal } from "atlassian";
import { Schema } from "effect";

import { Failure, NotOffered } from "./contracts/shared.ts";
import { marks } from "./marks.ts";
import { MORE_SCOPES, service, TABLES } from "./service.ts";
import { siteOf } from "./site.ts";

const scopes =
  service.service.auth.type === "oauth2" ? service.service.auth.scopes : [];

const refuse = (operation: Operation, { reason, route }: Refusal) =>
  new NotOffered({ capability: operation.operationId, reason, route });

/** The reads whose answer is a credential; connect withholds it, and no agent calls them. */
export const CREDENTIALS = {
  "ops::get-jec-channel":
    "The key a program on the site's own server signs in with: for whoever sets that server up, never for an agent, which could then act as the server.",
};

export const functions = markedFunctions({
  at: siteOf,
  credentials: CREDENTIALS,
  failure: Schema.Union([Failure, NotOffered]),
  later: { granted: grantedLater(service), scopes: MORE_SCOPES },
  marks,
  refuse,
  scopes,
  tables: TABLES,
  withhold: service.service.api.withhold ?? [],
});
export const { act, refusalOf } = functions;

const byId = new Map(
  functions.contracts.map((contract) => [contract.id, contract])
);
const lines = new Map(functions.lines.map((line) => [line.id, line]));

/** The contract of the generated function `id`; src/contracts/generated.ts exports each by name. */
export const contractOf = (id: string) => {
  const contract = byId.get(id);
  if (contract === undefined) {
    throw new Error(
      `${id} is not a generated function; run pnpm --filter jira-service-management generate`
    );
  }
  return contract;
};

/** The contract of the function that says what a call of a generated one would do. */
export const lineOf = (id: string) => {
  const line = lines.get(id);
  if (line === undefined) {
    throw new Error(
      `${id} describes no function that asks; run pnpm --filter jira-service-management generate`
    );
  }
  return line;
};
