// Tokens a site's own pages fetch with the session and keep only in memory (an access token from
// an OAuth refresh with the SSO cookies, a visitor token from a response header). web-sessions
// fetches each the way the page does, keeps it in its own memory until it runs out, and adds it
// to the calls it belongs to. It is never stored, logged or returned.
import { Effect } from "effect";
import type { Schema } from "effect";

import { apiOf, jwtExpiry } from "./auth.ts";
import type { Answer } from "./browser.ts";
import { SiteUnavailable } from "./contracts.ts";
import type { NeedsPerson, Site, TooFast } from "./contracts.ts";
import { hostsKey, hostsOf, limited, signedOut } from "./rules.ts";
import { needsPerson } from "./session.ts";

const cache = new Map<
  string,
  { readonly value: string; readonly until: number }
>();

/** The tokens held for an account, so a result that echoes one can be withheld. */
export const heldTokens = (site: string, account: string): string[] =>
  [...cache.entries()]
    .filter(([key]) => key.startsWith(`${site}/${account}/`))
    .map(([, held]) => held.value);

/**
 * Drops an account's tokens. Called whenever its session is replaced (a sign-in, a renewal, a
 * forget) or refused: a token belongs to the session it was fetched with.
 */
export const forgetTokens = (site: string, account: string): void => {
  for (const key of cache.keys()) {
    if (key.startsWith(`${site}/${account}/`)) {
      cache.delete(key);
    }
  }
};

const at = (value: Schema.Json, field: string): string | undefined => {
  let current: unknown = value;
  for (const key of field.split(".")) {
    if (
      current === null ||
      typeof current !== "object" ||
      Array.isArray(current)
    ) {
      return undefined;
    }
    current = Reflect.get(current, key) as unknown;
  }
  return typeof current === "string" ? current : undefined;
};

/** How one call fetches a token: through the same transport as the call itself. */
export type Fetch<E, R> = (
  method: string,
  url: URL,
  body: unknown,
  want: readonly string[]
) => Effect.Effect<Answer, E, R>;

type TokenAuth = Extract<
  NonNullable<NonNullable<Site["apis"]>[number]["auth"]>[number],
  { readonly token: unknown }
>;

/**
 * One token, fetched the way the page fetches it: undefined when a visitor may not have it;
 * NeedsPerson when the account's session no longer gets one.
 */
const fetchToken = <E, R>(
  site: Site,
  account: string,
  auth: TokenAuth,
  url: URL,
  send: Fetch<E, R>,
  visitor: boolean
): Effect.Effect<
  string | undefined,
  E | NeedsPerson | SiteUnavailable | TooFast,
  R
> =>
  Effect.gen(function* one() {
    const from = auth.token;
    const where = new URL(from.path, from.origin ?? url.origin);
    const answer = yield* send(
      from.method,
      where,
      from.body,
      from.from_header === undefined ? [] : [from.from_header]
    );
    // Judged like any call: a bot wall, the site's own rate limit, a lapsed grant.
    if (answer.challenged === true && !visitor) {
      return yield* needsPerson(site, account, "captcha");
    }
    yield* limited(site, answer, 2000);
    // Signed out: a 401, a redirect to sign in, or OAuth's 400 invalid_grant (RFC 6749 5.2). Any
    // other 400 or a 403 is the description's or the site's problem, not the person's: it is
    // SiteUnavailable below, and nobody is asked to sign in for it.
    const refused =
      answer.status === 401 ||
      (answer.status === 400 && at(answer.body, "error") === "invalid_grant") ||
      signedOut(site, answer);
    if (refused) {
      // A visitor has no session to lose: a token it may not have is simply not sent.
      return visitor
        ? undefined
        : yield* needsPerson(site, account, "signed_out");
    }
    const value =
      from.from_header === undefined
        ? at(answer.body, from.field ?? "access_token")
        : answer.headers?.[from.from_header];
    if (value === undefined || value === "") {
      return yield* new SiteUnavailable({
        reason: `the token endpoint ${from.path} answered ${answer.status} without a token`,
        site: site.id,
      });
    }
    return value;
  });

/**
 * The headers the site's pages add from tokens they fetch, for a call to `url`. A cached token
 * is used while it has more than 30 seconds left; otherwise the token endpoint is called.
 */
export const tokenHeaders = <E, R>(
  site: Site,
  account: string,
  url: URL,
  send: Fetch<E, R>,
  nowMs: number,
  visitor = false
): Effect.Effect<
  Record<string, string>,
  E | NeedsPerson | SiteUnavailable | TooFast,
  R
> =>
  Effect.gen(function* tokens() {
    const out: Record<string, string> = {};
    for (const auth of apiOf(site, url.origin)?.auth ?? []) {
      if (!("token" in auth)) {
        continue;
      }
      // Keyed by what the token is, not where it sits in the description, and by the site's hosts:
      // a description with other hosts gets none fetched with a session that was not for them.
      const from = auth.token;
      const key = `${site.id}/${account}/${auth.header}/${from.method} ${from.origin ?? url.origin}${from.path} ${hostsKey(hostsOf(site))}`;
      const held = cache.get(key);
      const fresh = held !== undefined && held.until > nowMs + 30_000;
      const value = fresh
        ? held.value
        : yield* fetchToken(site, account, auth, url, send, visitor);
      if (value === undefined) {
        continue;
      }
      // Written whenever it was fetched, even if it came back the same: its time starts again.
      if (!fresh) {
        cache.set(key, {
          until: jwtExpiry(value) ?? nowMs + (auth.token.ttl_s ?? 300) * 1000,
          value,
        });
      }
      out[auth.header] = `${auth.prefix ?? ""}${value}`;
    }
    return out;
  });
