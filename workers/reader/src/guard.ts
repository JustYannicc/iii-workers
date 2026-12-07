// Every address the reader opens is checked first (address-guard): the link given, and every
// redirect on its way (see fetch.ts). A refusal is a Trouble like any other.
import { checkAddress as check } from "address-guard";
import { Effect } from "effect";

import { Trouble } from "./trouble.ts";

/** Fails with `blocked_address` when the link leads to this host or a private network. */
export const checkAddress = (
  url: URL,
  allowPrivate: boolean
): Effect.Effect<void, Trouble> =>
  check(url, allowPrivate).pipe(
    Effect.mapError(({ message, reason }) => new Trouble({ message, reason }))
  );
