// What a site hands out that works as a credential: an access token in a JSON answer, a CSRF
// token, a JWT anywhere in a text, a magic link's token. withhold.ts blanks what the session
// already holds; this blanks what the site mints, by pattern and best effort, so a service worker
// is not handed a credential it could use to call the site directly, past the host binding, the
// pace and the guard (the README's "What this does not protect against" says what passes).
import type { Schema } from "effect";

export const WITHHELD = "[withheld]";

/** A key's words: `accessToken`, `access_token` and `access-token` are `access token`. */
const wordsOf = (key: string): string[] =>
  key
    .replaceAll(/(?<lower>[a-z0-9])(?<upper>[A-Z])/gu, "$<lower> $<upper>")
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((w) => w !== "");

/** Words that make a key a credential, whatever its value. */
const ALWAYS = new Set([
  "apikey",
  "authorization",
  "bearer",
  "cookie",
  "cookies",
  "credential",
  "credentials",
  "csrf",
  "jwt",
  "otp",
  "passcode",
  "passwd",
  "password",
  "pwd",
  "secret",
  "secrets",
  "sessionid",
  "sid",
  "signature",
  "token",
  "tokens",
  "xsrf",
]);

/** Words that make a key a credential when its value reads like one. */
const WHEN_OPAQUE = new Set([
  "access",
  "auth",
  "key",
  "magic",
  "private",
  "refresh",
  "session",
]);

/** Words that say a "token" is something else: a page cursor, a type, a lifetime, a count. */
const NOT_CREDENTIAL = new Set([
  "continuation",
  "count",
  "cursor",
  "expires",
  "expiry",
  "length",
  "more",
  "next",
  "page",
  "pagination",
  "previous",
  "prev",
  "type",
]);

/** Whether a string reads like an opaque credential: long, no space, letters and digits. */
const opaque = (value: string): boolean =>
  value.length >= 12 &&
  !/\s/u.test(value) &&
  /\d/u.test(value) &&
  /[A-Za-z]/u.test(value);

const isCredentialKey = (key: string, value: unknown): boolean => {
  const words = wordsOf(key);
  if (words.some((w) => NOT_CREDENTIAL.has(w))) {
    return false;
  }
  if (words.some((w) => ALWAYS.has(w))) {
    return value !== null && typeof value !== "boolean";
  }
  return (
    words.some((w) => WHEN_OPAQUE.has(w)) &&
    typeof value === "string" &&
    opaque(value)
  );
};

/** Query and fragment parameters that carry a credential in a link. */
export const isCredentialParam = (name: string): boolean => {
  const words = wordsOf(name);
  return (
    !words.some((w) => NOT_CREDENTIAL.has(w)) &&
    words.some(
      (w) =>
        ALWAYS.has(w) ||
        WHEN_OPAQUE.has(w) ||
        ["code", "sig", "ticket", "nonce"].includes(w)
    )
  );
};

const JWT = /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/gu;
const SCHEMED = /\b(?<scheme>Bearer|Basic|Token)\s+[\w.~+/=-]{8,}/giu;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;

const WORD = /^(?:[a-z]{1,16}|\d{1,4})$/u;

/**
 * A title in a link, such as `dimension-20-the-complete-series`: three or more parts, each a word or
 * a short number, with no more digits in all than a few numbers of a title have.
 */
const isTitle = (segment: string) => {
  const parts = segment.split("-");
  return (
    parts.length > 2 &&
    parts.every((part) => WORD.test(part)) &&
    segment.replaceAll(/\D/gu, "").length <= 8
  );
};

/** A link with its credential parameters and its long opaque path segments blanked. */
const cleanLink = (text: string): string => {
  const absolute = /^https?:\/\//iu.test(text);
  if (!absolute && !text.startsWith("/")) {
    return text;
  }
  let url: URL;
  try {
    url = new URL(text, "https://example.com");
  } catch {
    return text;
  }
  let changed = false;
  for (const [name] of url.searchParams) {
    if (isCredentialParam(name)) {
      url.searchParams.set(name, WITHHELD);
      changed = true;
    }
  }
  if (url.hash.includes("=")) {
    const fragment = new URLSearchParams(url.hash.slice(1));
    for (const [name] of fragment) {
      if (isCredentialParam(name)) {
        fragment.set(name, WITHHELD);
        changed = true;
      }
    }
    url.hash = fragment.toString();
  }
  const segments = url.pathname.split("/").map((segment) => {
    if (
      segment.length >= 32 &&
      opaque(segment) &&
      !UUID.test(segment) &&
      !isTitle(segment)
    ) {
      changed = true;
      return WITHHELD;
    }
    return segment;
  });
  url.pathname = segments.join("/");
  if (!changed) {
    return text;
  }
  return absolute ? url.href : `${url.pathname}${url.search}${url.hash}`;
};

const cleanText = (text: string): string =>
  cleanLink(
    text
      .replaceAll(JWT, WITHHELD)
      .replaceAll(SCHEMED, (_all, scheme: string) => `${scheme} ${WITHHELD}`)
  );

/**
 * A value with every credential the site handed out blanked: values under credential keys
 * (`token`, `secret`, `password`, `csrf`, `apiKey`, `authorization` and their kin; `session`,
 * `key` or `auth` when the value reads like a token; never a page cursor), JWTs and
 * `Bearer …` anywhere in a text, and credential parameters and long opaque path segments in
 * links.
 */
export const withholdMinted = (value: Schema.Json): Schema.Json => {
  if (typeof value === "string") {
    return cleanText(value);
  }
  if (Array.isArray(value)) {
    return value.map(withholdMinted);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        isCredentialKey(k, v) ? WITHHELD : withholdMinted(v),
      ])
    );
  }
  return value;
};
