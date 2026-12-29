/* oxlint-disable max-classes-per-file, no-redeclare -- two small services the site lookup needs; a schema and its type share a name. */
import type { Account } from "connect/contracts";
import { ServiceUnavailable } from "connect/contracts";
import type { defineService } from "connect/service";
// Which Atlassian site a call goes to. A signed-in account asks Atlassian which sites it reaches;
// an account that is an API token has the one site its person gave with it, whose cloud id is read
// from the site's public tenant_info. Either way a call names a site by name, address or cloud id,
// or leaves it out when there is only one.
import { Cache, Context, Effect, Exit, Layer, Option, Schema } from "effect";

import { everyAccount, findAccount, isTokenAccount } from "./accounts.ts";
import { SUITE_SCOPES } from "./suite.ts";
import type { Product } from "./suite.ts";
import { siteAddress } from "./token.ts";

/** One site an account reaches. */
export const Site = Schema.Struct({
  id: Schema.String.annotate({
    description:
      "The site's cloud id, as Atlassian names it in every API address.",
  }),
  name: Schema.String.annotate({
    description: "The site's name, the first part of its address.",
  }),
  url: Schema.String.annotate({
    // check-public: allow-next-line a made-up site on Atlassian's public domain
    description: "The site's address, such as https://example.atlassian.net.",
  }),
});
export type Site = typeof Site.Type;

/** The `site` input every product function takes. */
export const siteField = Schema.optionalKey(
  Schema.String.check(Schema.isPattern(/^[A-Za-z0-9.:/-]{1,200}$/u)).annotate({
    description:
      "Which site to use: its name (example), its address (example.atlassian.net) or its cloud id. Leave out when the account reaches one site.",
  })
);

/** No site the account reaches matches, or several do and the call named none. */
export class SiteNotFound extends Schema.TaggedError<SiteNotFound>()(
  "SiteNotFound",
  {
    available: Schema.Array(Schema.String),
    product: Schema.String,
    reason: Schema.optionalKey(Schema.String),
    site: Schema.optionalKey(Schema.String),
  }
) {
  override get message() {
    if (this.reason !== undefined) {
      return this.reason;
    }
    const have = this.available.join(", ");
    if (this.site !== undefined) {
      return `This account reaches no ${this.product} site called ${this.site}.${have === "" ? "" : ` It reaches: ${have}.`}`;
    }
    return have === ""
      ? `This account reaches no ${this.product} site: the person who signed in has no access to one, or did not grant it.`
      : `This account reaches several ${this.product} sites, so name one as site: ${have}.`;
  }
}

// One entry of accessible-resources: one per site and product, so a site may come twice.
const Resource = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  scopes: Schema.optionalKey(Schema.Array(Schema.String)),
  url: Schema.String,
});

type Kit = ReturnType<typeof defineService>;

// How long an answer is kept: sites change rarely, and a stale one costs one refused call. A
// failure is never kept, so the next call asks again.
const KEEP = "1 minute";
const keepAnswers = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(exit) ? KEEP : 0;
// The most answers kept per cache; callers name sites, so the key space is theirs.
const CAPACITY = 256;

/**
 * A site's cloud id from its public address, `https://<name>.atlassian.net/_edge/tenant_info`: what
 * an API token account needs, since a token cannot list its sites. No credential goes there.
 */
export class TenantLookup extends Context.Service<
  TenantLookup,
  {
    /**
     * The cloud id at `host`; none when no site answers there (404, or an answer that is not
     * tenant_info). Atlassian not answering is `ServiceUnavailable`, never kept.
     */
    readonly cloudId: (
      host: string
    ) => Effect.Effect<Option.Option<string>, ServiceUnavailable>;
  }
>()("atlassian/TenantLookup") {}

const TenantInfo = Schema.Struct({ cloudId: Schema.String });

const unavailable = (reason: string) =>
  new ServiceUnavailable({ reason, service: "Atlassian" });

const tenantLookupLive = Layer.succeed(TenantLookup, {
  cloudId: (host) =>
    Effect.tryPromise({
      catch: (error) =>
        unavailable(`tenant_info at ${host} did not answer: ${String(error)}`),
      try: async () => {
        const [name = ""] = host.split(".");
        const response = await fetch(`${siteAddress(name)}/_edge/tenant_info`, {
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
        });
        if (response.status >= 500) {
          throw new Error(`HTTP ${response.status}`);
        }
        return response.ok ? await response.json() : undefined;
      },
    }).pipe(
      Effect.map((body) =>
        Option.map(
          Schema.decodeUnknownOption(TenantInfo)(body),
          (info) => info.cloudId
        )
      )
    ),
});

const hostOf = (url: string) => {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return url.toLowerCase();
  }
};

/** Whether `wanted` names `site`, by cloud id, name, host or address. */
const names = (site: Site, wanted: string) => {
  const given = wanted.toLowerCase().replace(/\/+$/u, "");
  return (
    given === site.id.toLowerCase() ||
    given === site.name.toLowerCase() ||
    given === hostOf(site.url) ||
    given === site.url.toLowerCase().replace(/\/+$/u, "")
  );
};

/** A site's host from its name, host or address; undefined for anything else, a cloud id too. */
const siteHost = (wanted: string): string | undefined => {
  const host = wanted
    .toLowerCase()
    .replace(/^https:\/\//u, "")
    .replace(/\/+$/u, "");
  const full = host.includes(".") ? host : `${host}.atlassian.net`;
  return /^[a-z0-9][a-z0-9-]{0,62}\.atlassian\.net$/u.test(full)
    ? full
    : undefined;
};

/** What a call came to: `token` when the account is an API token, for `sendingAs`. */
interface Resolved {
  readonly account: string | undefined;
  readonly site: Site;
  readonly token?: boolean;
}
const resolved = (found: Resolved) => found;

/** A site at an address, its cloud id from tenant_info; none when nothing answers there. */
const tenantSite = (host: string) =>
  Effect.gen(function* lookUpTenant() {
    const lookup = yield* TenantLookup;
    const id = yield* lookup.cloudId(host);
    const site = (cloudId: string): Site => ({
      id: cloudId,
      name: host.split(".")[0] ?? host,
      url: `https://${host}`,
    });
    return id.pipe(Option.map(site));
  });

/**
 * The site lookup of one product, through its service's account; its caches live as long as the
 * worker. `list` answers the sites the account reaches with the product; `resolve` the one a call
 * means: the site named, else `preferred` when the account reaches it, else the account's only
 * site.
 */
export const makeSiteLookup = (
  kit: Kit,
  product: Product,
  identifying?: readonly string[]
) =>
  Effect.gen(function* buildSiteLookup() {
    // A site serves the product when Atlassian granted one of the scopes that mark the product on
    // it: `identifying` when given (a product that also asks for another product's scopes, as
    // Service Management asks for Jira's, names its own), else the service's own scopes. An entry
    // without scopes is taken at its word.
    const own = new Set(
      identifying ??
        (kit.service.auth.type === "oauth2"
          ? kit.service.auth.scopes.filter(
              (scope) => !SUITE_SCOPES.includes(scope)
            )
          : [])
    );
    const serves = (resource: typeof Resource.Type) =>
      resource.scopes === undefined ||
      own.size === 0 ||
      resource.scopes.some((scope) => own.has(scope));

    // The accounts as connect keeps them: which are the defaults, and which are API tokens.
    // Connect not answering fails the call, as the request would.
    const accounts = yield* Cache.makeWith(
      (_: "all") =>
        everyAccount(kit).pipe(
          Effect.mapError(
            (failure) =>
              new ServiceUnavailable({
                reason: `connect did not answer: ${failure.message}`,
                service: kit.id,
              })
          )
        ),
      { capacity: 1, requireServicesAt: "lookup", timeToLive: keepAnswers }
    );

    // A signed-in account's sites, by the account's own name.
    const signedIn = yield* Cache.makeWith(
      (account: string) =>
        kit
          .send({
            account,
            method: "GET",
            path: "/oauth/token/accessible-resources",
          })
          .pipe(
            kit.as(Schema.Array(Resource)),
            Effect.map((resources) => {
              const sites: Site[] = [];
              for (const resource of resources) {
                if (
                  serves(resource) &&
                  !sites.some((site) => site.id === resource.id)
                ) {
                  sites.push({
                    id: resource.id,
                    name: resource.name,
                    url: resource.url,
                  });
                }
              }
              return sites;
            })
          ),
      {
        capacity: CAPACITY,
        requireServicesAt: "lookup",
        timeToLive: keepAnswers,
      }
    );

    // Sites by address, for API tokens. Only valid Atlassian hosts are ever looked up or kept.
    const byHost = yield* Cache.makeWith<
      string,
      Option.Option<Site>,
      ServiceUnavailable,
      TenantLookup,
      "lookup"
    >(tenantSite, {
      capacity: CAPACITY,
      requireServicesAt: "lookup",
      timeToLive: keepAnswers,
    });

    // The account a call means. Asking accessible-resources with a token would be refused, and a
    // refused key makes connect ask the person for another, so a token never asks. One that is not
    // in the list kept, new or called by its title, is asked of connect, which answers what is
    // missing.
    const which = Effect.fn("atlassian.account")(function* which(
      account: string | undefined
    ) {
      const listed = yield* Cache.get(accounts, "all");
      const meant = listed.filter((each) =>
        account === undefined ? each.default : each.account === account
      );
      const [found] = meant;
      if (account !== undefined && meant.length > 1) {
        return yield* new SiteNotFound({
          available: [],
          product,
          reason: `Two Atlassian accounts are called ${account}, one signed in and one an API token. Remove one of them on Connections, or add it again under another name.`,
        });
      }
      return found ?? (yield* findAccount(kit)(account));
    });

    const atAddress = (
      wanted: string
    ): Effect.Effect<Option.Option<Site>, ServiceUnavailable, TenantLookup> => {
      const host = siteHost(wanted);
      return host === undefined
        ? Effect.succeed(Option.none<Site>())
        : Cache.get(byHost, host);
    };

    /** The one site of an account that is a token: the one its person gave with it. */
    const tokenSite = Effect.fnUntraced(function* tokenSite({
      site,
    }: Pick<typeof Account.Type, "site">) {
      const found = yield* atAddress(site ?? "");
      return Option.isSome(found)
        ? found.value
        : yield* new SiteNotFound({
            available: [],
            product,
            reason:
              "No Atlassian site answers at the address given with the API token. Remove the account on Connections and paste the token again with the first part of the address, before .atlassian.net.",
          });
    });

    /** The sites the account reaches with the product: a token's is the one given with it. */
    const list = Effect.fn(`${kit.id}.sites`)(function* list(
      account: string | undefined
    ) {
      const found = yield* which(account);
      return isTokenAccount(found)
        ? [yield* tokenSite(found)]
        : yield* Cache.get(signedIn, found.account);
    });

    // The site a call means, and the account it was chosen for: the call is sent as that
    // account, so a default that changes meanwhile cannot mix two accounts' sites. `token` says
    // that it is an API token, for `sendingAs`.
    const resolve = Effect.fn(`${kit.id}.site`)(function* resolve(
      account: string | undefined,
      site: string | undefined,
      preferred: string | undefined
    ) {
      const found = yield* which(account);
      if (isTokenAccount(found)) {
        const only = yield* tokenSite(found);
        return site === undefined || names(only, site)
          ? resolved({ account: found.account, site: only, token: true })
          : yield* new SiteNotFound({ available: [only.name], product, site });
      }
      const sites = yield* Cache.get(signedIn, found.account);
      const available = sites.map((each) => each.name);
      if (site !== undefined) {
        const named = sites.find((each) => names(each, site));
        return resolved({
          account: found.account,
          site:
            named ?? (yield* new SiteNotFound({ available, product, site })),
        });
      }
      const chosen =
        (preferred === undefined
          ? undefined
          : sites.find((each) => names(each, preferred))) ??
        (sites.length === 1 ? sites[0] : undefined);
      return resolved({
        account: found.account,
        site: chosen ?? (yield* new SiteNotFound({ available, product })),
      });
    });

    return { list, resolve };
  });

type SiteLookupShape = Effect.Success<ReturnType<typeof makeSiteLookup>>;

/** The site lookup a worker's handlers use: `sitesLayer` makes it. */
export class SiteLookup extends Context.Service<SiteLookup, SiteLookupShape>()(
  "atlassian/SiteLookup"
) {}

/** The site lookup of one product on a worker, with tenant_info over `fetch`. */
export const sitesLayer = (
  kit: Kit,
  product: Product,
  identifying?: readonly string[]
) =>
  Layer.mergeAll(
    Layer.effect(SiteLookup, makeSiteLookup(kit, product, identifying)),
    tenantLookupLive
  );
