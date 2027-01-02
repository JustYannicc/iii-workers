// The Workspace's domains and domain aliases.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/domains and
// …/domainAliases
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { refusing } from "person-approval";
import { describeContract } from "person-approval/contract";

import { administers, never } from "./asks.ts";
import { refusedLine } from "./lines/said.ts";
import { account, all, ask, CUSTOMER, Done, Failure, reads } from "./shared.ts";
import { describing } from "./takes.ts";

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
  title: "List domains",
  ...reads,
  description: "Lists the Workspace's domains, primary and secondary.",
  error: Failure,
  id: "google-admin::domains::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ domains: Schema.Array(Domain) }),
});

export const getDomain = defineFunction({
  title: "Show a domain",
  ...reads,
  description:
    "Reads one domain: verified or not, primary or not, its aliases.",
  error: Failure,
  id: "google-admin::domains::get",
  input: Schema.Struct({ account, domain: DomainName }),
  output: Domain,
});

export const createDomain = defineFunction({
  title: "Add a domain",
  ...administers("google-admin::domains::create", {
    capability: "another domain of the Workspace",
    does: "Adds a secondary domain to the Workspace.",
    instead: "Account > Domains > Manage domains",
  }),
  input: Schema.Struct({ account, domain: DomainName }),
  output: Domain,
});
export const describeCreateDomain = describeContract(createDomain);

export const deleteDomain = defineFunction({
  title: "Remove a domain",
  ...administers("google-admin::domains::delete", {
    capability: "removing a domain, with every address and site in it",
    does: "Removes a secondary domain from the Workspace.",
    instead: "Account > Domains > Manage domains",
  }),
  input: Schema.Struct({ account, domain: DomainName }),
  output: Done,
});
export const describeDeleteDomain = describeContract(deleteDomain);

export const listDomainAliases = defineFunction({
  title: "List domain aliases",
  ...reads,
  description: "Lists the Workspace's domain aliases, or one domain's.",
  error: Failure,
  id: "google-admin::domain-aliases::list",
  input: Schema.Struct({ account, parent: Schema.optionalKey(DomainName) }),
  output: Schema.Struct({ domain_aliases: Schema.Array(DomainAlias) }),
});

export const getDomainAlias = defineFunction({
  title: "Show a domain alias",
  ...reads,
  description: "Reads one domain alias.",
  error: Failure,
  id: "google-admin::domain-aliases::get",
  input: Schema.Struct({ account, alias: DomainName }),
  output: DomainAlias,
});

export const createDomainAlias = defineFunction({
  title: "Add a domain alias",
  ...administers("google-admin::domain-aliases::create", {
    capability: "another address for everybody in a domain",
    does: "Adds a domain alias: another domain whose addresses deliver to the parent domain's users.",
    instead: "Account > Domains > Manage domains",
  }),
  input: Schema.Struct({ account, alias: DomainName, parent: DomainName }),
  output: DomainAlias,
});
export const describeCreateDomainAlias = describeContract(createDomainAlias);

export const deleteDomainAlias = defineFunction({
  title: "Remove a domain alias",
  ...administers("google-admin::domain-aliases::delete", {
    capability: "taking an address from everybody in a domain",
    does: "Removes a domain alias.",
    instead: "Account > Domains > Manage domains",
  }),
  input: Schema.Struct({ account, alias: DomainName }),
  output: Done,
});
export const describeDeleteDomainAlias = describeContract(deleteDomainAlias);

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
  implement(
    createDomain,
    refusing(createDomain, () => never(createDomain))
  ),
  implement(
    deleteDomain,
    refusing(deleteDomain, () => never(deleteDomain))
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
  implement(
    createDomainAlias,
    refusing(createDomainAlias, () => never(createDomainAlias))
  ),
  implement(
    deleteDomainAlias,
    refusing(deleteDomainAlias, () => never(deleteDomainAlias))
  ),
  describing(
    describeCreateDomain,
    refusedLine("Add a domain to the Workspace")
  ),
  describing(
    describeDeleteDomain,
    refusedLine("Remove a domain from the Workspace")
  ),
  describing(
    describeCreateDomainAlias,
    refusedLine("Give everybody in the Workspace another address")
  ),
  describing(
    describeDeleteDomainAlias,
    refusedLine("Take an address from everybody in the Workspace")
  )
);
