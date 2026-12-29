// Where a call goes: the account's site, by name or the default, as a path prefix under
// api.atlassian.com. Every handler starts here; it puts the site and the call's ids on the wide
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
 * The site a call means, and its requests: `send` as `account`, the one it was chosen for, `download` the same for
 * an answer that is a file, `root` the site's prefix
 * `/ex/confluence/<cloud id>` Atlassian's documents put their paths under, `v2` the REST prefix
 * `/ex/confluence/<cloud id>/wiki/api/v2`, `v1` the older one search lives under, `web(path)`
 * where a person opens what Confluence links as `path`. `keys` go on the wide event: ids, never
 * text.
 */
export const siteOf = Effect.fn("confluence.siteOf")(function* siteOf(
  input: { readonly account?: string; readonly site?: string },
  keys: Readonly<Record<string, string>> = {}
) {
  const log = yield* EvlogLogger;
  log.set({ confluence: keys });
  const lookup = yield* SiteLookup;
  const {
    account,
    site: chosen,
    token = false,
  } = yield* lookup.resolve(input.account, input.site, yield* preferredSite);
  log.set({ confluence: { site: chosen.id } });
  const requests = sendingAs(service, token);
  const root = "/ex/confluence/{cloudId}";
  const wiki = `${root}/wiki`;
  return {
    account,
    download: (request: Omit<ServiceCall, "account">) =>
      requests.download({ ...onSite(request, chosen.id), account }),
    root,
    send: (
      request: Omit<ServiceCall, "account"> | Omit<ReadingPost, "account">
    ) => requests.send({ ...onSite(request, chosen.id), account }),
    v1: `${wiki}/rest/api`,
    v2: `${wiki}/api/v2`,
    web: (path: string | undefined) =>
      path === undefined
        ? null
        : `${chosen.url.replace(/\/+$/u, "")}/wiki${path}`,
  };
});

/** How many a list answers: what the call asked, else the page_size setting. */
export const pageOf = (limit: number | undefined) =>
  limit === undefined
    ? settings.get.pipe(Effect.map(({ page_size }) => page_size))
    : Effect.succeed(limit);

/** The cursor in a next-page link Confluence gives, such as /wiki/api/v2/pages?cursor=…. */
export const cursorOf = (next: string | undefined) => {
  if (next === undefined) {
    return null;
  }
  return new URLSearchParams(next.split("?")[1] ?? "").get("cursor");
};
