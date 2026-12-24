// Which service a key in the person's vault is for, by what the item itself says: its websites, or,
// when it has none, its title. An agent names the item and the service, so this is what keeps a key
// from being sent to a service it was never for. In doubt it is for none.
import { getDomain } from "tldts";

import { suiteName, suiteOf } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { destinationsOf } from "./key-bindings.ts";
import { addressesOf, atSite } from "./sites.ts";

/** What an item says of itself. */
export interface VaultKey {
  readonly title: string;
  readonly websites: readonly string[];
}

const addressOf = (written: string): URL | undefined => {
  const text = written.trim();
  const url = URL.parse(
    /^[a-z][a-z0-9+.-]*:\/\//iu.test(text) ? text : `https://${text}`
  );
  return url !== null && /^https?:$/u.test(url.protocol) && url.hostname !== ""
    ? url
    : undefined;
};

const addressesIn = (written: readonly (string | undefined)[]) =>
  written.flatMap((each) =>
    each === undefined ? [] : (addressOf(each) ?? [])
  );

/** Domains many products of one company answer on, each at a host of its own. */
const SHARED_DOMAINS: ReadonlySet<string> = new Set([
  "amazonaws.com",
  "google.com",
  "googleapis.com",
]);

/**
 * The part of an address that says whose it is: the domain someone registered. On a domain many
 * products share, and for an address without one (this machine), only the host itself does.
 */
const ownerOf = (url: URL) => {
  const domain = getDomain(url.hostname, { allowPrivateDomains: true });
  return domain === null || SHARED_DOMAINS.has(domain) ? url.host : domain;
};

/** A page about the service rather than its API can be anyone's domain: its host alone counts. */
const pageHost = ({ host }: URL) => host.replace(/^www\./u, "");

const namesService = (websites: readonly URL[], service: Service) => {
  const owners = new Set(addressesIn(destinationsOf(service)).map(ownerOf));
  const pages = new Set(
    addressesIn([service.vendor_site, service.connecting?.key_from?.url]).map(
      pageHost
    )
  );
  return websites.some(
    (website) => owners.has(ownerOf(website)) || pages.has(pageHost(website))
  );
};

/** Words that say what an item is, never whose. */
const PLAIN_WORDS: ReadonlySet<string> = new Set([
  "a",
  "access",
  "account",
  "api",
  "auth",
  "credential",
  "credentials",
  "for",
  "key",
  "keys",
  "my",
  "personal",
  "secret",
  "the",
  "token",
  "tokens",
]);

const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
const tellingWords = (text: string) =>
  wordsOf(text).filter((word) => !PLAIN_WORDS.has(word));
/** The name a text is, however it is spaced: `SimpleLogin` and `Simple Login API key` alike. */
const nameIn = (text: string) => tellingWords(text).join("");

/** Whether a service is connected with a key at all, so an item could hold it. */
export const connectsByKey = ({ auth }: Pick<Service, "auth">) =>
  auth.type === "api_key" || auth.type === "client_credentials";

/**
 * The suites a title is the name of: nothing may be left of it but a service's name, its suite's,
 * or its id (`Luma API key` for luma-api). Only services with a key count: an item holds one.
 * One more word can be another company ("Cloudflare token for Vercel"), which connect cannot know.
 */
const suitesNamed = (title: string, known: readonly Service[]) => {
  const said = nameIn(title);
  return new Set(
    said === ""
      ? []
      : known
          .filter(connectsByKey)
          .flatMap((service) =>
            [service.name, suiteName(service), service.id].some(
              (name) => nameIn(name) === said
            )
              ? [suiteOf(service)]
              : []
          )
  );
};

/** The hosts of a service's addresses that differ by account, for this one, its token's included. */
const ownHosts = (service: Service, site: string) => {
  const filled = addressesOf(atSite(service, site));
  return addressesOf(service).flatMap((address, index) =>
    address.includes("{site}") ? [addressOf(filled[index] ?? "")?.host] : []
  );
};

/**
 * Whether the item says it is for this service. A service at each account's own address takes only
 * an item that names that very host, since the caller gives the address. Any other takes one with a
 * website of its own; an item without websites counts when its title is the service's name.
 */
export const isFor = (
  key: VaultKey,
  service: Service,
  known: readonly Service[],
  site?: string
): boolean => {
  const websites = addressesIn(key.websites);
  if (service.site !== undefined) {
    const named = new Set<string | undefined>(websites.map(({ host }) => host));
    const own = site === undefined ? [] : ownHosts(service, site);
    return (
      own.length > 0 &&
      own.every((host) => host !== undefined && named.has(host))
    );
  }
  // One that cannot be read is still a website: the title does not speak for the item then.
  if (key.websites.length > 0) {
    return namesService(websites, service);
  }
  const suites = suitesNamed(key.title, known);
  return suites.size === 1 && suites.has(suiteOf(service));
};

/**
 * Whether every word asked for is in the item's title or the host of one of its websites, spaced
 * as it may be. Words such as `API key for` ask for nothing, unless there are no others. The rest of
 * an address may hold a secret, which a search must not help to guess.
 */
export const answersTo = (key: VaultKey, query: string): boolean => {
  const text = [
    key.title.toLowerCase(),
    wordsOf(key.title).join(""),
    ...addressesIn(key.websites).map(({ hostname }) => hostname),
  ].join(" ");
  const all = wordsOf(query);
  const telling = tellingWords(query);
  const words = telling.length > 0 ? telling : all;
  return (
    words.length > 0 &&
    (words.every((word) => text.includes(word)) ||
      text.includes(words.join("")))
  );
};
