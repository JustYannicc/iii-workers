// Where sessions live: iii's state worker, one scope per kind of session in a worker. Every call
// has a short timeout: the SDK drops a call held for a lost connection once its timeout passes,
// so no write, and above all no delete, reaches the store later than `STORE_TIMEOUT` after it was
// made. The close protocol's lease relies on that (session-close.ts).
import { Duration, Effect } from "effect";

import { call } from "./call.ts";
import { IIIWorker } from "./service.ts";
import { stateGet, stateKeys, stateSwap, stateTake } from "./state.ts";

export const STORE_TIMEOUT = Duration.seconds(5);

/** The sessions of one kind, in iii's state worker under `scope`. */
export const sessionStore = (worker: IIIWorker["Service"], scope: string) => {
  const viaWorker = Effect.provideService(IIIWorker, worker);
  const options = { timeout: STORE_TIMEOUT };
  return {
    /** Deletes unconditionally: only ever used on a "gone" marker nobody writes to. */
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
