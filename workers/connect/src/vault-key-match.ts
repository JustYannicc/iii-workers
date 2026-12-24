// Which service a key in the person's vault is for, by what the item itself says: its websites, or,
// when it has none, its title. An agent names the item and the service, so this is what keeps a key
// from being sent to a service it was never for.
import { getDomain } from "tldts";

import { suiteName, suiteOf } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { destinationsOf } from "./key-bindings.ts";
import { atSite } from "./sites.ts";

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

/** The domain someone registered; an address without one (this machine) stands for itself. */
const siteName = (url: URL) =>
  getDomain(url.hostname, { allowPrivateDomains: true }) ?? url.host;

/** The sites a service with one address for everybody is known by. */
const sitesOf = (service: Service): ReadonlySet<string> =>
  new Set(
    [
      ...destinationsOf(service),
      service.vendor_site,
      service.connecting?.key_from?.url,
    ].flatMap((address) => {
      const url = address === undefined ? undefined : addressOf(address);
      return url === undefined ? [] : [siteName(url)];
    })
  );

const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "")
    .join(" ");
const holds = (text: string, phrase: string) =>
  phrase !== "" && ` ${text} `.includes(` ${phrase} `);

/**
 * The suites a title names, by a service's or a suite's whole name: only the longest where one name
 * is part of another ("Google Maps", not "Google" as well).
 */
const suitesNamed = (title: string, known: readonly Service[]) => {
  const text = wordsOf(title);
  const named = known.flatMap((service) =>
    [service.name, suiteName(service)].flatMap((name) => {
      const phrase = wordsOf(name);
      return holds(text, phrase) ? [{ phrase, suite: suiteOf(service) }] : [];
    })
  );
  return new Set(
    named.flatMap(({ phrase, suite }) =>
      named.some(
        (other) => other.phrase !== phrase && holds(other.phrase, phrase)
      )
        ? []
        : [suite]
    )
  );
};

/**
 * Whether the item says it is for this service. A service at each account's own address takes only
 * an item that names that very host, since the caller gives the address. Any other takes one with a
 * website of its own; an item without websites counts by its title, when that names it alone.
 */
export const isFor = (
  key: VaultKey,
  service: Service,
  known: readonly Service[],
  site?: string
): boolean => {
  const websites = key.websites.flatMap((written) => addressOf(written) ?? []);
  if (service.site !== undefined) {
    const hosts = new Set(websites.map(({ host }) => host));
    return (
      site !== undefined &&
      destinationsOf(atSite(service, site)).every((origin) =>
        hosts.has(new URL(origin).host)
      )
    );
  }
  // One that cannot be read is still a website: the title does not speak for the item then.
  if (key.websites.length > 0) {
    const sites = sitesOf(service);
    return websites.some((website) => sites.has(siteName(website)));
  }
  const named = suitesNamed(key.title, known);
  return named.size === 1 && named.has(suiteOf(service));
};

/** Whether every word asked for is in the item's title or one of its websites. */
export const answersTo = (key: VaultKey, query: string): boolean => {
  const text = [key.title, ...key.websites].join(" ").toLowerCase();
  const words = wordsOf(query).split(" ");
  return words.every((word) => word !== "" && text.includes(word));
};
