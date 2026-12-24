// Who may read a feed. Each feed (the library's, and each book's) has its own token, minted by
// this worker when a person asks (audiobook-feed::feeds::mint), shown to them once, and kept only
// as its SHA-256 in iii's state worker. A token opens its feed and nothing wider; revoking one
// (audiobook-feed::feeds::revoke) closes that feed alone. No secret is configured or read.
//
// A podcast app gives a feed's token as the password of HTTP Basic authentication, with any
// username, where it asks for one when adding a feed by address (AntennaPod, Podcast Addict and
// Apple Podcasts do): then it is in no address. Otherwise as `?key=` in the feed's address.
//
// Either way the feed's own token never goes onto its audio, cover and chapters addresses. Each of
// those carries a token for that one file instead, derived from the feed token's stored hash, so a
// file address that leaks opens that file and nothing else, and the feed token stays in the one
// place the person put it. A file route also takes the feed's token as a Basic password, for an
// app that sends it with every request.
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

import { isPrivateAddress } from "address-guard";

/** The library feed's name among the feeds; a book's is its ASIN. */
export const LIBRARY = "library";

const digest = (text: string) => createHash("sha256").update(text).digest();

/**
 * Whether `given` is `expected`, in time that depends neither on where they differ nor on either
 * one's length: both are hashed first, and the digests compared whole.
 */
export const same = (given: string, expected: string) =>
  timingSafeEqual(digest(given), digest(expected));

/** A new token: 32 random bytes, URL-safe. */
export const mintToken = () => randomBytes(32).toString("base64url");

/** What is kept of a token: its SHA-256, hex. */
export const hashOf = (token: string) => digest(token).toString("hex");

/** Whether `token` is the one whose hash was kept. */
export const matches = (token: string | undefined, kept: string | undefined) =>
  token !== undefined && kept !== undefined && same(hashOf(token), kept);

/** The token for one file of a feed: derived from the feed token's kept hash and the file's path. */
export const fileToken = (kept: string, feed: string, path: string) =>
  createHmac("sha256", kept)
    .update(`audiobook-feed:${feed}:${path}`)
    .digest("base64url")
    .slice(0, 32);

export interface Presented {
  readonly key: string | undefined;
  readonly via: "basic" | "query" | "none";
}

/** The token a request carries: a Basic password, else `?key=`. */
export const presented = (
  headers: Readonly<Record<string, string | undefined>>,
  url: URL
): Presented => {
  const authorization = headers.authorization ?? "";
  // The scheme's name is case-insensitive (RFC 9110).
  const basic = /^basic\s+(?<encoded>[A-Za-z0-9+/=]+)$/iu.exec(authorization)
    ?.groups?.encoded;
  if (basic !== undefined) {
    const decoded = Buffer.from(basic, "base64").toString("utf-8");
    const colon = decoded.indexOf(":");
    return {
      key: colon === -1 ? decoded : decoded.slice(colon + 1),
      via: "basic",
    };
  }
  const query = url.searchParams.get("key");
  return query === null || query === ""
    ? { key: undefined, via: "none" }
    : { key: query, via: "query" };
};

const PRIVATE_SUFFIXES = [
  ".ts.net",
  ".local",
  ".internal",
  ".home.arpa",
  ".lan",
];

/**
 * An IPv6 address only a private network reaches: unique-local (the fc and fd prefixes, Tailscale's among
 * them), link-local (fe80::/10) or this machine. Everything else counts as public, the forms that
 * wrap an IPv4 address included, whatever address they wrap.
 */
const privateIpv6 = (address: string) =>
  address === "::1" ||
  /^f[cd][0-9a-f]{2}:/u.test(address) ||
  /^fe[89ab][0-9a-f]:/u.test(address);

/**
 * Names of the operator's own domain that lead into the private network, comma separated in the
 * worker's environment: nothing in such a name shows where it leads. Not a setting, since any caller
 * of configuration::set could then open the feeds at a public name.
 */
export const namedPrivate = (
  names: string | undefined = process.env.AUDIOBOOK_FEED_PRIVATE_NAMES
): readonly string[] =>
  (names ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name !== "");

/**
 * Whether a host name is one a private network reaches: a tailnet name, a local name, a private
 * or tailnet address, this machine, or a name the operator named (`named`). Any other public name or
 * address is never one. A tailnet name made public with Tailscale Funnel still ends in .ts.net: never
 * Funnel the engine's http port.
 */
export const isPrivateHost = (
  host: string,
  named: readonly string[] = namedPrivate()
) => {
  let name: string;
  try {
    // The URL parser splits a port off and unwraps an IPv6 address, as a browser would.
    name = new URL(`http://${host}`).hostname
      .toLowerCase()
      .replaceAll(/^\[|\]$/gu, "");
  } catch {
    return false;
  }
  if (name === "localhost" || name.endsWith(".localhost")) {
    return true;
  }
  if (name.includes(":")) {
    return privateIpv6(name);
  }
  if (/^[\d.]+$/u.test(name)) {
    return isPrivateAddress(name);
  }
  return (
    named.includes(name) ||
    PRIVATE_SUFFIXES.some((suffix) => name.endsWith(suffix))
  );
};
