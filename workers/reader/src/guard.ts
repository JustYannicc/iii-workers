// Keeps a caller from using the reader to open what only its host can reach: the host's own
// services, the private network around it, a tailnet. The address a name resolves to is checked
// for the link given and for every redirect, before each request (see fetch.ts).
//
// What this cannot close: the name is looked up here and again by the worker that makes the
// request, so a name that changes its answer in between gets through this check. The web worker
// pins the address it validated; set its `allow_loopback: false`, and keep the media tools'
// container off private networks (README, "Network").
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { Duration, Effect } from "effect";

import { Trouble } from "./trouble.ts";

const v4 = (address: string): readonly number[] =>
  address.split(".").map(Number);

const privateV4 = (address: string): boolean => {
  const [a = 0, b = 0] = v4(address);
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

/**
 * True for every address that is not a public one: loopback, private, link-local, carrier-grade
 * NAT (where tailnets live), multicast, reserved, and every IPv6 form that wraps an IPv4 address.
 */
export const isPrivateAddress = (address: string): boolean => {
  if (isIP(address) === 4) {
    return privateV4(address);
  }
  const lower = address.toLowerCase();
  const mapped = /^::ffff:(?<v4>\d+\.\d+\.\d+\.\d+)$/u.exec(lower)?.groups?.v4;
  if (mapped !== undefined) {
    return privateV4(mapped);
  }
  // Public IPv6 is 2000::/3. Of that, 2002::/16 carries an IPv4 address inside (6to4) and
  // 2001:db8::/32 is for documentation. Everything else is not a public site: loopback, the
  // IPv4-compatible and NAT64 forms, unique local, link-local, site-local and multicast.
  return (
    !/^[23][0-9a-f]{3}:/u.test(lower) ||
    lower.startsWith("2002:") ||
    lower.startsWith("2001:db8:") ||
    lower.startsWith("2001:0db8:")
  );
};

const LOOKUP_SECONDS = 8;

/**
 * Fails with `blocked_address` when the link's host is, or resolves to, an address that is not
 * public. Called for the link given and again for every redirect on the way.
 */
export const checkAddress = (
  url: URL,
  allowPrivate: boolean
): Effect.Effect<void, Trouble> => {
  if (allowPrivate) {
    return Effect.void;
  }
  const host = url.hostname.replaceAll(/^\[|\]$/gu, "");
  const blocked = (address: string) =>
    new Trouble({
      message: `${url.hostname} is ${address}, an address on the reader's host or a private network. The reader does not open those.`,
      reason: "blocked_address",
    });
  if (isIP(host) !== 0) {
    return isPrivateAddress(host) ? Effect.fail(blocked(host)) : Effect.void;
  }
  if (host === "localhost" || host.endsWith(".localhost")) {
    return Effect.fail(blocked("localhost"));
  }
  return Effect.tryPromise({
    // Only "no such name" means the site does not exist; anything else may pass.
    catch: (failure) =>
      failure instanceof Error &&
      "code" in failure &&
      failure.code === "ENOTFOUND"
        ? new Trouble({
            message: `There is no site named ${url.hostname}.`,
            reason: "not_found",
          })
        : new Trouble({
            message: `The name ${url.hostname} could not be looked up just now.`,
            reason: "failed",
          }),
    try: async () => await lookup(host, { all: true }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(LOOKUP_SECONDS),
      orElse: () =>
        Effect.fail(
          new Trouble({
            message: `The name ${url.hostname} was not looked up within ${LOOKUP_SECONDS} seconds.`,
            reason: "timeout",
          })
        ),
    }),
    Effect.flatMap((found) => {
      const bad = found.find((each) => isPrivateAddress(each.address));
      return bad === undefined
        ? Effect.void
        : Effect.fail(blocked(bad.address));
    })
  );
};
