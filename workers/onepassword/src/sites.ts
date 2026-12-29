// On which pages an item's login may be offered and typed: the item's websites against the page's
// origin, the way 1Password's own "autofill behaviour" of each website says. Through a Connect
// server that setting cannot be read: every website then counts for its own host alone, with or
// without `www.`.
import { getDomain } from "tldts";

/**
 * How far a website of an item reaches: that very host, its whole site, nowhere, or what its setting
 * says is not known.
 */
export type Reach = "exact" | "never" | "site" | "unsaid";

export interface Website {
  readonly reach: Reach;
  /** As the item holds it: an address, or a bare host. */
  readonly url: string;
}

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/u;
const isWeb = ({ protocol }: URL) =>
  protocol === "https:" || protocol === "http:";

/** An item's website as an address; a bare host is one over https. */
const addressOf = (written: string): URL | undefined => {
  const text = written.trim();
  const url = URL.parse(
    /^[a-z][a-z0-9+.-]*:\/\//iu.test(text) ? text : `https://${text}`
  );
  return url !== null && isWeb(url) && url.hostname !== "" ? url : undefined;
};

/**
 * The page a login may be typed into, from the origin the browser reports: https, or http on this
 * machine itself. Undefined for any other origin, for what is more or less than an origin, and for
 * a host with a trailing dot: the same site under a name no item is saved for.
 */
export const pageAt = (origin: string): URL | undefined => {
  const url = URL.parse(origin);
  if (url === null || url.origin !== origin || url.hostname.endsWith(".")) {
    return undefined;
  }
  const safe =
    url.protocol === "https:" ||
    (url.protocol === "http:" && LOOPBACK.test(url.hostname));
  return safe ? url : undefined;
};

/** The domain someone registered, by the Public Suffix List, or a host's own part of a shared one. */
const registered = ({ hostname }: URL) =>
  getDomain(hostname, { allowPrivateDomains: true });

const bare = (host: string) => host.replace(/^www\./u, "");

/**
 * Two hosts that differ by a leading `www.` alone, under one registered domain: `www.github.io` is
 * somebody's page, not the front of `github.io`.
 */
const sameButWww = (site: URL, page: URL) => {
  const domain = registered(page);
  return (
    domain !== null &&
    domain === registered(site) &&
    bare(site.host) === bare(page.host)
  );
};

/** The item's website is the page's own address: the same host and port. */
const names = ({ reach, url }: Website, page: URL) => {
  const site = addressOf(url);
  return (
    site !== undefined &&
    (site.host === page.host ||
      (reach === "unsaid" && sameButWww(site, page))) &&
    // A page over http is this machine's own: only an item saved for http there names it.
    (page.protocol === "https:" || site.protocol === "http:")
  );
};

/** The person keeps the item off this host: on every port of it, not only the one written. */
const keepsOff = ({ reach, url }: Website, page: URL) =>
  reach === "never" && addressOf(url)?.hostname === page.hostname;

/** The item's website reaches the page's whole site, and the page is another host of it. */
const includes = ({ reach, url }: Website, page: URL) => {
  const site = addressOf(url);
  const domain = registered(page);
  return (
    reach === "site" &&
    page.protocol === "https:" &&
    domain !== null &&
    site !== undefined &&
    registered(site) === domain &&
    site.port === page.port
  );
};

/**
 * Whether an item with these websites may be used on `page`. One set to `never` keeps the item off
 * its own host, whatever a wider one beside it says.
 */
export const reaches = (websites: readonly Website[], page: URL): boolean =>
  !websites.some((website) => keepsOff(website, page)) &&
  websites.some((website) => names(website, page) || includes(website, page));
