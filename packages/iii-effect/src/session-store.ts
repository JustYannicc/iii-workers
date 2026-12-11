// Where sessions live: iii's state worker, one scope per kind of session in a worker. Every call
// has a short timeout, and a failure is either worth trying again (the store or the engine away)
// or final (the store refused the call itself).
//
// A call that timed out may still be applied later: the SDK drops a call it still holds for a
// lost connection once the call's timeout passed, but a call already written to a connection
// that then broke can reach the engine until the engine gives up on that connection (about a
// minute). A late delete would erase whatever is stored by then, so a lane that lost a delete's
// answer and still finds the record waits `LATE_CALL` before it writes the key again
// (session-lane.ts). A late compare-and-set lands whenever what it expected is stored at that
// moment. One that expected the key empty (a session's first write) lands on any empty key: if
// its session was closed and deleted meanwhile, it brings back an open copy of it, which the next
// session under the key extends, or a later sweep emits a second time. Nothing guards that case.
import { Duration, Effect } from "effect";

import { call } from "./call.ts";
import { CallFailed } from "./failures.ts";
import { IIIWorker } from "./service.ts";
import { stateGet, stateKeys, stateSwap, stateTake } from "./state.ts";

export const STORE_TIMEOUT = Duration.seconds(5);
/** Longer than a call written to a broken connection can still arrive at the store. */
export const LATE_CALL = Duration.seconds(90);

/** iii's codes for a store that is away (the state worker or the engine), not one that refused. */
const PASSING = new Set(["TIMEOUT", "function_not_found", "UNKNOWN"]);

/** Whether a failed store call may succeed if sent again. Anything but `CallFailed` never will. */
export const passing = (error: unknown): boolean =>
  error instanceof CallFailed && PASSING.has(error.code);

/** The sessions of one kind, in iii's state worker under `scope`. */
export const sessionStore = (worker: IIIWorker["Service"], scope: string) => {
  const viaWorker = Effect.provideService(IIIWorker, worker);
  const options = { timeout: STORE_TIMEOUT };
  return {
    /** Unconditional: iii has no compare-and-delete. Only this process writes the scope. */
    delete: (key: string) =>
      call(stateTake, { key, scope }, options).pipe(Effect.asVoid, viaWorker),
    get: (key: string) =>
      call(stateGet, { key, scope }, options).pipe(viaWorker),
    keys: call(stateKeys, { scope }, options).pipe(
      Effect.map(({ keys }) => keys),
      viaWorker
    ),
    scope,
    /** Compare-and-set: `expected` undefined means "only if there is none". */
    swap: (key: string, expected: unknown, value: unknown) =>
      call(
        stateSwap,
        {
          key,
          scope,
          value,
          ...(expected === undefined || expected === null ? {} : { expected }),
        },
        options
      ).pipe(viaWorker),
  };
};

export type SessionStore = ReturnType<typeof sessionStore>;
