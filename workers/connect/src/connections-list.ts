// Ask running workers for their internal declarations by name, each once per connection. Stock workers without a
// declaration are listed only when connect knows how to describe them.
import { Effect, Option, Struct } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import { workersList } from "./callees.ts";
import { listConnections } from "./contracts.ts";
import { onePasswordAvailability, vaultSettings } from "./keeper.ts";
import { downOnOwnServer } from "./own-server.ts";
import { say } from "./said.ts";
import { RUNNING } from "./service-owners.ts";
import { SharedAnswers } from "./shared-answers.ts";
import type { Connected } from "./shared-answers.ts";
import { StockConnections } from "./stock-connections.ts";
import { VAULT_APP } from "./vault-app.ts";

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

const declaration = (connected: Connected) =>
  Effect.gen(function* readDeclaration() {
    const worker = connected.name;
    const answers = yield* SharedAnswers;
    const said = yield* answers.declared(connected);
    if (Option.isNone(said)) {
      return Option.none();
    }
    const declared = said.value;
    const row = {
      ...Struct.pick(declared, ["name", "needs", "settings"]),
      worker,
    };
    if (worker !== VAULT_APP.worker) {
      return Option.some(row);
    }
    const [status, destination] = yield* Effect.all(
      [
        onePasswordStatus,
        declared.settings === undefined ? vaultSettings : Effect.succeed({}),
      ],
      { concurrency: 2 }
    );
    return Option.some({ ...row, ...destination, status });
  });

export const listConnectionsLive = implement(listConnections, () =>
  Effect.gen(function* listConnectionsHandler() {
    const log = yield* EvlogLogger;
    const { workers } = yield* call(workersList, {}).pipe(
      Effect.orElseSucceed(() => ({ workers: [] }))
    );
    const stock = yield* StockConnections;
    const connected = new Map<string, Connected>();
    for (const { name, status, ...connection } of workers) {
      if (name !== null && !(stock.has(name) && !RUNNING.has(status))) {
        connected.set(name, { ...connection, name });
      }
    }
    const names = [...connected.values()].toSorted((a, b) =>
      a.name.localeCompare(b.name)
    );
    const answers = yield* Effect.forEach(
      names,
      (worker) => {
        const known = stock.get(worker.name);
        return known === undefined
          ? declaration(worker)
          : known.pipe(Effect.option);
      },
      { concurrency: AT_ONCE }
    );
    const listed = answers.flatMap((answer) => Option.toArray(answer));
    log.set({
      connect: { asked: names.length, declared: listed.length },
    });
    return { workers: listed };
  })
);
