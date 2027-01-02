// Kiwi writes the names, descriptions and schemas of its tools and can change them at any time. So the
// operator has them read once and names their checksum: while iii shows anything else, no search goes
// out.
import { createHash } from "node:crypto";

import {
  Array as Arr,
  Context,
  Effect,
  Layer,
  Predicate,
  Schema,
} from "effect";
import { EvlogLogger, call, implement } from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";
import { defineFunction } from "iii-effect/contract";
import { canonicalJson } from "person-approval/canonical";

import { FlightSearchFailed, kiwiTools } from "./contracts.ts";

const PREFIX = "mcp::kiwi::";
/** As many as one `engine::functions::info` takes. */
const BATCH = 32;

const list = defineFunction({
  id: "engine::functions::list",
  description: "List functions by what their id starts with.",
  input: Schema.Struct({
    include_internal: Schema.Boolean,
    prefix: Schema.String,
  }),
  output: Schema.Struct({
    functions: Schema.Array(Schema.Struct({ function_id: Schema.String })),
  }),
});
// What a caller reads of a function. A field iii renames changes the checksum too.
const Shown = Schema.Struct({
  function_id: Schema.String,
  description: Schema.optionalKey(Schema.Json),
  metadata: Schema.optionalKey(Schema.Json),
  request_schema: Schema.optionalKey(Schema.Json),
  response_schema: Schema.optionalKey(Schema.Json),
});
const describe = defineFunction({
  id: "engine::functions::info",
  description: "Describe functions.",
  input: Schema.Struct({ function_ids: Schema.Array(Schema.String) }),
  output: Schema.Struct({ functions: Schema.Array(Shown) }),
});

/** The checksum of the text that was read; undefined where nobody asked for the comparison. */
export class ReadText extends Context.Service<
  ReadText,
  {
    readonly sha256: string | undefined;
    /** Metadata the installation adds to Kiwi's tools itself, each as a path of keys joined by dots. */
    readonly ownMetadata: readonly string[];
  }
>()("flights/ReadText") {
  /** From the worker's environment: a setting could be changed by any caller of `configuration::set`. */
  static readonly environment = Layer.sync(ReadText, () => ({
    ownMetadata: (process.env.FLIGHTS_KIWI_TOOLS_OWN_METADATA ?? "")
      .split(",")
      .map((path) => path.trim())
      .filter((path) => path !== ""),
    sha256: process.env.FLIGHTS_KIWI_TOOLS_SHA256,
  }));
}

const isJsonObject = (
  value: Schema.Json | undefined
): value is Schema.JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value);

/** What an installation adds itself is a checksum or a hash; anything else could be a text. */
const isHash = Schema.is(
  Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u))
);

/** `value` without the hash at `path`, if there is one. */
const without = (
  value: Schema.JsonObject,
  [key, ...deeper]: readonly string[]
): Schema.JsonObject =>
  Object.fromEntries(
    Object.entries(value).flatMap(([name, inner]) => {
      if (name !== key) {
        return [[name, inner]];
      }
      if (deeper.length === 0) {
        return isHash(inner) ? [] : [[name, inner]];
      }
      return [[name, isJsonObject(inner) ? without(inner, deeper) : inner]];
    })
  );

const comparable = (
  shown: typeof Shown.Type,
  ownMetadata: readonly string[]
) => {
  let { metadata } = shown;
  if (!isJsonObject(metadata)) {
    return shown;
  }
  for (const path of ownMetadata) {
    metadata = without(metadata, path.split("."));
  }
  return { ...shown, metadata };
};

const compared = (sha256: string, read: string | undefined) => {
  if (read === undefined) {
    return "not_compared";
  }
  return sha256 === read ? "as_read" : "changed";
};

/** What iii shows of Kiwi's tools now, against the text that was read. */
export const look = Effect.gen(function* lookEffect() {
  const { ownMetadata, sha256: read } = yield* ReadText;
  const { functions } = yield* call(list, {
    include_internal: true,
    prefix: PREFIX,
  });
  const ids = functions.map((each) => each.function_id).toSorted();
  if (ids.length === 0) {
    return { state: "missing" as const, tools: 0 };
  }
  const shown = yield* Effect.forEach(Arr.chunksOf(ids, BATCH), (some) =>
    call(describe, { function_ids: some })
  );
  const rows = shown
    .flatMap((each) =>
      each.functions.map((one) => comparable(one, ownMetadata))
    )
    .toSorted((a, b) => (a.function_id < b.function_id ? -1 : 1));
  const sha256 = createHash("sha256").update(canonicalJson(rows)).digest("hex");
  return { sha256, state: compared(sha256, read), tools: ids.length } as const;
}).pipe(
  Effect.mapError(() => new FlightSearchFailed({ reason: "unavailable" }))
);

/** Nothing goes to Kiwi while its tools are not the ones that were read. */
export const onlyAsRead = Effect.gen(function* onlyAsReadEffect() {
  const { sha256 } = yield* ReadText;
  if (sha256 === undefined) {
    return;
  }
  const { state } = yield* look;
  if (state !== "as_read") {
    return yield* new FlightSearchFailed({
      reason: state === "changed" ? "changed" : "setup",
    });
  }
});

export const kiwiToolsLive = implement(kiwiTools, () => look);

/** Every hour, so that a change shows when nobody searches: the run fails. */
export const toolsJob = schedule(
  {
    cron: "23 * * * *",
    description:
      "Compares what iii shows of Kiwi.com's tools with the text that was read, and fails when it changed.",
    error: FlightSearchFailed,
    id: "flights::kiwi::compare",
    onBehalf: "nobody_else",
  },
  () =>
    Effect.gen(function* compareNow() {
      const log = yield* EvlogLogger;
      const { state, tools } = yield* look;
      log.set({ kiwi: { state, tools } });
      if (state === "changed") {
        return yield* new FlightSearchFailed({ reason: "changed" });
      }
    })
);
