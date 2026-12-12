// Every address the reader opens is checked first (address-guard): the link given, and every
// redirect on its way (see fetch.ts). A refusal is a Trouble like any other.
import { isIP } from "node:net";

import { checkAddress as check } from "address-guard";
import { Effect } from "effect";

import { Trouble } from "./trouble.ts";

/**
 * Fails with `blocked_address` when the link leads to this host or a private network. Without
 * `lookUpNames` (tests only: see host.ts) a name other than localhost is taken as public.
 */
export const checkAddress = (
  url: URL,
  allowPrivate: boolean,
  lookUpNames = true
): Effect.Effect<void, Trouble> => {
  const name = url.hostname.replaceAll(/^\[|\]$/gu, "");
  if (
    !lookUpNames &&
    isIP(name) === 0 &&
    name !== "localhost" &&
    !name.endsWith(".localhost")
  ) {
    return Effect.void;
  }
  return check(url, allowPrivate).pipe(
    Effect.mapError(({ message, reason }) => new Trouble({ message, reason }))
  );
};
