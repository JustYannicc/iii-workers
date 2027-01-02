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

import { HistoryBusyTimeout, HistoryFile } from "../environment.ts";
import { HistoryReadFailure } from "../history-contract.ts";
import {
  adoptZone,
  beginRun,
  claimPriceRefresh,
  clearError,
  hasUnmarkedRows,
  markAttempt,
  markError,
  openHistory,
  progressOf,
  pruneToSize,
  savePage,
  savePrices,
  usedBytes,
} from "./history-db.ts";
import type { HistoryKey } from "./history-ids.ts";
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
import { attributeUsage, saveOwn } from "./own-history.ts";
import type { LiveThrough } from "./own-history.ts";
import { priceSnapshot } from "./prices.ts";

interface Database {
  readonly path: string;
  readonly write: (key: string) => DatabaseSync;
  readonly read: <A>(query: (db: DatabaseSync | null) => A) => A;
}

/** A write that also looks at the file itself. */
const writeAt =
  <P extends unknown[], A>(
    command: (db: DatabaseSync, path: string, ...args: P) => A
  ) =>
  (db: Database, args: P, key: string | undefined) => {
    if (key === undefined) {
      throw new HistoryReadFailure({
        message:
          "The history identifier key is required to update the history file.",
      });
    }
    return command(db.write(key), db.path, ...args);
  };
const write = <P extends unknown[], A>(
  command: (db: DatabaseSync, ...args: P) => A
) => writeAt((db, _path, ...args: P) => command(db, ...args));
const read =
  <P extends unknown[], A>(
    command: (db: DatabaseSync | null, ...args: P) => A
  ) =>
  (db: Database, args: P) =>
    db.read((reader) => command(reader, ...args));

const commands = {
  adoptZone: write(adoptZone),
  attributeUsage: write(attributeUsage),
  beginRun: write(beginRun),
  claimPriceRefresh: write(claimPriceRefresh),
  claimSweep: write(claimSweep),
  clearError: write(clearError),
  completeSweep: write(completeSweep),
  countEvents: write(countEvents),
  hasUnmarkedRows: read(hasUnmarkedRows),
  historySources: write(historySources),
  markAttempt: write(markAttempt),
  markError: write(markError),
  progressOf: write(progressOf),
  pruneBatch: write(pruneBatch),
  pruneToSize: writeAt(pruneToSize),
  rebucketBatch: write(rebucketBatch),
  releaseSweep: write(releaseSweep),
  saveOwn: write(saveOwn),
  savePage: write(savePage),
  savePrices: write(savePrices),
  saveSweepCursor: write(saveSweepCursor),
  saveSweepPage: write(saveSweepPage),
  usedBytes: writeAt(usedBytes),
  priceSnapshot: read(priceSnapshot),
  status: read(historyReads.status),
  overview: read(historyReads.overview),
  series: read(historyReads.series),
  utcDays: read(historyReads.utcDays),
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
    readonly key: string | undefined;
    readonly port: MessagePort;
  };
};
type CommandHandlers = {
  [K in Command]: (
    db: Database,
    args: Args<K>,
    key: string | undefined
  ) => Output<K>;
};
const handlers: CommandHandlers = commands;
const runCommand = <K extends Command>(
  database: Database,
  { operation, args, key }: Requests[K]
): Output<K> => handlers[operation](database, args, key);

type Reply<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly message: string };

const storeError = "The gateway could not read or write its history file.";
const decodeThreadData = Schema.decodeUnknownSync(
  Schema.Struct({ busyMs: Schema.Int, path: Schema.String })
);

/** One connection owns writes. A read can open an existing file without initializing it. */
const runStoreThread = (parent: MessagePort, Database: typeof DatabaseSync) => {
  const { busyMs, path } = decodeThreadData(workerData);
  let writer: DatabaseSync | undefined;
  let writerKey: string | undefined;
  const database: Database = {
    path,
    write: (key) => {
      if (writer !== undefined && writerKey === key) {
        return writer;
      }
      writer?.close();
      writer = undefined;
      const opened = openHistory(
        Database,
        path,
        Redacted.make(Buffer.from(key, "hex")),
        busyMs
      );
      writer = opened;
      writerKey = key;
      return opened;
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

export type HistoryStoreExecute = <K extends Command>(
  command: K,
  ...args: Args<K>
) => Effect.Effect<Output<K>, HistoryReadFailure>;

interface HistoryStoreService extends HistoryStoreExecute {
  readonly live: { current?: (source: string) => LiveThrough | undefined };
  readonly withKey: (key: HistoryKey) => HistoryStoreExecute;
}

export class HistoryStore extends Context.Service<
  HistoryStore,
  HistoryStoreService
>()("gateway/HistoryStore") {
  static readonly layer = Layer.effect(HistoryStore)(
    Effect.gen(function* historyStore() {
      const path = yield* HistoryFile;
      const busyMs = yield* HistoryBusyTimeout;
      let worker: Worker | undefined;
      const pending = new Set<() => void>();

      const start = () => {
        const thread = new Worker(new URL(import.meta.url), {
          workerData: { busyMs, path },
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
      const executeFor =
        (key: HistoryKey | undefined): HistoryStoreExecute =>
        (operation, ...args) =>
          Effect.callback((resume) => {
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
              worker ??= start();
              pending.add(fail);
              port1.once(
                "message",
                (reply: Reply<Output<typeof operation>>) => {
                  cleanup();
                  resume(
                    reply.ok
                      ? Effect.succeed(reply.value)
                      : Effect.fail(
                          new HistoryReadFailure({ message: reply.message })
                        )
                  );
                }
              );
              worker.postMessage(
                {
                  operation,
                  args,
                  key:
                    key === undefined
                      ? undefined
                      : Redacted.value(key).toString("hex"),
                  port: port2,
                },
                [port2]
              );
            } catch {
              fail();
            }
            return Effect.sync(cleanup);
          });
      const execute = executeFor(undefined);
      return Object.assign(execute, {
        live: {},
        withKey: (key: HistoryKey) => executeFor(key),
      });
    })
  );
}
