// The workers that keep web sessions (CONNECT_WEB_SESSION_KEEPERS), as connect knows them: by the
// name the engine gives the worker that serves a function. A name is not an identity: whatever can
// run a process under a keeper's name while that worker is stopped is the keeper to connect.
import { Effect, Option } from "effect";

import { Operator } from "./operator.ts";
import { servedBy } from "./redirects.ts";

/** Whether a keeper serves this function now, so connect may read from it or send it names. */
export const servedByKeeper = Effect.fn("connect.servedByKeeper")(
  function* servedByKeeper(
    functionId: string,
    /** For an internal function, which the engine lists only when asked to. */
    internal?: boolean
  ) {
    const { webKeepers } = yield* Operator;
    const host = yield* servedBy(functionId, internal);
    return Option.isSome(host) && webKeepers.includes(host.value);
  }
);
