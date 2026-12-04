// Where open sessions live: iii's state worker, one scope per kind of session in a worker.
import { Effect } from "effect";

import { call } from "./call.ts";
import { IIIWorker } from "./service.ts";
import { stateGet, stateList, stateSwap, stateTake } from "./state.ts";

/** The open sessions of one kind, in iii's state worker under `scope`. */
export const sessionStore = (worker: IIIWorker["Service"], scope: string) => {
  const viaWorker = Effect.provideService(IIIWorker, worker);
  return {
    get: (key: string) => call(stateGet, { key, scope }).pipe(viaWorker),
    list: call(stateList, { scope }).pipe(viaWorker),
    swap: (key: string, expected: unknown, value: unknown) =>
      call(stateSwap, {
        key,
        scope,
        value,
        ...(expected === undefined ? {} : { expected }),
      }).pipe(viaWorker),
    take: (key: string) => call(stateTake, { key, scope }).pipe(viaWorker),
  };
};
