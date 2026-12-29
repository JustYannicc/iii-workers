// `node dist/index.js history fetch`, run by whoever runs this worker, on its machine and as its user, with
// the worker's GATEWAY_* environment: one import from Manager Plus with an admin key that is stored nowhere.
// No function of the engine does it. The gateway serves what it wrote from a source without a key.
import { text } from "node:stream/consumers";

import { Console, Data, Effect, Layer, Schedule, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { asUnit, layer } from "iii-effect";

import manifest from "../../package.json" with { type: "json" };
import { requireHistoryOrigin } from "../destinations.ts";
import { HistoryPricesUrl } from "../environment.ts";
import { HistorySource, historySettings } from "./history-settings.ts";
import { HistoryStore } from "./history-store.ts";
import { historySource, syncSource } from "./history-sync.ts";

class FetchRefused extends Data.TaggedError("FetchRefused")<{
  readonly why: string;
}> {
  override get message() {
    return this.why;
  }
}

/** What stands on stdin, as one JSON object. The limits have the gateway's own defaults. */
export const HistoryFetchInput = Schema.Struct({
  ...historySettings,
  adminKey: Schema.RedactedFromValue(
    Schema.String.check(Schema.isMinLength(1))
  ),
  instance: Schema.NonEmptyString,
  requestSeconds: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: 120 })
  ),
  timeZone: Schema.NonEmptyString,
  url: HistorySource.fields.url,
});

/** A source that does not answer is asked again for this long before the command gives up. */
const again = { spaced: "30 seconds", times: 40 } as const;

/**
 * Import until nothing is missing. It goes on where an earlier one stopped, waits out a source that is
 * away for a while, and stops at once when the key is refused.
 */
export const fetchHistory = (given: typeof HistoryFetchInput.Type) =>
  Effect.gen(function* fetchOnce() {
    const { adminKey, instance: name, url, ...config } = given;
    yield* requireHistoryOrigin(name, url);
    const source = historySource(name, url);
    const refusedKeys = new Map<string, string>();
    yield* syncSource({
      adminKey: { label: "given once", read: Effect.succeed(adminKey) },
      // No gateway waits behind it, so it needs no pause between two parts.
      config: { ...config, historyMaxPagesPerSync: Number.MAX_SAFE_INTEGER },
      name,
      reconcile: true,
      refusedKeys,
      source,
      url,
    }).pipe(
      Effect.retry({
        schedule: Schedule.spaced(again.spaced),
        times: again.times,
        while: () => !refusedKeys.has(source),
      })
    );
    const store = yield* HistoryStore;
    return yield* store("status", {
      pricesUrl: yield* HistoryPricesUrl,
      source,
      timeZone: config.timeZone,
    });
  });

const given = Effect.tryPromise({
  catch: () => new FetchRefused({ why: "stdin could not be read" }),
  try: async () => await text(process.stdin),
}).pipe(
  Effect.flatMap(
    Schema.decodeUnknownEffect(Schema.fromJsonString(HistoryFetchInput))
  ),
  // Without the reason: it can quote what stood there, the key among it.
  Effect.mapError(
    () =>
      new FetchRefused({
        why: "stdin has to hold one JSON object with adminKey, instance, url, timeZone and requestSeconds",
      })
  )
);

/** The command: 0 once all is there, 1 with one line that says why not. */
export const runHistoryFetch = given.pipe(
  Effect.flatMap(fetchHistory),
  Effect.flatMap(({ firstAt, lastAt, rows }) =>
    Console.log(`${rows} requests, ${firstAt ?? "-"} to ${lastAt ?? "-"}`)
  ),
  asUnit("gateway history fetch", {}),
  Effect.provide(
    HistoryStore.layer.pipe(
      Layer.provideMerge(FetchHttpClient.layer),
      Layer.provideMerge(
        // Joined under a name of its own, only to read the key for the ids: the secret lists it as a reader.
        layer({
          description: "One import of the gateway's usage history.",
          name: "gateway-history",
          telemetry: false,
          version: manifest.version,
        })
      )
    )
  ),
  Effect.tapError(({ message }) => Console.error(message)),
  Effect.match({ onFailure: () => 1, onSuccess: () => 0 })
);
