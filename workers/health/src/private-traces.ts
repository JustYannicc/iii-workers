// Health's values travel as parameters and rows of the `database` worker's calls, and iii's SDKs
// copy a call's input and output into the engine's traces unless the process that serves it says
// not to. Health keeps its own payloads out (`iii-effect/private`), but the database worker is another
// process. So at start health checks: it sends one query with a random marker as its parameter,
// reads back the trace of that query, and refuses to serve if the marker is in it.
import { randomUUID } from "node:crypto";

import { Duration, Effect, Schedule, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

import { DATABASE } from "./store.ts";

export class TracesHoldValues extends Schema.TaggedError<TracesHoldValues>()(
  "TracesHoldValues",
  { reason: Schema.String }
) {
  override get message() {
    return this.reason;
  }
}

/** The database worker's read, as the probe sends it. */
export const databaseQuery = defineFunction({
  description: "Runs a read-only statement.",
  id: "database::query",
  input: Schema.Struct({
    db: Schema.String,
    params: Schema.Array(Schema.String),
    sql: Schema.String,
  }),
  output: Schema.Struct({}),
});

/** One trace as the engine keeps it, spans and their events included. */
export const traceTree = defineFunction({
  description: "One trace with its spans, their attributes and events.",
  id: "engine::traces::tree",
  input: Schema.Struct({ trace_id: Schema.String }),
  output: Schema.Unknown,
});

export type Probe =
  | { readonly kind: "private" }
  | { readonly kind: "unchecked"; readonly reason: string };

// The database worker's own span of the call (its side, where its SDK puts the payload), not
// health's span of sending it, which is in the trace first.
const findsCall = (trace: string) => trace.includes("execute database::query");

/**
 * Sends the probe and reads its trace back. Fails with TracesHoldValues when the marker is in the
 * trace; answers `unchecked` with the reason when the engine keeps no trace to read (no memory
 * exporter) or the database span never arrives, so the caller can say it could not tell.
 */
export const probeTraces = (
  options: {
    readonly settle?: Duration.Input;
    readonly wait?: Duration.Input;
  } = {}
) =>
  Effect.gen(function* probeTracesRun() {
    const marker = `health-probe-${randomUUID()}`;
    const traceId = yield* Effect.withSpan("health.private-traces")(
      Effect.gen(function* probe() {
        const span = yield* Effect.currentSpan;
        yield* call(databaseQuery, {
          db: DATABASE,
          params: [marker],
          sql: "SELECT ? AS probe",
        });
        return span.traceId;
      })
    );
    const read = call(traceTree, { trace_id: traceId }).pipe(
      Effect.flatMap((tree) =>
        findsCall(JSON.stringify(tree))
          ? Effect.succeed(tree)
          : Effect.fail("not yet" as const)
      )
    );
    const tree = yield* read.pipe(
      Effect.retry({
        schedule: Schedule.spaced("250 millis"),
        times: Math.ceil(Duration.toMillis(options.wait ?? "10 seconds") / 250),
      }),
      Effect.result
    );
    if (tree._tag === "Failure") {
      return {
        kind: "unchecked",
        reason:
          tree.failure === "not yet"
            ? "the engine kept no span of the probe's database call"
            : `the engine's traces could not be read: ${tree.failure.message}`,
      } satisfies Probe;
    }
    // The span's events, where a payload rides, reach the engine a little after the span itself
    // (about 130 ms on an engine): read once more after they have had time to arrive.
    yield* Effect.sleep(options.settle ?? "2 seconds");
    const settled = yield* call(traceTree, { trace_id: traceId }).pipe(
      Effect.orElseSucceed(() => tree.success)
    );
    if (JSON.stringify(settled).includes(marker)) {
      return yield* new TracesHoldValues({
        reason:
          "the database worker copies call payloads into the engine's traces, so every health value would be kept there: start it with III_DISABLE_TRACE_PAYLOADS=1 in its environment",
      });
    }
    return { kind: "private" } satisfies Probe;
  });
