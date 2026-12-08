// Where a call goes: the account's site, by name or the default, as a path prefix under
// api.atlassian.com. Every handler starts here; it puts the site and the call's keys on the wide
// event, and hands back requests already bound to the account and the site.
import { SiteLookup } from "atlassian";
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";
import type { ServiceCall } from "signalbox-connect/service";

import { service } from "./service.ts";
import { settings } from "./settings.ts";

/** The default_site setting, or undefined when it is empty. */
export const preferredSite = settings.get.pipe(
  Effect.map(({ default_site }) =>
    default_site === "" ? undefined : default_site
  )
);

/**
 * The site a call means, and its requests: `send` as the call's account, `api` the REST prefix
 * `/ex/jira/<cloud id>/rest/api/3`, `issue(key)` an issue's address under it, `browse(key)`
 * where a person opens it. `keys` go on the wide event: ids and keys, never text.
 */
export const siteOf = Effect.fn("jira.siteOf")(function* siteOf(
  input: { readonly account?: string; readonly site?: string },
  keys: Readonly<Record<string, string>> = {}
) {
  const log = yield* EvlogLogger;
  log.set({ jira: keys });
  const lookup = yield* SiteLookup;
  const { account, site: chosen } = yield* lookup.resolve(
    input.account,
    input.site,
    yield* preferredSite
  );
  log.set({ jira: { site: chosen.id } });
  const api = `/ex/jira/${encodeURIComponent(chosen.id)}/rest/api/3`;
  return {
    api,
    browse: (key: string) =>
      `${chosen.url.replace(/\/+$/u, "")}/browse/${encodeURIComponent(key)}`,
    issue: (key: string) => `${api}/issue/${encodeURIComponent(key)}`,
    send: (request: Omit<ServiceCall, "account">) =>
      service.send({ ...request, account }),
  };
});

/** How many a list answers: what the call asked, else the page_size setting. */
export const pageOf = (limit: number | undefined) =>
  limit === undefined
    ? settings.get.pipe(Effect.map(({ page_size }) => page_size))
    : Effect.succeed(limit);
