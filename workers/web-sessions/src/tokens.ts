// Tokens a site's own pages fetch with the session and keep only in memory (an access token from
// an OAuth refresh with the SSO cookies, a visitor token from a response header). web-sessions
// fetches each the way the page does, keeps it in its own memory until it runs out, and adds it
// to the calls it belongs to, in a header or in the body (body-tokens.ts). It is never stored, logged
// or returned. A token some sites trade for a one-use code (`code_from`) is fetched from the page
// alone.
import { Effect } from "effect";
import type { Schema } from "effect";

import { apiOf, headersFor, jwtExpiry } from "./auth.ts";
import type { Answer, BrowserFailed, Tab } from "./browser.ts";
import { SiteUnavailable } from "./contracts.ts";
import type { NeedsPerson, Site, TooFast } from "./contracts.ts";
import { hostsKey, hostsOf, limited, signedOut } from "./rules.ts";
import { needsPerson } from "./session.ts";
import type { CodeFrom } from "./site-shape.ts";
import type { Saved } from "./store.ts";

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

/**
 * Whether the API on `origin` takes the account's token from an endpoint that names the status it says
 * "nobody is signed in" with. Then that endpoint alone says so.
 */
export const tokenSaysWho = (site: Site, origin: string): boolean =>
  (apiOf(site, origin)?.auth ?? []).some(
    (auth) =>
      "token" in auth &&
      auth.only !== "visitor" &&
      auth.token.signed_out_status !== undefined
  );

/**
 * What a call the API on `origin` refused fails with. The tokens it was sent are dropped. The person
 * has to sign in, except where the token's endpoint says who is signed in: it gave the token, so the
 * refusal is the site's trouble.
 */
export const refusedCall = (
  site: Site,
  account: string,
  { method, status }: { readonly method: string; readonly status: number },
  origin: string
) => {
  forgetTokens(site.id, account);
  return tokenSaysWho(site, origin)
    ? new SiteUnavailable({
        reason: `the site's API refused the call with ${status}, though the site had given a token for it${method === "GET" ? "" : "; a call that is not a GET is not sent again, and may have done what it asked"}`,
        site: site.id,
      })
    : needsPerson(site, account, "signed_out");
};

/** How one call fetches a token: through the same transport as the call itself. */
export type Fetch<E, R> = (
  method: string,
  url: URL,
  body: unknown,
  want: readonly string[],
  code: CodeFrom | undefined
) => Effect.Effect<Answer, E, R>;

/** A token fetched by the page in the tab, with its cookies, as the site's own script does it. */
const fromPage =
  (
    tab: Tab,
    site: Site,
    saved: Saved,
    nowMs: number
  ): Fetch<BrowserFailed, never> =>
  (method, url, body, want, code) => {
    const options = {
      allowed: hostsOf(site),
      headers: headersFor(site, saved, url, nowMs),
      want,
    };
    return code === undefined
      ? tab.fetch(method, url.href, body, options)
      : tab.trade(code, url.href, options);
  };

/**
 * What is left of a session when a page's token fetch gives no token: what it was just before that
 * fetch, and nothing older, since whatever the tab turned over until then is the customer's own. The
 * answer in between can have put a visitor's session in the tab, whose page still shows the customer.
 */
export interface Undo {
  before?: Saved | undefined;
  /** A fetch began, and nothing that could be read is known to have come of it. */
  failed: boolean;
}

/** The failures a sign-in host is behind: it says itself that nobody is signed in there. */
const fromHost = new WeakSet<NeedsPerson>();

/** Whether a sign-in host said so: a check of the site that says otherwise does not outweigh it. */
export const saidByHost = (failure: NeedsPerson) => fromHost.has(failure);

type TokenAuth = Extract<
  NonNullable<NonNullable<Site["apis"]>[number]["auth"]>[number],
  { readonly token: unknown }
>;

/** Why an answer holds no token: how far a trade for a code came, or what the endpoint said. */
const tokenless = (
  { code_from: code, path }: TokenAuth["token"],
  { endedAt, status }: Answer
) => {
  const [asked] = (code?.path ?? "").split("?");
  if (endedAt === "address") {
    return `${asked} answered ${status} without an address on ${code?.provider}`;
  }
  return endedAt === "code"
    ? `${code?.provider} did not send the page back with a code`
    : `the token endpoint ${path.split("?")[0]} answered ${status} without a token`;
};

/**
 * Whether a token endpoint's answer is for the person, mostly as nobody is signed in. Where the
 * description names the status that says so, that one without a token, and no other answer. Else a 401,
 * a redirect to sign in, or OAuth's 400 invalid_grant (RFC 6749 5.2). Any other 400 or a 403 is the
 * description's or the site's problem, not the person's, and nobody is asked to sign in for it. Where
 * the token is traded for a code, only the sign-in host says so: once it gave a code the person is
 * signed in there, and a refused code (invalid_grant again) says nothing of them.
 */
const isForPerson = (
  site: Site,
  from: TokenAuth["token"],
  answer: Answer,
  token: string | undefined
) => {
  if (from.code_from !== undefined) {
    return answer.endedAt === "nobody" || answer.endedAt === "consent";
  }
  if (from.signed_out_status !== undefined) {
    return token === undefined && answer.status === from.signed_out_status;
  }
  return (
    answer.status === 401 ||
    (answer.status === 400 && at(answer.body, "error") === "invalid_grant") ||
    signedOut(site, answer)
  );
};

/** The token an answer holds, where the description says it is; an empty one is none. */
const tokenIn = (from: TokenAuth["token"], answer: Answer) => {
  const value =
    from.from_header === undefined
      ? at(answer.body, from.field ?? "access_token")
      : answer.headers?.[from.from_header];
  return value === "" ? undefined : value;
};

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
      from.from_header === undefined ? [] : [from.from_header],
      from.code_from
    );
    // Judged like any call: a bot wall, the site's own rate limit, a lapsed grant.
    if (answer.challenged === true && !visitor) {
      return yield* needsPerson(site, account, "captcha");
    }
    yield* limited(site, answer, 2000);
    const value = tokenIn(from, answer);
    if (isForPerson(site, from, answer, value)) {
      // A visitor has no session to lose: a token it may not have is simply not sent.
      if (visitor) {
        return;
      }
      const failure = needsPerson(
        site,
        account,
        answer.endedAt === "consent" ? "consent" : "signed_out"
      );
      if (answer.endedAt !== undefined) {
        fromHost.add(failure);
      }
      return yield* failure;
    }
    if (value === undefined) {
      return yield* new SiteUnavailable({
        reason: tokenless(from, answer),
        site: site.id,
      });
    }
    return value;
  });

/** The tokens a call carries: by header name, and by the dotted field of its JSON body. */
export interface Tokens {
  readonly fields: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
}

/** What a call sent of them, to withhold from its answer. */
export const sentOf = ({ fields, headers }: Tokens): readonly string[] => [
  ...Object.values(fields),
  ...Object.values(headers),
];

/**
 * What the site's pages add from tokens they fetch, for a call to `url`. A cached token is used
 * while it has more than 30 seconds left; otherwise the token endpoint is called.
 */
export const tokensFor = <E, R>(
  site: Site,
  account: string,
  url: URL,
  send: Fetch<E, R>,
  nowMs: number,
  visitor = false
): Effect.Effect<Tokens, E | NeedsPerson | SiteUnavailable | TooFast, R> =>
  Effect.gen(function* tokens() {
    const fields: Record<string, string> = {};
    const headers: Record<string, string> = {};
    for (const auth of apiOf(site, url.origin)?.auth ?? []) {
      const whose = visitor ? "visitor" : "account";
      if (!("token" in auth) || (auth.only ?? whose) !== whose) {
        continue;
      }
      // Keyed by what the token is, not where it sits in the description, and by the site's hosts:
      // a description with other hosts gets none fetched with a session that was not for them.
      const from = auth.token;
      const place =
        auth.in_body === undefined
          ? `header ${auth.header}`
          : `body ${auth.in_body}`;
      const key = `${site.id}/${account}/${place}/${from.method} ${from.origin ?? url.origin}${from.path} ${hostsKey(hostsOf(site))}`;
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
      const sent = `${auth.prefix ?? ""}${value}`;
      if (auth.in_body !== undefined) {
        fields[auth.in_body] = sent;
      } else if (auth.header !== undefined) {
        headers[auth.header] = sent;
      }
    }
    return { fields, headers };
  });

/** `tokensFor` from a page, each fetch a turn, noting on `undo` what a failed one may have spoiled. */
export const tokensFromPage = <E, R>({
  account,
  nowMs,
  saved,
  site,
  snapshot,
  tab,
  take,
  undo,
  url,
  visitor,
}: {
  readonly account: string;
  readonly nowMs: number;
  readonly saved: Saved;
  readonly site: Site;
  /** The tab's session as it is now; undefined when it cannot be read. */
  readonly snapshot: Effect.Effect<Saved | undefined, never, R>;
  readonly tab: Tab;
  /** The account's next turn at the site. */
  readonly take: Effect.Effect<void, E, R>;
  readonly undo: Undo;
  readonly url: URL;
  readonly visitor: boolean;
}) =>
  tokensFor(
    site,
    account,
    url,
    (...asked) =>
      Effect.gen(function* fromTab() {
        // The token before this one came: its answer stays, and so does what the tab does while
        // the turn is waited for.
        undo.failed = false;
        yield* take;
        if (!visitor) {
          undo.before = yield* snapshot;
          undo.failed = true;
        }
        return yield* fromPage(tab, site, saved, nowMs)(...asked);
      }),
    nowMs,
    visitor
  ).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        undo.failed = false;
      })
    )
  );
