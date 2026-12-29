// Tells an open Connections page to read its rows again when a check changed only what they say of
// it, such as when it was made: no account changed, so nobody else is told.
import { Effect } from "effect";
import { raise } from "iii-effect";

import { checksFinished, connectionsChanged } from "./contracts.ts";

export const rereadPages = raise(checksFinished, {}).pipe(
  Effect.tapError(({ code }) =>
    Effect.logWarning("no open page was told of the checks", { code })
  ),
  Effect.ignore
);

/** The same for what the installed workers say of their own keys, a list the page reads by itself. */
export const rereadConnections = raise(connectionsChanged, {}).pipe(
  Effect.tapError(({ code }) =>
    Effect.logWarning("no open page was told of the connections", { code })
  ),
  Effect.ignore
);
