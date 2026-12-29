// Keeps a caller from using a worker that opens links to reach what only the worker's host can
// reach: the host's own services, the private network around it, a tailnet. A worker checks
// the address a link's name resolves to before it opens the link, and again for every redirect
// it follows itself. reader and media use it.
//
// What this cannot close: the name is looked up here and again by whatever makes the request,
// so a name that changes its answer in between gets through this check. Whatever makes the
// request must refuse private addresses on its own too: the web worker with `allow_loopback:
// false`, a container on a network that reaches the internet only (the workers' READMEs,
// "Network").
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { Data, Duration, Effect } from "effect";

/** Why a link is not opened. `reason` uses the words of the workers' own failures. */
export class AddressRefused extends Data.TaggedError("AddressRefused")<{
  readonly reason: "blocked_address" | "not_found" | "failed" | "timeout";
  readonly message: string;
}> {}

const v4 = (address: string): readonly number[] =>
  address.split(".").map(Number);

/** Of the addresses that start with 192: private networks, and the block kept for protocols. */
const private192 = (b: number, c: number | undefined): boolean =>
  b === 168 || (b === 0 && c === 0);

const privateV4 = (address: string): boolean => {
  const [a = 0, b = 0, ...rest] = v4(address);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && private192(b, rest[0])) ||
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
): Effect.Effect<void, AddressRefused> => {
  if (allowPrivate) {
    return Effect.void;
  }
  const host = url.hostname.replaceAll(/^\[|\]$/gu, "");
  // The message names the host asked for, never the address a name resolved to: whoever reads
  // the refusal must not learn what a private name points at.
  const blocked = new AddressRefused({
    message: `${url.hostname} is on this host or a private network. Links there are not opened.`,
    reason: "blocked_address",
  });
  if (isIP(host) !== 0) {
    return isPrivateAddress(host) ? Effect.fail(blocked) : Effect.void;
  }
  if (host === "localhost" || host.endsWith(".localhost")) {
    return Effect.fail(blocked);
  }
  return Effect.tryPromise({
    // Only "no such name" means the site does not exist; anything else may pass.
    catch: (failure) =>
      failure instanceof Error &&
      "code" in failure &&
      failure.code === "ENOTFOUND"
        ? new AddressRefused({
            message: `There is no site named ${url.hostname}.`,
            reason: "not_found",
          })
        : new AddressRefused({
            message: `The name ${url.hostname} could not be looked up just now.`,
            reason: "failed",
          }),
    try: async () => await lookup(host, { all: true }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(LOOKUP_SECONDS),
      orElse: () =>
        Effect.fail(
          new AddressRefused({
            message: `The name ${url.hostname} was not looked up within ${LOOKUP_SECONDS} seconds.`,
            reason: "timeout",
          })
        ),
    }),
    Effect.flatMap((found) => {
      const bad = found.find((each) => isPrivateAddress(each.address));
      return bad === undefined ? Effect.void : Effect.fail(blocked);
    })
  );
};
