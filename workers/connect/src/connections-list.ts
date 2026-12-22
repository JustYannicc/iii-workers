// Ask running workers for their internal declarations by name. Stock workers without a
// declaration are listed only when connect knows how to describe them.
import { Effect, Option, Struct } from "effect";
import { call, connectionsContract, EvlogLogger, implement } from "iii-effect";

import { workersList } from "./callees.ts";
import { listConnections } from "./contracts.ts";
import { onePasswordAvailability, vaultSettings } from "./keeper.ts";
import { downOnOwnServer } from "./own-server.ts";
import { say } from "./said.ts";
import { RUNNING } from "./service-owners.ts";
import { StockConnections } from "./stock-connections.ts";

/** How long one worker has to answer. */
const ANSWER_WITHIN = "5 seconds";
/** Workers asked at once. */
const AT_ONCE = 8;

const onePasswordStatus = onePasswordAvailability(false).pipe(
  Effect.map(({ state, reason }) => {
    const explanation = reason ?? (state === "working" ? "ok" : "unavailable");
    return {
      ...downOnOwnServer(reason),
      state,
      said: say(`connections-list.${explanation}`).text,
    };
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
    if (worker !== "onepassword") {
      return row;
    }
    const [status, destination] = yield* Effect.all(
      [
        onePasswordStatus,
        declared.settings === undefined ? vaultSettings : Effect.succeed({}),
      ],
      { concurrency: 2 }
    );
    return { ...row, ...destination, status };
  });

export const listConnectionsLive = implement(listConnections, () =>
  Effect.gen(function* listConnectionsHandler() {
    const log = yield* EvlogLogger;
    const { workers } = yield* call(workersList, {}).pipe(
      Effect.orElseSucceed(() => ({ workers: [] }))
    );
    const stock = yield* StockConnections;
    const names = [
      ...new Set(
        workers.flatMap(({ name, status }) =>
          name === null || (stock.has(name) && !RUNNING.has(status))
            ? []
            : [name]
        )
      ),
    ].toSorted();
    const answers = yield* Effect.forEach(
      names,
      (worker) =>
        (stock.get(worker) ?? declaration(worker)).pipe(Effect.option),
      { concurrency: AT_ONCE }
    );
    const listed = answers.flatMap((answer) => Option.toArray(answer));
    log.set({
      connect: { asked: names.length, declared: listed.length },
    });
    return { workers: listed };
  })
);
