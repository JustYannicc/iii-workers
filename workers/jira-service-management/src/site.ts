// Where a call goes: the account's site, by name or the default, as a path prefix under
// api.atlassian.com. Every handler starts here; it puts the site and the call's keys on the wide
// event, and hands back requests already bound to the account and the site.
import { SiteLookup } from "atlassian";
import type { ServiceCall } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { service } from "./service.ts";
import { settings } from "./settings.ts";

/** The default_site setting, or undefined when it is empty. */
export const preferredSite = settings.get.pipe(
  Effect.map(({ default_site }) =>
    default_site === "" ? undefined : default_site
  )
);

/** The wide event's key for what this worker learns. */
export const LOG = "jira-service-management";

/**
 * The site a call means, and its requests: `send` as the account the site was chosen for, `root`
 * the site's prefix `/ex/jira/<cloud id>` (Service Management lives on the Jira site), `api` the
 * REST prefix under it, `request(key)` a request's address. `keys` go on the wide event: keys and
 * ids, never text.
 */
export const siteOf = Effect.fn("jira-service-management.siteOf")(
  function* siteOf(
    input: { readonly account?: string; readonly site?: string },
    keys: Readonly<Record<string, string>> = {}
  ) {
    const log = yield* EvlogLogger;
    log.set({ [LOG]: keys });
    const lookup = yield* SiteLookup;
    const { account, site: chosen } = yield* lookup.resolve(
      input.account,
      input.site,
      yield* preferredSite
    );
    log.set({ [LOG]: { site: chosen.id } });
    const root = `/ex/jira/${encodeURIComponent(chosen.id)}`;
    const api = `${root}/rest/servicedeskapi`;
    return {
      api,
      root,
      request: (key: string) => `${api}/request/${encodeURIComponent(key)}`,
      send: (request: Omit<ServiceCall, "account">) =>
        service.send({ ...request, account }),
      /** A file as it is: its bytes as base64 and its type. */
      download: (request: Omit<ServiceCall, "account">) =>
        service.download({ ...request, account }),
    };
  }
);

/** How many a list answers: what the call asked, else the page_size setting. */
export const pageOf = (limit: number | undefined) =>
  limit === undefined
    ? settings.get.pipe(Effect.map(({ page_size }) => page_size))
    : Effect.succeed(limit);
