// The Workspace's domains and domain aliases.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/domains and
// …/domainAliases
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import {
  account,
  act,
  all,
  ask,
  CUSTOMER,
  Done,
  Failure,
  reads,
  writes,
} from "./shared.ts";

const DomainName = Schema.String.check(
  Schema.isPattern(/^(?!\.+$)[A-Za-z0-9.-]+$/u)
).annotate({ description: "A domain name, such as example.com." });

export const DomainAlias = Schema.Struct({
  creationTime: Schema.optionalKey(
    Schema.String.annotate({ description: "Milliseconds since 1970, as text." })
  ),
  domainAliasName: Schema.String,
  parentDomainName: Schema.optionalKey(Schema.String),
  verified: Schema.optionalKey(Schema.Boolean),
});

export const Domain = Schema.Struct({
  creationTime: Schema.optionalKey(
    Schema.String.annotate({ description: "Milliseconds since 1970, as text." })
  ),
  domainAliases: Schema.optionalKey(Schema.Array(DomainAlias)),
  domainName: Schema.String,
  isPrimary: Schema.optionalKey(Schema.Boolean),
  verified: Schema.optionalKey(Schema.Boolean),
});

export const listDomains = defineFunction({
  ...reads,
  description: "Lists the Workspace's domains, primary and secondary.",
  error: Failure,
  id: "google-admin::domains::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ domains: Schema.Array(Domain) }),
});

export const getDomain = defineFunction({
  ...reads,
  description:
    "Reads one domain: verified or not, primary or not, its aliases.",
  error: Failure,
  id: "google-admin::domains::get",
  input: Schema.Struct({ account, domain: DomainName }),
  output: Domain,
});

export const createDomain = defineFunction({
  ...writes,
  description:
    "Adds a secondary domain to the Workspace; it works once its owner verifies it.",
  error: Failure,
  id: "google-admin::domains::create",
  input: Schema.Struct({ account, domain: DomainName }),
  output: Domain,
});

export const deleteDomain = defineFunction({
  ...writes,
  description: "Removes a secondary domain from the Workspace.",
  error: Failure,
  id: "google-admin::domains::delete",
  input: Schema.Struct({ account, domain: DomainName }),
  output: Done,
});

export const listDomainAliases = defineFunction({
  ...reads,
  description: "Lists the Workspace's domain aliases, or one domain's.",
  error: Failure,
  id: "google-admin::domain-aliases::list",
  input: Schema.Struct({ account, parent: Schema.optionalKey(DomainName) }),
  output: Schema.Struct({ domain_aliases: Schema.Array(DomainAlias) }),
});

export const getDomainAlias = defineFunction({
  ...reads,
  description: "Reads one domain alias.",
  error: Failure,
  id: "google-admin::domain-aliases::get",
  input: Schema.Struct({ account, alias: DomainName }),
  output: DomainAlias,
});

export const createDomainAlias = defineFunction({
  ...writes,
  description:
    "Adds a domain alias: another domain whose addresses deliver to the parent domain's users.",
  error: Failure,
  id: "google-admin::domain-aliases::create",
  input: Schema.Struct({ account, alias: DomainName, parent: DomainName }),
  output: DomainAlias,
});

export const deleteDomainAlias = defineFunction({
  ...writes,
  description: "Removes a domain alias.",
  error: Failure,
  id: "google-admin::domain-aliases::delete",
  input: Schema.Struct({ account, alias: DomainName }),
  output: Done,
});

const DOMAINS = `${CUSTOMER}/domains`;
const ALIASES = `${CUSTOMER}/domainaliases`;

export const domains = serve(
  implement(listDomains, (input) =>
    ask(
      { account: input.account, path: DOMAINS },
      Schema.Struct({ domains: Schema.optionalKey(Schema.Array(Domain)) })
    ).pipe(Effect.flatMap((answer) => all("domains", answer.domains)))
  ),
  implement(getDomain, (input) =>
    ask(
      {
        account: input.account,
        params: { domain: input.domain },
        path: `${DOMAINS}/{domain}`,
      },
      Domain
    )
  ),
  implement(createDomain, (input) =>
    ask(
      {
        account: input.account,
        body: { domainName: input.domain },
        method: "POST",
        path: DOMAINS,
      },
      Domain
    )
  ),
  implement(deleteDomain, (input) =>
    act({
      account: input.account,
      method: "DELETE",
      params: { domain: input.domain },
      path: `${DOMAINS}/{domain}`,
    })
  ),
  implement(listDomainAliases, (input) =>
    ask(
      {
        account: input.account,
        path: ALIASES,
        query: { parentDomainName: input.parent },
      },
      Schema.Struct({
        domainAliases: Schema.optionalKey(Schema.Array(DomainAlias)),
      })
    ).pipe(
      Effect.flatMap((answer) => all("domain_aliases", answer.domainAliases))
    )
  ),
  implement(getDomainAlias, (input) =>
    ask(
      {
        account: input.account,
        params: { alias: input.alias },
        path: `${ALIASES}/{alias}`,
      },
      DomainAlias
    )
  ),
  implement(createDomainAlias, (input) =>
    ask(
      {
        account: input.account,
        body: { domainAliasName: input.alias, parentDomainName: input.parent },
        method: "POST",
        path: ALIASES,
      },
      DomainAlias
    )
  ),
  implement(deleteDomainAlias, (input) =>
    act({
      account: input.account,
      method: "DELETE",
      params: { alias: input.alias },
      path: `${ALIASES}/{alias}`,
    })
  )
);
