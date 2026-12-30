// `node dist/index.js history fetch`, run by whoever runs this worker, on its machine and as its user, with
// the worker's GATEWAY_* environment: one import from Manager Plus with an admin key that is stored nowhere.
// No function of the engine does it. It only adds requests: what is old or too much is the gateway's to
// remove, and a file that is full, or was written with another key or time zone, ends it with a sentence.
import { text } from "node:stream/consumers";

import { Clock, Console, Data, Effect, Layer, Schedule, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { layer } from "iii-effect";

import manifest from "../../package.json" with { type: "json" };
import { requireHistoryOrigin } from "../destinations.ts";
import {
  HistoryBusyTimeout,
  HistoryFile,
  HistoryIdKey,
  HistoryIdSecretName,
  HistoryPricesUrl,
} from "../environment.ts";
import { resolveHistoryIdKey } from "./history-id-key.ts";
import { importFromManager } from "./history-import.ts";
import { DAY_MS } from "./history-queries.ts";
import { historyDefaults, HistorySource } from "./history-settings.ts";
import { HistoryStore } from "./history-store.ts";
import { historySource } from "./history-sync.ts";
import { historyFailure } from "./manager-history.ts";
import { TimeZone } from "./time-zone.ts";

class FetchRefused extends Data.TaggedError("FetchRefused")<{
  readonly message: string;
}> {}

const positive = Schema.Int.check(Schema.isGreaterThan(0));

/** What stands on stdin, as one JSON object. None of it has a default: it has to be the gateway's own. */
export const HistoryFetchInput = Schema.Struct({
  adminKey: Schema.RedactedFromValue(
    // What a request's header can carry: anything else would look like a server that is away.
    Schema.String.check(Schema.isPattern(/^[!-~]+$/u))
  ),
  historyMaxFileBytes: positive,
  historyRetentionDays: positive,
  instance: Schema.NonEmptyString,
  requestSeconds: positive,
  timeZone: TimeZone,
  url: HistorySource.fields.url,
});
const FIELDS = Object.keys(HistoryFetchInput.fields).toSorted().join(", ");

/** Manager Plus is asked again for twenty minutes, for every request anew. */
const patience = {
  every: "30 seconds",
  say: (why: string) => Console.error(`${why} Asking again in 30 seconds.`),
  times: 40,
} as const;

/** Imports until nothing is missing, and goes on where an earlier one stopped. */
export const fetchHistory = (given: typeof HistoryFetchInput.Type) =>
  Effect.gen(function* fetchOnce() {
    const {
      historyMaxFileBytes: maxFileBytes,
      instance,
      timeZone,
      url,
    } = given;
    yield* requireHistoryOrigin(instance, url);
    const idKey = yield* HistoryIdKey;
    if (idKey === undefined) {
      return yield* historyFailure(
        "Set GATEWAY_HISTORY_ID_KEY or GATEWAY_HISTORY_ID_SECRET, as the gateway has it."
      );
    }
    const store = (yield* HistoryStore).withKey(idKey);
    const source = historySource(instance, url);
    if (yield* store("hasUnmarkedRows")) {
      return yield* historyFailure(
        "The history file is from an earlier version. Start the gateway on it first, then run this again."
      );
    }
    yield* store("adoptZone", source, timeZone);
    const now = yield* Clock.currentTimeMillis;
    yield* importFromManager({
      adminKey: { label: "given once", read: Effect.succeed(given.adminKey) },
      cutoff: Math.max(1, now - given.historyRetentionDays * DAY_MS),
      idKey,
      makeRoom: (targetBytes) =>
        store("usedBytes").pipe(
          Effect.flatMap((bytes) =>
            bytes <= targetBytes
              ? Effect.void
              : Effect.fail(
                  historyFailure(
                    `The history file has reached historyMaxFileBytes (${maxFileBytes} bytes). Raise it in the gateway's settings and here, then run this again.`
                  )
                )
          )
        ),
      maxFileBytes,
      maxPageBytes: historyDefaults.historyMaxPageBytes,
      maxPagesPerSync: Number.MAX_SAFE_INTEGER,
      now,
      pagePauseMs: 0,
      patience,
      reconcileDays: historyDefaults.historyReconcileDays,
      reconcileRequests: historyDefaults.historyReconcileRequests,
      refusedKeys: new Map(),
      source,
      store,
      timeZone,
      timeout: given.requestSeconds,
      url,
    });
    return yield* store("status", {
      pricesUrl: yield* HistoryPricesUrl,
      source,
      timeZone,
    });
  });

const given = Effect.tryPromise({
  catch: () => new FetchRefused({ message: "stdin could not be read" }),
  try: async () => await text(process.stdin),
}).pipe(
  Effect.flatMap((json) =>
    Schema.decodeUnknownEffect(Schema.fromJsonString(HistoryFetchInput), {
      onExcessProperty: "error",
    })(json).pipe(
      // Without the reason: it can quote what stood there, the key among it.
      Effect.mapError(
        () =>
          new FetchRefused({
            message: `stdin has to hold one JSON object with exactly these fields, each valid: ${FIELDS}`,
          })
      )
    )
  )
);

/**
 * The key the gateway makes its ids with. Where a secret holds it, the command joins the engine for as long as
 * it takes to read it, under a name of its own that the secret lists as a reader.
 */
const idKeyLayer = Layer.unwrap(
  Effect.gen(function* idKeyOf() {
    if ((yield* HistoryIdSecretName) === undefined) {
      return Layer.empty;
    }
    if ((process.env.III_URL ?? "") === "") {
      return yield* new FetchRefused({
        message: "Set III_URL: the key for the ids is a secret on that engine",
      });
    }
    const key = yield* resolveHistoryIdKey().pipe(
      Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 5 }),
      Effect.provide(
        layer({
          description: "One import of the gateway's usage history.",
          name: "gateway-history",
          telemetry: false,
          version: manifest.version,
        })
      )
    );
    return Layer.succeed(HistoryIdKey)(key);
  })
);

/** The command: 0 once all is there, 1 with one line that says why not. */
export const runHistoryFetch = Effect.gen(function* command() {
  const input = yield* given;
  const path = yield* HistoryFile;
  yield* Console.error(`Writing to ${path}`);
  const { firstAt, lastAt, rows } = yield* fetchHistory(input).pipe(
    Effect.provide(
      Layer.mergeAll(
        // The gateway beside it may compact the file, which takes a while.
        HistoryStore.layer.pipe(
          Layer.provide(Layer.succeed(HistoryBusyTimeout)(120_000))
        ),
        FetchHttpClient.layer,
        idKeyLayer
      )
    )
  );
  yield* Console.log(`${rows} requests, ${firstAt ?? "-"} to ${lastAt ?? "-"}`);
}).pipe(
  Effect.tapError(({ message }) => Console.error(message)),
  Effect.match({ onFailure: () => 1, onSuccess: () => 0 })
);
