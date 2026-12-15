// oxlint-disable promise/prefer-await-to-callbacks, node/callback-return -- undici's connect.lookup takes Node's callback-style dns.lookup
// Which addresses a followed download may reach: the public internet only. The check runs in the
// connection's own name lookup, so the address checked is the address connected to, and a name
// that answers a public address first and a private one next (DNS rebinding) cannot slip through.
import { lookup as dnsLookup } from "node:dns";
import { lookup as dnsLookupAll } from "node:dns/promises";
import { isIP } from "node:net";
import type { LookupFunction } from "node:net";

import { Context } from "effect";
import { Agent, ProxyAgent } from "undici";

const privateV4 = (address: string): boolean => {
  const [a = 0, b = 0] = address.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
};

const hex = (hi: number, lo: number) => (hi * 256 + lo).toString(16);

/** An IPv6 address as eight 16-bit groups, an embedded dotted IPv4 tail included. */
const groups = (address: string): number[] | undefined => {
  let text = address.toLowerCase().split("%")[0] ?? "";
  const dotted = /(?<tail>\d+\.\d+\.\d+\.\d+)$/u.exec(text);
  if (dotted?.groups?.tail !== undefined) {
    const [a = 0, b = 0, c = 0, d = 0] = dotted.groups.tail
      .split(".")
      .map(Number);
    text = `${text.slice(0, dotted.index)}${hex(a, b)}:${hex(c, d)}`;
  }
  const [head = "", tail] = text.split("::");
  const left = head === "" ? [] : head.split(":");
  const right = tail === undefined || tail === "" ? [] : tail.split(":");
  const fill =
    tail === undefined
      ? []
      : Array.from({ length: 8 - left.length - right.length }, () => "0");
  const all = [...left, ...fill, ...right].map((g) => Number.parseInt(g, 16));
  return all.length === 8 &&
    all.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xff_ff)
    ? all
    : undefined;
};

/** The dotted IPv4 address two 16-bit groups spell. */
const v4 = (hi: number, lo: number) =>
  `${Math.floor(hi / 256)}.${hi % 256}.${Math.floor(lo / 256)}.${lo % 256}`;

/** The IPv4 address an IPv6 one carries (mapped, compatible, NAT64, 6to4), if any. */
const carriedV4 = (g: readonly number[]): string | undefined => {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  if (
    g0 === 0 &&
    g1 === 0 &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    (g5 === 0xff_ff || g5 === 0)
  ) {
    // ::ffff:a.b.c.d and the old ::a.b.c.d
    return v4(g6, g7);
  }
  if (g0 === 0x64 && g1 === 0xff_9b) {
    // NAT64 64:ff9b::/96
    return v4(g6, g7);
  }
  if (g0 === 0x20_02) {
    // 6to4 2002::/16
    return v4(g1, g2);
  }
  return undefined;
};

/**
 * Whether an address is on the public internet: not loopback, private, link-local, CGNAT,
 * benchmarking, multicast or reserved, in IPv4 or IPv6, nor an IPv6 address carrying one of
 * those IPv4 addresses.
 */
export const isPublic = (address: string): boolean => {
  if (isIP(address) === 4) {
    return !privateV4(address);
  }
  const g = groups(address);
  if (g === undefined) {
    return false;
  }
  const carried = carriedV4(g);
  if (carried !== undefined) {
    return !privateV4(carried);
  }
  const [g0 = 0] = g;
  const unspecifiedOrLoopback = g.slice(0, 7).every((x) => x === 0);
  return !(
    unspecifiedOrLoopback ||
    // unique local fc00::/7 check-public: allow the range itself, no real host
    (g0 >= 0xfc_00 && g0 <= 0xfd_ff) ||
    // link-local fe80::/10 and site-local fec0::/10
    (g0 >= 0xfe_80 && g0 <= 0xfe_ff) ||
    // multicast ff00::/8
    g0 >= 0xff_00
  );
};

/** A refusal the connection reports when a name answers a private address. */
class PrivateAddressError extends Error {
  override readonly name = "PrivateAddressError";
  readonly code = "EPRIVATEADDRESS";
}

/** Name lookup for a connection: every answer must be public, or the connection is refused. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(
    hostname,
    { all: true, family: options.family ?? 0 },
    (error, addresses) => {
      if (error !== null) {
        callback(error, "");
        return;
      }
      const [first] = addresses;
      if (first === undefined || addresses.some((a) => !isPublic(a.address))) {
        callback(
          new PrivateAddressError(
            `${hostname} answers a private or local address`
          ),
          ""
        );
        return;
      }
      if (options.all === true) {
        callback(null, addresses);
        return;
      }
      callback(null, first.address, first.family);
    }
  );
};

/** Connections whose every address was checked as it was dialled. */
export const publicOnly = new Agent({ connect: { lookup: publicLookup } });

/** Connections to this machine, for a stand-in site the operator allowed. */
const loopbackAgent = new Agent();

/**
 * Whether sites on this machine (`localhost`, `127.0.0.1`) may be called: a stand-in for tests
 * and proofs, allowed only by whoever runs the engine (WEB_SESSIONS_ALLOW_LOOPBACK=1).
 */
export const LoopbackAllowed = Context.Reference<boolean>(
  "web-sessions/LoopbackAllowed",
  { defaultValue: () => process.env.WEB_SESSIONS_ALLOW_LOOPBACK === "1" }
);

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * How a request to `url` may leave: through the public-only agent, which checks every address
 * as it is dialled; to this machine only when the operator allowed it; to a private or local
 * address written as a number, never (no name lookup happens for one, so the agent cannot).
 */
export const routeFor = (
  url: URL,
  loopback: boolean
): { readonly dispatcher: Agent } | { readonly refused: string } => {
  if (LOOPBACK.has(url.hostname)) {
    return loopback
      ? { dispatcher: loopbackAgent }
      : {
          refused:
            "a site on this machine, allowed only when the engine's operator sets WEB_SESSIONS_ALLOW_LOOPBACK=1",
        };
  }
  const bare = url.hostname.replaceAll(/^\[|\]$/gu, "");
  return isIP(bare) !== 0 && !isPublic(bare)
    ? { refused: "a private or local address" }
    : { dispatcher: publicOnly };
};

/** One agent per proxy, kept: each holds its connections to the proxy. */
const proxies = new Map<string, ProxyAgent>();

const proxyAgent = (proxy: string) => {
  const kept = proxies.get(proxy);
  if (kept !== undefined) {
    return kept;
  }
  const made = new ProxyAgent({ uri: proxy });
  proxies.set(proxy, made);
  return made;
};

/**
 * How a request to `url` leaves through an egress route's HTTP proxy. The proxy dials the site, so
 * the address is checked here first, as this machine resolves it: never a private or local one
 * (the exit node's own network included), and this machine only when the operator allowed it.
 */
export const routeThrough = async (
  url: URL,
  proxy: string,
  loopback: boolean
): Promise<
  { readonly dispatcher: ProxyAgent } | { readonly refused: string }
> => {
  const direct = routeFor(url, loopback);
  if ("refused" in direct) {
    return direct;
  }
  const bare = url.hostname.replaceAll(/^\[|\]$/gu, "");
  if (!LOOPBACK.has(url.hostname) && isIP(bare) === 0) {
    // A name that does not resolve here answers no address, and is refused like a private one.
    const addresses = await dnsLookupAll(bare, { all: true }).catch(
      (): readonly { readonly address: string }[] => []
    );
    if (addresses.length === 0 || addresses.some((a) => !isPublic(a.address))) {
      return { refused: `${bare}, which answers no public address` };
    }
  }
  return { dispatcher: proxyAgent(proxy) };
};
