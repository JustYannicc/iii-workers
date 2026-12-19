// Where connect may send a credential: HTTPS, or plain HTTP to this machine itself, which is what
// tests do. oauth4webapi refuses plain HTTP everywhere else as well.
import { BlockList, isIP } from "node:net";

import { classOf } from "./discovered-bounds.ts";

/** Plain HTTP to this machine itself, the one place it is allowed. */
export const isLoopbackHttp = (address: string): boolean => {
  const { hostname, protocol } = new URL(address);
  return (
    protocol === "http:" &&
    (hostname === "127.0.0.1" || hostname === "localhost")
  );
};

/** An address a token, a key or a client secret may travel to. */
export const safeAddress = (address: string): boolean =>
  URL.canParse(address) &&
  (new URL(address).protocol === "https:" || isLoopbackHttp(address));

/** AWS's region names, checked before one goes into a host name. */
const REGION = /^[a-z]{2}(?:-[a-z]+)+-\d$/u;
export const isRegion = (value: string): boolean => REGION.test(value);

/** Names that only reach this machine, a home network or a tailnet. */
const NEAR_NAMES =
  /(?:^|\.)(?:localhost|local|internal|lan|home\.arpa|ts\.net)$/iu;

/** Whether a host name is one kept for near hosts: this machine, a home network or a tailnet. */
export const isNearName = (hostname: string): boolean =>
  NEAR_NAMES.test(hostname);

/**
 * Whether a host is one on the internet: a public address (no loopback, private, link-local,
 * shared or reserved range, in any of its IPv6 forms), or a name not kept for near hosts.
 */
export const publicHost = (hostname: string): boolean => {
  const bare = hostname.replace(/^\[(?<inside>.*)\]$/u, "$<inside>");
  if (isIP(bare) !== 0) {
    return classOf(bare) === "public";
  }
  return !isNearName(bare) && bare.includes(".");
};

/** IPv6's discard-only prefix (RFC 6666): no server lives there. */
const DISCARD = new BlockList();
DISCARD.addSubnet("100::", 64, "ipv6");

/** A host as it is judged: its brackets and every trailing dot gone, so neither hides it. */
const bareHost = (hostname: string): string =>
  hostname.replace(/^\[(?<inside>.*)\]$/u, "$<inside>").replace(/\.+$/u, "");

/**
 * Where a declared service may send anything: HTTPS to a host on the internet (a name's trailing
 * dots do not hide a near name, and IPv6's discard prefix is no host), or, only with `loopback` (CONNECT_DECLARED_LOOPBACK), plain
 * HTTP to this machine. A public name that resolves to a near address is not seen here.
 */
export const publicAddress = (address: string, loopback: boolean): boolean => {
  if (!URL.canParse(address)) {
    return false;
  }
  if (loopback && isLoopbackHttp(address)) {
    return true;
  }
  const url = new URL(address);
  const host = bareHost(url.hostname);
  return (
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    !(isIP(host) === 6 && DISCARD.check(host, "ipv6")) &&
    publicHost(host)
  );
};
