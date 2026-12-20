// connect::connections::list: what every installed worker says it needs to be connected, read from
// its `<worker>::connections` (served by iii-effect's layer from its package.json). The engine's
// function listing leaves internal functions out, so each worker the engine lists is asked by
// name; one that serves none (an engine's own worker) or does not answer in time is left out.
import { Effect, Option, Struct } from "effect";
import { call, connectionsContract, EvlogLogger, implement } from "iii-effect";

import { workersList } from "./callees.ts";
import { listConnections } from "./contracts.ts";
import { onePasswordAvailability } from "./keeper.ts";
import { say } from "./said.ts";

/** How long one worker has to answer. */
const ANSWER_WITHIN = "5 seconds";
/** Workers asked at once. */
const AT_ONCE = 8;

const onePasswordStatus = onePasswordAvailability(false).pipe(
  Effect.map(({ state, reason }) => {
    const explanation = reason ?? (state === "working" ? "ok" : "unavailable");
    return { state, said: say(`connections-list.${explanation}`).text };
  })
);

const declaration = (worker: string) =>
  Effect.gen(function* readDeclaration() {
    const declared = yield* call(
      connectionsContract(worker),
      {},
      { timeout: ANSWER_WITHIN }
    );
    const row = {
      ...Struct.pick(declared, ["name", "needs", "settings"]),
      worker,
    };
    return worker === "onepassword"
      ? { ...row, status: yield* onePasswordStatus }
      : row;
  });

export const listConnectionsLive = implement(listConnections, () =>
  Effect.gen(function* listConnectionsHandler() {
    const log = yield* EvlogLogger;
    const { workers } = yield* call(workersList, {}).pipe(
      Effect.orElseSucceed(() => ({ workers: [] }))
    );
    const names = [
      ...new Set(workers.flatMap(({ name }) => (name === null ? [] : [name]))),
    ].toSorted();
    const answers = yield* Effect.forEach(
      names,
      (worker) => declaration(worker).pipe(Effect.option),
      { concurrency: AT_ONCE }
    );
    const listed = answers.flatMap((answer) => Option.toArray(answer));
    log.set({
      connect: { asked: names.length, declared: listed.length },
    });
    return { workers: listed };
  })
);
