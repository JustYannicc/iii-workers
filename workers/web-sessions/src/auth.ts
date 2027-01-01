// The headers the site's own pages send with a JSON call, derived from the saved session at the
// moment of the call: a cookie's value, a token kept in localStorage, or Google's SAPISIDHASH.
// They go into the request and nowhere else.
import { createHash } from "node:crypto";

import { Option, Schema } from "effect";

import type { Api, Auth, Site } from "./site-shape.ts";
import type { Saved } from "./store.ts";

const bare = (domain: string | undefined) => (domain ?? "").replace(/^\./u, "");

const cookieFor = (saved: Saved, url: URL, name: string): string | undefined =>
  saved.cookies.find((c) => {
    const d = bare(c.domain);
    return (
      c.name === name && (d === url.hostname || url.hostname.endsWith(`.${d}`))
    );
  })?.value;

/** The key a step of a path names: itself, or for `*` the only one of `keys`, where there is only one. */
const keyOf = (step: string, keys: readonly string[]): string | undefined => {
  if (step !== "*") {
    return step;
  }
  const [only, ...others] = keys;
  return others.length === 0 ? only : undefined;
};

/** What a stored value holds, or its field at a dotted path, where `*` stands for an only key. */
export const fieldOf = (
  value: string,
  field: string | undefined
): string | undefined => {
  if (field === undefined) {
    return value;
  }
  let current: unknown;
  try {
    current = JSON.parse(value);
  } catch {
    return undefined;
  }
  for (const step of field.split(".")) {
    if (current === null || typeof current !== "object") {
      return undefined;
    }
    const key = keyOf(step, Object.keys(current));
    if (key === undefined || !(key in current)) {
      return undefined;
    }
    current = Reflect.get(current, key) as unknown;
  }
  return typeof current === "string" ? current : undefined;
};

/** The entries of the pages' storage the site's headers come from, by name. */
export const storageKeys = (site: Site): readonly string[] =>
  (site.apis ?? []).flatMap((api) =>
    (api.auth ?? []).flatMap((auth) =>
      "storage" in auth ? [auth.storage] : []
    )
  );

/** Whether a session holds a value for a header the site's pages take from their storage. */
export const holdsKey = (
  saved: Saved,
  key: Extract<Auth, { storage: string }>
): boolean => {
  const store = key.area === "session" ? saved.session_storage : saved.storage;
  const value = fieldOf(store?.[key.origin]?.[key.storage] ?? "", key.field);
  return value !== undefined && value !== "";
};

/** Google's SAPISIDHASH: SHA-1 of "<seconds> <SAPISID> <origin>", sent with the seconds. */
export const sapisidhash = (
  sapisid: string,
  origin: string,
  nowMs: number
): string => {
  const seconds = Math.floor(nowMs / 1000);
  const hash = createHash("sha1")
    .update(`${seconds} ${sapisid} ${origin}`)
    .digest("hex");
  return `SAPISIDHASH ${seconds}_${hash}`;
};

const derive = (
  auth: Auth,
  site: Site,
  saved: Saved,
  url: URL,
  nowMs: number
): readonly (readonly [string, string])[] => {
  const home = site.origins[0] ?? url.origin;
  if ("token" in auth) {
    // Fetched at call time by tokens.ts, never derived from what is stored.
    return [];
  }
  if ("scheme" in auth) {
    const sapisid =
      cookieFor(saved, url, "SAPISID") ??
      cookieFor(saved, url, "__Secure-3PAPISID");
    return sapisid === undefined
      ? []
      : [
          ["authorization", sapisidhash(sapisid, home, nowMs)],
          ["x-origin", home],
        ];
  }
  const raw =
    "cookie" in auth
      ? cookieFor(saved, url, auth.cookie)
      : fieldOf(
          (auth.area === "session" ? saved.session_storage : saved.storage)?.[
            auth.origin
          ]?.[auth.storage] ?? "",
          auth.field
        );
  return raw === undefined || raw === ""
    ? []
    : [[auth.header, `${auth.prefix ?? ""}${raw}`]];
};

/** Where an origin is described among the site's APIs. */
export const apiOf = (site: Site, origin: string): Api | undefined =>
  site.apis?.find((a) => a.origin === origin);

/**
 * The headers for one JSON call: the API's fixed headers, its derived credentials, and the
 * Origin and Referer a browser sends when the page's origin calls another host.
 */
export const headersFor = (
  site: Site,
  saved: Saved,
  url: URL,
  nowMs: number
): Record<string, string> => {
  const api = apiOf(site, url.origin);
  const home = site.origins[0] ?? url.origin;
  const derived = (api?.auth ?? []).flatMap((auth) =>
    derive(auth, site, saved, url, nowMs)
  );
  return {
    ...(url.origin === home ? {} : { origin: home, referer: `${home}/` }),
    ...api?.headers,
    ...Object.fromEntries(derived),
  };
};

/** The one claim read from a token: when it runs out. */
const Claims = Schema.fromJsonString(Schema.Struct({ exp: Schema.Finite }));

/** A JWT's expiry in milliseconds, when the value is one and says. */
export const jwtExpiry = (value: string): number | undefined => {
  const [, payload] = value.replace(/^[A-Za-z]+ /u, "").split(".");
  if (payload === undefined) {
    return undefined;
  }
  const claims = Option.getOrUndefined(
    Schema.decodeUnknownOption(Claims)(
      Buffer.from(payload, "base64url").toString("utf-8")
    )
  );
  return claims === undefined ? undefined : claims.exp * 1000;
};

/**
 * When the first credential the site's APIs take runs out, read from the credential itself
 * (a JWT's `exp`); undefined when none says.
 */
export const freshUntil = (site: Site, saved: Saved): number | undefined => {
  const expiries = (site.apis ?? []).flatMap((api) =>
    (api.auth ?? []).flatMap((auth) =>
      derive(auth, site, saved, new URL(api.origin), Date.now())
        .map(([, value]) => jwtExpiry(value))
        .filter((ms): ms is number => ms !== undefined)
    )
  );
  return expiries.length === 0 ? undefined : Math.min(...expiries);
};
