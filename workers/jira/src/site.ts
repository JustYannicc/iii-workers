// Where a call goes: the account's site, by name or the default, as a path prefix under
// api.atlassian.com. Every handler starts here; it puts the site and the call's keys on the wide
// event, and hands back requests already bound to the account and the site.
import { begins, sendingAs, SiteLookup } from "atlassian";
import type { ReadingPost, ServiceCall } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { telling } from "item-pages";

import { newsOf, tell } from "./items/news.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

/** What every path of a Jira document goes under, with connect putting the site's cloud id in. */
const ROOT = "/ex/jira/{cloudId}";
/** The platform's REST API, and Jira Software's. */
export const API = `${ROOT}/rest/api/3`;
export const AGILE = `${ROOT}/rest/agile/1.0`;

/** Where a request goes: a path template, and the values connect fills it in with. */
export interface Where {
  readonly path: string;
  readonly params?:
    | Readonly<Record<string, string | number | undefined>>
    | undefined;
}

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

/**
 * The site a call means, and its requests: `send` as the call's account, `download` the same for
 * an answer that is a file, `issue(key)` an issue's address, `browse(key)` where a person opens
 * it, `root` the prefix the generated functions put Atlassian's own paths under. `keys` go on the
 * wide event: ids and keys, never text. It is also the `at` of the generated functions (api.ts),
 * which need `root` and `send`. `account` and `site` are what the call came to, for a watch to go
 * on with.
 */
export const siteOf = Effect.fn("jira.siteOf")(function* siteOf(
  input: { readonly account?: string; readonly site?: string },
  keys: Readonly<Record<string, string>> = {}
) {
  const log = yield* EvlogLogger;
  log.set({ jira: keys });
  const lookup = yield* SiteLookup;
  const {
    account,
    site: chosen,
    token = false,
  } = yield* lookup.resolve(input.account, input.site, yield* preferredSite);
  log.set({ jira: { site: chosen.id } });
  const requests = sendingAs(service, token);
  const { host } = new URL(chosen.url);
  /** Pages hear of what a request changed, or may have. */
  const told = <A, E extends Error, R>(
    request: Omit<ServiceCall, "account"> | Omit<ReadingPost, "account">,
    act: Effect.Effect<A, E, R>
  ): Effect.Effect<A, E, R | IIIWorker> => {
    const news = newsOf({ account, host }, request);
    return news === undefined ? act : telling(tell(news))(act);
  };
  return {
    account,
    browse: (key: string) =>
      `${chosen.url.replace(/\/+$/u, "")}/browse/${encodeURIComponent(key)}`,
    issue: (key: string): Where => ({
      params: { key },
      path: `${API}/issue/{key}`,
    }),
    /** A write Atlassian may only begin: its redirect says as which task, and is not followed. */
    begin: (request: Omit<ServiceCall, "account">) => {
      const { body, method, params, path, query } = onSite(request, chosen.id);
      return told(
        request,
        begins(
          { root: ROOT.replace("{cloudId}", chosen.id), site: chosen.url },
          (held) =>
            requests.sendHeld(
              { account, body, method, params, path, query },
              held
            )
        )
      );
    },
    root: ROOT,
    site: chosen,
    download: (request: Omit<ServiceCall, "account">) =>
      requests.download({ ...onSite(request, chosen.id), account }),
    send: (
      request: Omit<ServiceCall, "account"> | Omit<ReadingPost, "account">
    ) =>
      told(request, requests.send({ ...onSite(request, chosen.id), account })),
  };
});

/** How many a list answers: what the call asked, else the page_size setting. */
export const pageOf = (limit: number | undefined) =>
  limit === undefined
    ? settings.get.pipe(Effect.map(({ page_size }) => page_size))
    : Effect.succeed(limit);
