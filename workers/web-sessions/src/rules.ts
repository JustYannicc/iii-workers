// The rules every run keeps, whatever the service worker asks: a person's pace and the site's own
// paths and origins. What comes back is withheld in withhold.ts.
import { Effect } from "effect";

import { NotAllowed, SiteUnavailable, TooFast } from "./contracts.ts";
import type { Site, Step } from "./contracts.ts";

/** A direct API check can run only on the app's origin. Page checks can follow a shared sign-in. */
export const apiSignIn = (site: Site) =>
  "endpoint" in site.signed_in &&
  site.signed_in.redirects === undefined &&
  !site.pages.includes(site.signed_in.endpoint)
    ? site.signed_in
    : undefined;

// ── Paths ────────────────────────────────────────────────────────────────────────────────────

/** Whether a path (query aside) matches a pattern: `*` is one segment, a final `**` anything below. */
export const pathMatches = (pattern: string, path: string): boolean => {
  const want = pattern.split("/");
  const have = (path.split("?")[0] ?? "").split("/");
  for (const [i, part] of want.entries()) {
    if (part === "**" && i === want.length - 1) {
      return true;
    }
    const got = have[i];
    if (got === undefined) {
      return false;
    }
    if (part !== "*" && part !== got) {
      return false;
    }
    if (part === "*" && got === "") {
      return false;
    }
  }
  return want.length === have.length;
};

/**
 * A control character (C0, DEL or C1) or a line or paragraph separator, as it is or still
 * percent-encoded after one decoding, for a site that decodes a path twice. A `%` before 80 to 9F
 * alone is no character of UTF-8, so a name such as `90%80` passes; `90%10` does not.
 */
const CONTROL =
  /[\p{Cc}\u2028\u2029]|%(?:[01][0-9a-f]|7f|c2%[89][0-9a-f]|e2%80%a[89])/iu;

/** Whether a site would find one in a path, decoding it once or twice. */
export const holdsControl = (path: string): boolean => {
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // Not all of it can be decoded: what is encoded twice still shows without its first layer.
    decoded = path.replaceAll("%25", "%");
  }
  return CONTROL.test(path) || CONTROL.test(decoded);
};

/** Why such a path is refused, and what to do about it. */
export const NO_CONTROL =
  "holds a control character such as a line break, as it is or percent-encoded (a % before 00 to 1F counts, as in 90%10). Some sites read an id line by line, so no path may hold one: use the item's id, or rename it on the site";

/** What makes a path plain, for a refusal. */
export const PLAIN =
  "no //, backslash, dot segments, encoded slashes or control characters";

/**
 * A path that means exactly what it says: no dot segments (plain or percent-encoded), no
 * backslash, no encoded slash, not protocol-relative. Anything else could be checked as one
 * path and requested as another. No control character either: some sites read an id line by line,
 * and would take a part of it for the whole (connect's fillPath refuses the same).
 */
export const plainPath = (path: string): boolean => {
  const bare = path.split("?")[0] ?? "";
  if (!bare.startsWith("/") || bare.startsWith("//") || path.includes("\\")) {
    return false;
  }
  return bare.split("/").every((segment) => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return false;
    }
    // `..;` is `..` to servers that strip path parameters (Tomcat, Spring).
    return (
      decoded !== "." &&
      decoded !== ".." &&
      !/^\.{1,2};/u.test(decoded) &&
      !/[/\\]/u.test(decoded) &&
      !CONTROL.test(decoded)
    );
  });
};

/**
 * The address of `path` on `origin`, checked after the URL is built: it must stay on that
 * origin with the path that was matched, or nothing is sent.
 */
const resolved = (
  site: Site,
  origin: string,
  path: string,
  what: string
): Effect.Effect<string, NotAllowed> => {
  const refuse = (reason: string) =>
    Effect.fail(new NotAllowed({ reason, site: site.id }));
  if (holdsControl(path.split("?")[0] ?? "")) {
    return refuse(`the path ${NO_CONTROL}`);
  }
  if (!plainPath(path)) {
    return refuse(`${what} is not a plain path (${PLAIN})`);
  }
  const url = new URL(path, origin);
  return url.origin === origin && url.pathname === (path.split("?")[0] ?? "")
    ? Effect.succeed(url.href)
    : refuse(`${what} does not stay on ${origin}`);
};

/**
 * A page of the site from its own description (its sign-in page, the page that shows it is
 * signed in): on the first origin, or on `origin` when it is another of the site's, or nothing.
 */
export const ownPage = (
  site: Site,
  pattern: string,
  origin: string = site.origins[0] ?? ""
): string | undefined => {
  const path = pattern.replace(/\/\*\*$/u, "/").replaceAll("*", "");
  const home = site.origins.includes(origin) ? origin : "";
  if (!plainPath(path) || home === "") {
    return undefined;
  }
  const url = new URL(path, home);
  return url.origin === home ? url.href : undefined;
};

/** The address of a path on the site, or NotAllowed when the site does not list it. */
export const pageUrl = (site: Site, path: string) =>
  site.pages.some((p) => pathMatches(p, path))
    ? resolved(site, site.origins[0] ?? "", path, path.split("?")[0] ?? "")
    : Effect.fail(
        new NotAllowed({
          reason: `${path.split("?")[0]} is not one of the site's pages`,
          site: site.id,
        })
      );

/** The page a fragment opens, including where the site redirects the tab. */
export const declaredPage = (
  site: Site,
  seen: { readonly origin: string; readonly path: string }
) =>
  site.origins.includes(seen.origin) &&
  plainPath(seen.path) &&
  site.pages.some((pattern) => pathMatches(pattern, seen.path));

const validFragment = (value: string) =>
  value.length > 0 &&
  value.length <= 2048 &&
  !value.includes("#") &&
  !holdsControl(value) &&
  plainPath(value.startsWith("/") ? value : `/${value}`);

export const declaredFragment = (site: Site, value: string) =>
  validFragment(value) &&
  (site.fragments ?? []).some((pattern) => pathMatches(pattern, value));

const validFragmentPattern = (value: string) =>
  validFragment(value) &&
  !value.includes("?") &&
  value
    .split("/")
    .every(
      (segment, index, parts) =>
        !segment.includes("**") ||
        (segment === "**" && index === parts.length - 1)
    );

export const checkFragmentPatterns = (site: Site) =>
  (site.fragments ?? []).every(validFragmentPattern)
    ? Effect.void
    : Effect.fail(
        new NotAllowed({
          reason:
            "a fragment pattern takes 1 to 2048 characters without #, ? or control characters, with ** only as the last segment",
          site: site.id,
        })
      );

/** Check the whole run before opening a tab, even when the fragment comes after a go. */
export const checkFragments = (site: Site, steps: readonly Step[]) => {
  for (const step of steps) {
    if (step.do === "fragment" && !declaredFragment(site, step.fragment)) {
      return Effect.fail(
        new NotAllowed({
          reason:
            "use a declared fragment of 1 to 2048 characters without #, encoded slashes, backslashes, dot segments or control characters",
          site: site.id,
        })
      );
    }
  }
  return Effect.void;
};

/** A path as a server routes it: no query, no `;parameters`, no trailing slash. */
const routed = (path: string): string =>
  (path.split("?")[0] ?? "").split(";")[0]?.replace(/(?<=.)\/+$/u, "") ?? "";

/** Whether two paths reach the same handler, the way most servers route them. */
const samePath = (pattern: string, path: string): boolean =>
  pathMatches(routed(pattern), routed(path));

/**
 * Whether an address is one of the site's token endpoints, or where one's code is asked for.
 * web-sessions calls those itself and keeps what they answer; a caller never does, or it would hold
 * the token.
 */
export const isTokenEndpoint = (
  site: Site,
  method: string,
  url: URL
): boolean =>
  (site.apis ?? []).some((api) =>
    (api.auth ?? []).some(
      (auth) =>
        "token" in auth &&
        (auth.token.origin ?? api.origin) === url.origin &&
        ((auth.token.method === method &&
          samePath(auth.token.path, url.pathname)) ||
          (auth.token.code_from !== undefined &&
            method === "GET" &&
            samePath(auth.token.code_from.path, url.pathname)))
    )
  );

/**
 * The address of a JSON endpoint, on the host the site declares for it, or NotAllowed when the
 * site's pages never call it or it is a token endpoint. `origin` picks the host when two declare
 * the same path.
 */
/** The endpoint a call means: the one declared for this method and path (on `origin`). */
export const endpointOf = (
  site: Site,
  method: string,
  path: string,
  origin?: string
) =>
  site.endpoints.find(
    (e) =>
      e.method === method &&
      pathMatches(e.path, path) &&
      (origin === undefined || (e.origin ?? site.origins[0]) === origin)
  );

export const endpointUrl = (
  site: Site,
  method: string,
  path: string,
  origin?: string
) => {
  const found = endpointOf(site, method, path, origin);
  return found === undefined
    ? Effect.fail(
        new NotAllowed({
          reason: `${method} ${path.split("?")[0]} is not one of the site's endpoints`,
          site: site.id,
        })
      )
    : resolved(
        site,
        found.origin ?? site.origins[0] ?? "",
        path,
        `${method} ${path.split("?")[0]}`
      ).pipe(
        Effect.flatMap((href) =>
          isTokenEndpoint(site, method, new URL(href))
            ? Effect.fail(
                new NotAllowed({
                  reason: `${method} ${path.split("?")[0]} is a token endpoint: web-sessions calls it itself, and its answer is never handed on`,
                  site: site.id,
                })
              )
            : Effect.succeed(href)
        )
      );
};

/** Retry-After as milliseconds: seconds or an HTTP date; the fallback when it is neither. */
const retryAfterMs = (
  header: string | undefined,
  fallbackMs: number
): number => {
  if (header === undefined || header.trim() === "") {
    return fallbackMs;
  }
  const seconds = Number(header);
  if (Number.isFinite(seconds)) {
    return seconds * 1000;
  }
  const at = Date.parse(header);
  return Number.isNaN(at) ? fallbackMs : Math.max(0, at - Date.now());
};

/**
 * A JSON call that got something else (a page, a login form): refused, and none of it returned,
 * since a page can carry what the JSON never would (a hidden token, the person's details).
 */
export const onlyJson = (
  site: Site,
  answer: { readonly notJson?: boolean; readonly contentType?: string }
) =>
  answer.notJson === true
    ? Effect.fail(
        new SiteUnavailable({
          reason: `the endpoint answered ${answer.contentType ?? "something"} that is not JSON; nothing of it is returned`,
          site: site.id,
        })
      )
    : Effect.void;

/** A site that says it is being called too often: TooFast, with its Retry-After when it gives one. */
export const limited = (
  site: Site,
  answer: { readonly status: number; readonly retryAfter?: string },
  fallbackMs: number
) => {
  if (answer.status !== 429) {
    return Effect.void;
  }
  const ms = retryAfterMs(answer.retryAfter, fallbackMs);
  return Effect.fail(
    new TooFast({ retry_after_ms: Math.round(ms), site: site.id })
  );
};

/**
 * Whether an answer means the session no longer works: refused (401), or sent to sign in. A
 * redirect (or, from a page, a followed redirect) counts when it goes to the sign-in path, or to
 * one of the site's origins that serves no endpoint and is not the first: its sign-in provider.
 * Any other redirect (a trailing slash, a file on a storage host) is an answer. From a page,
 * which follows no redirect and cannot see where one points, a redirect counts as signed out:
 * a page endpoint is described at its final address.
 */
export const signedOut = (
  site: Site,
  answer: {
    readonly status: number;
    readonly location?: string;
    readonly redirected?: boolean;
    readonly opaque?: boolean;
  }
): boolean => {
  if (answer.status === 401) {
    return true;
  }
  const redirect =
    (answer.status >= 300 && answer.status < 400) || answer.redirected === true;
  if (redirect && answer.opaque === true) {
    return true;
  }
  if (!redirect || answer.location === undefined) {
    return false;
  }
  const to = new URL(answer.location);
  const signIn = site.sign_in?.path;
  if (signIn !== undefined && pathMatches(signIn, to.pathname)) {
    return true;
  }
  const serves = new Set(
    site.endpoints.map((e) => e.origin ?? site.origins[0])
  );
  return (
    to.origin !== site.origins[0] &&
    site.origins.includes(to.origin) &&
    !serves.has(to.origin)
  );
};

/** Every host a site's description names, for checking it is whole. */
export const hostsOf = (site: Site): readonly string[] => [
  ...site.origins,
  ...(site.apis ?? []).map((a) => a.origin),
];

/** A set of hosts as one string, whatever their order: equal for the same hosts only. */
export const hostsKey = (hosts: readonly string[]): string =>
  [...new Set(hosts)].toSorted().join(" ");

/** Whether a page the browser ended up on is still the site. */
export const onSite = (site: Site, origin: string): boolean =>
  site.origins.includes(origin);
