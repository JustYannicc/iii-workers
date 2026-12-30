// How a relay reaches the account's Git host: over HTTPS alone, at an address that was looked up once,
// judged, and connected to, with no proxy and no redirect.
import { lookup as lookUp } from "node:dns";
import type { LookupAddress } from "node:dns";
import type { ClientRequest, RequestOptions } from "node:http";
import { request as send } from "node:https";
import { isIP } from "node:net";
import type { LookupFunction } from "node:net";

import { classOf } from "../discovered-bounds.ts";

/** One request to a repository's address. Tests put a server of this machine in its place. */
export type Reach = (
  address: URL,
  options: Pick<RequestOptions, "headers" | "method" | "signal">
) => ClientRequest;

type Resolve = (
  host: string,
  told: (error: Error | null, found: readonly LookupAddress[]) => void
) => void;

const resolve: Resolve = (host, told) => {
  lookUp(host, { all: true }, told);
};

/**
 * Hands the connection only addresses that were judged. A company's own host may be on a private one,
 * which the person chose when they connected it; none may be this machine, link-local or the like, and
 * a name that leads to one of those beside a good one leads nowhere. (address-guard's publicLookup is for
 * links anybody may give, and refuses every private address.)
 */
export const judging =
  (find: Resolve): LookupFunction =>
  (host, { all }, told) => {
    find(host, (error, found) => {
      const [first] = found;
      const isBad = found.some(({ address }) => classOf(address) === "never");
      if (error !== null || first === undefined || isBad) {
        // Its words go nowhere: the relay says only that the host could not be reached.
        told(error ?? new Error("no address a login may go to"), "", 4);
      } else if (all === true) {
        told(null, [...found]);
      } else {
        told(null, first.address, first.family);
      }
    });
  };

const judged = judging(resolve);

export const reachHost: Reach = (address, options) => {
  const host = address.hostname.replaceAll(/^\[|\]$/gu, "");
  // A number is never looked up, so nothing would judge it. No account has one as its site.
  if (address.protocol !== "https:" || isIP(host) !== 0) {
    throw new TypeError("a relay reaches a host by its name, over HTTPS");
  }
  return send(address, {
    ...options,
    // An agent of its own for each request: no connection is kept, and the environment's proxy is not asked.
    agent: false,
    lookup: judged,
    // Whatever the environment says of certificates.
    rejectUnauthorized: true,
  });
};
