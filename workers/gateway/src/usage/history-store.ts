import { Buffer } from "node:buffer";
import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import {
  MessageChannel,
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from "node:worker_threads";
import type { MessagePort } from "node:worker_threads";

import { Context, Effect, Layer, Redacted, Schema } from "effect";

import { HistoryFile, HistoryIdKey } from "../environment.ts";
import { HistoryReadFailure } from "../history-contract.ts";
import {
  beginRun,
  claimPriceRefresh,
  markAttempt,
  markError,
  openHistory,
  progressOf,
  savePage,
  savePrices,
} from "./history-db.ts";
import {
  historySources,
  pruneBatch,
  rebucketBatch,
} from "./history-maintenance.ts";
import { historyReads } from "./history-read.ts";
import {
  claimSweep,
  completeSweep,
  countEvents,
  releaseSweep,
  saveSweepCursor,
  saveSweepPage,
} from "./history-reconcile-db.ts";
import { openReader } from "./history-schema.ts";

interface Database {
  readonly write: () => DatabaseSync;
  readonly read: <A>(query: (db: DatabaseSync | null) => A) => A;
}

const write =
  <P extends unknown[], A>(command: (db: DatabaseSync, ...args: P) => A) =>
  (db: Database, args: P) =>
    command(db.write(), ...args);
const read =
  <P extends unknown[], A>(
    command: (db: DatabaseSync | null, ...args: P) => A
  ) =>
  (db: Database, args: P) =>
    db.read((reader) => command(reader, ...args));

const commands = {
  beginRun: write(beginRun),
  claimPriceRefresh: write(claimPriceRefresh),
  claimSweep: write(claimSweep),
  completeSweep: write(completeSweep),
  countEvents: write(countEvents),
  historySources: write(historySources),
  markAttempt: write(markAttempt),
  markError: write(markError),
  progressOf: write(progressOf),
  pruneBatch: write(pruneBatch),
  rebucketBatch: write(rebucketBatch),
  releaseSweep: write(releaseSweep),
  savePage: write(savePage),
  savePrices: write(savePrices),
  saveSweepCursor: write(saveSweepCursor),
  saveSweepPage: write(saveSweepPage),
  status: read(historyReads.status),
  overview: read(historyReads.overview),
  series: read(historyReads.series),
  forecast: read(historyReads.forecast),
  accounts: read(historyReads.accounts),
};
type Command = keyof typeof commands;
type Args<K extends Command> = Parameters<(typeof commands)[K]>[1];
type Output<K extends Command> = ReturnType<(typeof commands)[K]>;
type Requests = {
  [K in Command]: {
    readonly operation: K;
    readonly args: Args<K>;
    readonly port: MessagePort;
  };
};
type CommandHandlers = {
  [K in Command]: (db: Database, args: Args<K>) => Output<K>;
};
const handlers: CommandHandlers = commands;
const runCommand = <K extends Command>(
  database: Database,
  { operation, args }: Requests[K]
): Output<K> => handlers[operation](database, args);

type Reply<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly message: string };

const storeError = "The gateway could not read or write its history file.";
const decodeThreadData = Schema.decodeUnknownSync(
  Schema.Struct({ path: Schema.String, key: Schema.String })
);

/** One connection owns writes. A read can open an existing file without initializing it. */
const runStoreThread = (parent: MessagePort, Database: typeof DatabaseSync) => {
  const { path, key } = decodeThreadData(workerData);
  let writer: DatabaseSync | undefined;
  const database: Database = {
    write: () => {
      writer ??= openHistory(
        Database,
        path,
        Redacted.make(Buffer.from(key, "hex"))
      );
      return writer;
    },
    read: (query) => {
      if (writer !== undefined || !existsSync(path)) {
        return query(writer ?? null);
      }
      const reader = openReader(Database, path);
      try {
        return query(reader);
      } finally {
        reader.close();
      }
    },
  };
  parent.on("message", (request: Requests[Command]) => {
    const { port } = request;
    try {
      port.postMessage({ ok: true, value: runCommand(database, request) });
    } catch (error) {
      port.postMessage({
        ok: false,
        message:
          error instanceof HistoryReadFailure ? error.message : storeError,
      });
    } finally {
      port.close();
    }
  });
};

// In a registry bundle this module and the gateway entry point share one file.
if (!isMainThread && parentPort !== null) {
  const { DatabaseSync: Database } = await import("node:sqlite");
  runStoreThread(parentPort, Database);
}

type Execute = <K extends Command>(
  command: K,
  ...args: Args<K>
) => Effect.Effect<Output<K>, HistoryReadFailure>;

export class HistoryStore extends Context.Service<HistoryStore, Execute>()(
  "gateway/HistoryStore"
) {
  static readonly layer = Layer.effect(HistoryStore)(
    Effect.gen(function* historyStore() {
      const path = yield* HistoryFile;
      const key = yield* HistoryIdKey;
      let worker: Worker | undefined;
      const pending = new Set<() => void>();

      const start = (keyHex: string) => {
        const thread = new Worker(new URL(import.meta.url), {
          workerData: { key: keyHex, path },
          env: {},
          execArgv: [],
        });
        const disconnected = () => {
          if (worker === thread) {
            worker = undefined;
            for (const fail of pending) {
              fail();
            }
          }
        };
        thread.once("error", disconnected);
        thread.once("exit", disconnected);
        return thread;
      };
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          await worker?.terminate();
        })
      );
      const execute: Execute = (operation, ...args) => {
        if (key === undefined) {
          return Effect.fail(
            new HistoryReadFailure({
              message:
                "Set GATEWAY_HISTORY_ID_KEY in the gateway's environment to use history.",
            })
          );
        }
        return Effect.callback((resume) => {
          const { port1, port2 } = new MessageChannel();
          const fail = () => {
            cleanup();
            resume(
              Effect.fail(new HistoryReadFailure({ message: storeError }))
            );
          };
          const cleanup = () => {
            pending.delete(fail);
            port1.close();
            port2.close();
          };
          try {
            worker ??= start(Redacted.value(key).toString("hex"));
            pending.add(fail);
            port1.once("message", (reply: Reply<Output<typeof operation>>) => {
              cleanup();
              resume(
                reply.ok
                  ? Effect.succeed(reply.value)
                  : Effect.fail(
                      new HistoryReadFailure({ message: reply.message })
                    )
              );
            });
            worker.postMessage({ operation, args, port: port2 }, [port2]);
          } catch {
            fail();
          }
          return Effect.sync(cleanup);
        });
      };
      return execute;
    })
  );
}
