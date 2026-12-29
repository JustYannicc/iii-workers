// Where a call goes: the account's site, by name or the default, as a path prefix under
// api.atlassian.com. Every handler starts here; it puts the site and the call's keys on the wide
// event, and hands back requests already bound to the account and the site.
import { sendingAs, SiteLookup } from "atlassian";
import type { ReadingPost, ServiceCall } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { service } from "./service.ts";
import { settings } from "./settings.ts";

/** Where a request goes: a path template, and the values connect fills it in with. */
export interface Where {
  readonly path: string;
  readonly params?:
    | Readonly<Record<string, string | number | undefined>>
    | undefined;
}

/** What every path under the Jira site goes under, with connect putting the site's cloud id in. */
const ROOT = "/ex/jira/{cloudId}";
/** Service Management's own REST API, Jira's, Assets' and that of Operations. */
export const DESK = `${ROOT}/rest/servicedeskapi`;
export const JIRA = `${ROOT}/rest/api/3`;
export const ASSETS = `${ROOT}/jsm/assets/workspace/{workspace}/v1`;
export const OPS = "/jsm/ops/api/{cloudId}/v1";

/** What lies below `above`: `rest` a template, its values in `params`. */
export const below = (
  above: Where,
  rest: string,
  params: NonNullable<Where["params"]> = {}
): Where => ({
  params: { ...above.params, ...params },
  path: `${above.path}${rest}`,
});

/** The request with the site's cloud id among its params, when its path names the site. */
const onSite = <R extends Where>(request: R, cloudId: string): R =>
  request.path.includes("{cloudId}")
    ? { ...request, params: { ...request.params, cloudId } }
    : request;

/** The default_site setting, or undefined when it is empty. */
export const preferredSite = settings.get.pipe(
  Effect.map(({ default_site }) =>
    default_site === "" ? undefined : default_site
  )
);

/** The wide event's key for what this worker learns. */
export const LOG = "jira-service-management";

/**
 * The site a call means, and its requests: `send` as `account`, the one the site was chosen for, `root`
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
    const {
      account,
      site: chosen,
      token = false,
    } = yield* lookup.resolve(input.account, input.site, yield* preferredSite);
    log.set({ [LOG]: { site: chosen.id } });
    const requests = sendingAs(service, token);
    return {
      /** The account the call acts as, by its name on connect. */
      account,
      api: DESK,
      root: ROOT,
      request: (key: string): Where => ({
        params: { key },
        path: `${DESK}/request/{key}`,
      }),
      send: (
        request: Omit<ServiceCall, "account"> | Omit<ReadingPost, "account">
      ) => requests.send({ ...onSite(request, chosen.id), account }),
      /** A file as it is: its bytes as base64 and its type. */
      download: (request: Omit<ServiceCall, "account">) =>
        requests.download({ ...onSite(request, chosen.id), account }),
    };
  }
);

/** How many a list answers: what the call asked, else the page_size setting. */
export const pageOf = (limit: number | undefined) =>
  limit === undefined
    ? settings.get.pipe(Effect.map(({ page_size }) => page_size))
    : Effect.succeed(limit);
