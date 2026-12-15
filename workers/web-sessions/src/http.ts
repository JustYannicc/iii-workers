// The cheap path: one of the site's own JSON endpoints called with the session's cookies and no
// page. Redirects are not followed: a site that sends a signed-out caller to its sign-in page
// does it with a redirect, and that is what tells the account needs its person.
import { Effect, Option, Schema } from "effect";
import { fetch as undiciFetch } from "undici";

import { LoopbackAllowed, routeFor, routeThrough } from "./addresses.ts";
import type { Cookie } from "./browser.ts";
import { SiteUnavailable } from "./contracts.ts";
import type { Saved } from "./store.ts";

const JsonText = Schema.fromJsonString(Schema.Json);

/**
 * An answer's text as JSON: after a guard line against JSON hijacking (`)]}'`), as some sites
 * send; null for an empty body. Anything else (an HTML page) is not JSON and none of it is kept.
 */
export const jsonOf = (
  text: string
): { readonly body: Schema.Json; readonly notJson: boolean } => {
  const bare = text.replace(/^\)\]\}'[^\n]*\n?/u, "");
  if (bare.trim() === "") {
    return { body: null, notJson: false };
  }
  return Option.match(Schema.decodeUnknownOption(JsonText)(bare), {
    onNone: () => ({ body: null, notJson: true }),
    onSome: (body) => ({ body, notJson: false }),
  });
};

const bare = (domain: string | undefined) =>
  (domain ?? "").replace(/^\./u, "").toLowerCase();

const sends = (url: URL, nowSec: number) => (c: Cookie) => {
  const d = bare(c.domain);
  const host = url.hostname.toLowerCase();
  const path = c.path ?? "/";
  return (
    (d === "" || d === host || host.endsWith(`.${d}`)) &&
    (url.pathname === path ||
      url.pathname.startsWith(path.endsWith("/") ? path : `${path}/`)) &&
    (c.secure !== true || url.protocol === "https:") &&
    (c.expires === undefined || c.expires === null || c.expires > nowSec)
  );
};

/** A Set-Cookie header's attributes, lower-cased names; the last of each wins, as in a browser. */
const attributesOf = (attrs: readonly string[]): Map<string, string> => {
  const out = new Map<string, string>();
  for (const attr of attrs) {
    const [k = "", ...rest] = attr.split("=");
    out.set(k.trim().toLowerCase(), rest.join("=").trim());
  }
  return out;
};

/** When a cookie runs out, in seconds: Max-Age wins over Expires; undefined for a session cookie. */
const expiryOf = (
  attrs: Map<string, string>,
  nowSec: number
): number | undefined => {
  const maxAge = attrs.get("max-age");
  if (maxAge !== undefined && /^-?\d+$/u.test(maxAge)) {
    return nowSec + Number(maxAge);
  }
  const at = Date.parse(attrs.get("expires") ?? "");
  return Number.isNaN(at) ? undefined : at / 1000;
};

/**
 * One Set-Cookie header as the cookie it sets (RFC 6265 5.2), or undefined when a browser would
 * ignore it: no name, or a Domain that is not the answering host or above it. Expired ones say
 * to delete.
 */
export const parseSetCookie = (
  header: string,
  url: URL,
  nowSec: number
): (Cookie & { gone: boolean }) | undefined => {
  const [pair = "", ...rest] = header.split(";");
  const eq = pair.indexOf("=");
  if (eq <= 0) {
    return undefined;
  }
  const attrs = attributesOf(rest);
  const host = url.hostname.toLowerCase();
  const wanted = bare(attrs.get("domain")).toLowerCase();
  if (wanted !== "" && host !== wanted && !host.endsWith(`.${wanted}`)) {
    return undefined;
  }
  const expires = expiryOf(attrs, nowSec);
  const sameSite = attrs.get("samesite");
  return {
    domain: wanted === "" ? url.hostname : `.${wanted}`,
    expires: expires ?? null,
    gone: expires !== undefined && expires <= nowSec,
    http_only: attrs.has("httponly"),
    name: pair.slice(0, eq).trim(),
    path: (attrs.get("path") ?? "") === "" ? "/" : (attrs.get("path") ?? "/"),
    same_site: sameSite ?? null,
    secure: attrs.has("secure"),
    value: pair.slice(eq + 1).trim(),
  };
};

const key = (c: Cookie) =>
  `${c.name}\u0000${bare(c.domain)}\u0000${c.path ?? "/"}`;

/** The Cookie header a browser would send to this address. */
export const cookieHeader = (
  cookies: readonly Cookie[],
  url: URL,
  nowSec: number
): string =>
  cookies
    .filter(sends(url, nowSec))
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");

/** The cookies after an answer's Set-Cookie headers. */
export const afterSetCookies = (
  cookies: readonly Cookie[],
  headers: readonly string[],
  url: URL,
  nowSec: number
): Cookie[] => {
  const jar = new Map(cookies.map((c) => [key(c), c]));
  for (const header of headers) {
    const parsed = parseSetCookie(header, url, nowSec);
    if (parsed === undefined) {
      continue;
    }
    const { gone, ...set } = parsed;
    if (gone) {
      jar.delete(key(set));
    } else {
      jar.set(key(set), set);
    }
  }
  return [...jar.values()];
};

/** An answer's body, or SiteUnavailable when the connection breaks while it is read. */
const readBody = <A>(site: string, read: () => Promise<A>) =>
  Effect.tryPromise({
    catch: () =>
      new SiteUnavailable({
        reason: "the answer broke off while it was read",
        site,
      }),
    try: read,
  });

/**
 * A body's bytes, read as they arrive and given up on as soon as there are more than `limit`:
 * a missing or wrong Content-Length cannot make the worker hold a file it would refuse.
 */
const upTo = async (
  response: { readonly body: ReadableStream<Uint8Array> | null },
  limit: number
): Promise<Buffer | undefined> => {
  const reader: ReadableStreamDefaultReader<Uint8Array> | undefined =
    response.body?.getReader();
  if (reader === undefined) {
    return Buffer.alloc(0);
  }
  const chunks: Uint8Array[] = [];
  // One chunk after another: each read waits for the one before it.
  const next = async (size: number): Promise<Buffer | undefined> => {
    const { done, value } = await reader.read();
    if (done) {
      return Buffer.concat(chunks);
    }
    const total = size + value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
    return await next(total);
  };
  return await next(0);
};

/** The only part of a bridge response that leaves the guarded HTTP client. */
export interface HandOverAnswer {
  readonly body: Schema.Json;
  readonly notJson: boolean;
  readonly status: number;
  readonly tooLarge: boolean;
}

/** Sends the selected cookies to a bridge without following redirects or exposing its body. */
export const postHandOver = (
  site: string,
  url: URL,
  bearer: string,
  cookies: Readonly<Record<string, string>>,
  allowListedLoopback: boolean
) =>
  Effect.gen(function* post() {
    const route = routeFor(url, allowListedLoopback);
    if ("refused" in route) {
      return yield* new SiteUnavailable({
        reason: `the bridge is on ${route.refused}`,
        site,
      });
    }
    const response = yield* Effect.tryPromise({
      catch: () =>
        new SiteUnavailable({
          reason: "the bridge could not be reached",
          site,
        }),
      try: async (signal) =>
        await undiciFetch(url, {
          body: JSON.stringify(cookies),
          dispatcher: route.dispatcher,
          headers: {
            authorization: `Bearer ${bearer}`,
            "content-type": "application/json",
          },
          method: "POST",
          redirect: "manual",
          signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        }),
    });
    const bytes = yield* readBody(
      site,
      async () => await upTo(response, 64 * 1024)
    );
    if (bytes === undefined) {
      return {
        body: null,
        notJson: true,
        status: response.status,
        tooLarge: true,
      } satisfies HandOverAnswer;
    }
    const parsed = jsonOf(bytes.toString("utf-8"));
    return {
      body: parsed.body,
      notJson: parsed.notJson,
      status: response.status,
      tooLarge: false,
    } satisfies HandOverAnswer;
  });

/** How a request to `url` leaves: from the engine, or through a route's proxy; or why it may not. */
const dispatcherFor = (url: URL, proxy: string | undefined) =>
  Effect.gen(function* dispatcher() {
    const loopback = yield* LoopbackAllowed;
    return proxy === undefined
      ? routeFor(url, loopback)
      : yield* Effect.promise(
          async () => await routeThrough(url, proxy, loopback)
        );
  });

/**
 * A file a site's answer redirected to on another host (a storage bucket, a CDN), fetched the
 * way a browser follows a signed link: https only, with no cookie and no header of the site.
 */
export const plainDownload = (
  site: string,
  url: URL,
  limit: number,
  proxy?: string
) =>
  Effect.gen(function* follow() {
    if (url.protocol !== "https:") {
      return yield* new SiteUnavailable({
        reason: "the file is not on https",
        site,
      });
    }
    const route = yield* dispatcherFor(url, proxy);
    if ("refused" in route) {
      return yield* new SiteUnavailable({
        reason: `the file is on ${route.refused}`,
        site,
      });
    }
    const response = yield* Effect.tryPromise({
      catch: () =>
        new SiteUnavailable({
          reason: "the file's host could not be reached",
          site,
        }),
      try: async (signal) =>
        // Through the public-only agent (the address checked as it is dialled), or the route's proxy.
        await undiciFetch(url, {
          dispatcher: route.dispatcher,
          redirect: "manual",
          signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        }),
    });
    const bytes = yield* readBody(
      site,
      async () => await upTo(response, limit)
    );
    const contentType = response.headers.get("content-type");
    return {
      bytes,
      status: response.status,
      ...(contentType === null ? {} : { contentType }),
    };
  });

/** What a call reads back: JSON (or text), or the bytes as base64. */
export type Kind = "json" | "bytes";

/** Calls the endpoint as the session; answers its status, its body and the session after it. */
export const callAsSession = (
  site: string,
  saved: Saved,
  method: string,
  url: URL,
  body: unknown,
  options: {
    readonly headers?: Readonly<Record<string, string>>;
    readonly kind?: Kind;
    readonly limit?: number;
    readonly want?: readonly string[];
    /** The egress route's HTTP proxy the request leaves through; the engine's network when absent. */
    readonly proxy?: string | undefined;
  } = {}
) =>
  Effect.gen(function* request() {
    const headers = options.headers ?? {};
    const kind = options.kind ?? "json";
    const limit = options.limit ?? Number.POSITIVE_INFINITY;
    const nowSec = Date.now() / 1000;
    const cookie = cookieHeader(saved.cookies, url, nowSec);
    // The same guard as stock `web`: every address checked as it is dialled, or before a proxy.
    const route = yield* dispatcherFor(url, options.proxy);
    if ("refused" in route) {
      return yield* new SiteUnavailable({
        reason: `the site is on ${route.refused}`,
        site,
      });
    }
    const response = yield* Effect.tryPromise({
      catch: (cause) =>
        new SiteUnavailable({
          reason: cause instanceof Error ? cause.message : "the request failed",
          site,
        }),
      try: async (signal) =>
        await undiciFetch(url, {
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          dispatcher: route.dispatcher,
          headers: {
            ...headers,
            accept: "application/json",
            ...(body === undefined
              ? {}
              : { "content-type": "application/json" }),
            ...(cookie === "" ? {} : { cookie }),
          },
          method,
          redirect: "manual",
          // A site that never answers fails the call instead of holding it.
          signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        }),
    });
    const declared = Number(response.headers.get("content-length") ?? "0");
    const tooLarge = kind === "bytes" && declared > limit;
    let parsed: Schema.Json = null;
    let notJson = false;
    if (kind === "bytes" && !tooLarge) {
      const bytes = yield* readBody(
        site,
        async () => await upTo(response, limit)
      );
      parsed = bytes === undefined ? null : bytes.toString("base64");
    } else if (kind === "json") {
      const text = yield* readBody(site, async () => await response.text());
      ({ body: parsed, notJson } = jsonOf(text));
    }
    const cookies = afterSetCookies(
      saved.cookies,
      response.headers.getSetCookie(),
      url,
      nowSec
    );
    const retryAfter = response.headers.get("retry-after");
    const location = response.headers.get("location");
    const contentType = response.headers.get("content-type");
    return {
      body: parsed,
      challenged: response.headers.get("cf-mitigated") === "challenge",
      headers: Object.fromEntries(
        (options.want ?? []).flatMap((name) => {
          const value = response.headers.get(name);
          return value === null ? [] : [[name, value]];
        })
      ),
      ...(location === null ? {} : { location: new URL(location, url).href }),
      tooLarge: tooLarge || (kind === "bytes" && parsed === null),
      ...(notJson ? { notJson } : {}),
      ...(retryAfter === null ? {} : { retryAfter }),
      ...(contentType === null ? {} : { contentType }),
      saved: { ...saved, cookies } satisfies Saved,
      status: response.status,
    };
  });
