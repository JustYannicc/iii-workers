// Every operation of Atlassian's three Service Management documents as a function, generated
// from Atlassian's own OpenAPI documents (packages/atlassian): the REST API
// (`jira-service-management::api::<operation>`), Assets (`::assets::`, under the site's
// /jsm/assets/workspace/{workspaceId}/v1) and the Operations API (`::ops::`, on-call, alerts and
// incidents under api.atlassian.com/jsm/ops/api/<cloud id>/v1, the cloud id the chosen site's).
// Each sends as the account the site was chosen for; a file answer is downloaded.
import { apiFunctions } from "atlassian";
import { Schema } from "effect";

import { Failure, NotOffered } from "./contracts/shared.ts";
import { service, TABLES } from "./service.ts";
import { siteOf } from "./site.ts";

const scopes =
  service.service.auth.type === "oauth2" ? service.service.auth.scopes : [];

const SECRET_STORE =
  "connect keeping a credential an answer hands out in iii's secret store and answering its secret:// reference.";

/**
 * Operations whose answer is a credential, by `<segment>::<operation>`. Creating a JEC channel
 * answers the channel's apiKey, which connect withholds from every answer (src/service.ts), so a
 * channel made here would have a key nobody can read; an Assets import source's bearer token
 * would reach the function and the agent whole. Refused, unsent, until connect can keep such a
 * credential in the secret store and answer its reference.
 */
export const KEEPS_A_CREDENTIAL = {
  "assets::generate-bearer-token": {
    reason:
      "It answers a bearer token for an Assets import source, a credential that would reach the function and the agent.",
    route: SECRET_STORE,
  },
  "ops::create-jec-channel": {
    reason:
      "Creating a JEC channel answers its apiKey, a credential. connect withholds it from every answer, so the new channel's key would be lost.",
    route: SECRET_STORE,
  },
} as const;

/** The generated functions: their contracts (`.spec`) and handlers, one per operation. */
// An operation whose scopes the service does not ask for, or that a sign-in cannot call at all,
// fails with NotOffered, unsent: Atlassian would answer 401, and two of those make connect mark
// the sign-in broken.
export const api = TABLES.flatMap((table) =>
  apiFunctions({
    at: siteOf,
    failure: Schema.Union([Failure, NotOffered]),
    refuse: (operation, { reason, route }) =>
      new NotOffered({ capability: operation.operationId, reason, route }),
    refused: KEEPS_A_CREDENTIAL,
    scopes,
    table,
    withhold: service.service.api.withhold ?? [],
  })
);

/** One generated function's contract, by its segment and operation (`api`, `get-queues`). */
export const operation = (segment: string, name: string) => {
  const found = api.find(
    (each) => each.spec.id === `jira-service-management::${segment}::${name}`
  );
  if (found === undefined) {
    throw new Error(
      `No generated operation ${segment}::${name}; run pnpm --filter jira-service-management generate`
    );
  }
  return found.spec;
};
