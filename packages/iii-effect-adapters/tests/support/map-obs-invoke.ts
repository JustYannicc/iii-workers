// One served function, called once on `testWorker`, with its wide events collected: the seam the
// map-observability tests read what Effect's logging, reporting and tracing leave on an invocation.
import { Effect, Layer, Schema } from "effect";
import type { Exit } from "effect";
import type { WideEvent } from "evlog";
import { call, defineFunction, implement, serve } from "iii-effect";
import type { EvlogLogger } from "iii-effect";

import { testWorker } from "./test-worker.ts";

const Lines = Schema.Array(
  Schema.Struct({ level: Schema.String, message: Schema.String })
);

/** The `Effect.log*` lines on a wide event, as evlog records them in `requestLogs`. */
export const linesOf = (event: Record<string, unknown>): typeof Lines.Type =>
  Schema.decodeUnknownSync(Lines)(event.requestLogs ?? []);

export class Refused extends Schema.TaggedError<Refused>()("Refused", {
  reason: Schema.String,
}) {}

const probe = defineFunction({
  description: "Runs the test's body as its handler.",
  error: Refused,
  id: "test-worker::probe",
  input: Schema.Struct({}),
  output: Schema.Struct({}),
});

export interface InvokeOptions {
  /** A layer provided to `serve`, so the handler runs inside it (a logger, error reporters). */
  readonly around?: Layer.Layer<never>;
}

/** Serve `body` as a handler, call it once, and return the call's exit and the wide events. */
export const invoke = async (
  body: Effect.Effect<unknown, Refused, EvlogLogger>,
  options: InvokeOptions = {}
): Promise<{
  readonly events: readonly Record<string, unknown>[];
  readonly exit: Exit.Exit<unknown, unknown>;
}> => {
  const events: WideEvent[] = [];
  const served = serve(implement(probe, () => Effect.as(body, {})));
  const worker = (
    options.around === undefined
      ? served
      : served.pipe(Layer.provide(options.around))
  ).pipe(
    Layer.provideMerge(
      testWorker({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const exit = await Effect.runPromiseExit(
    call(probe, {}).pipe(Effect.provide(worker))
  );
  // Read once the layer has closed: the event of the call is emitted when it ends.
  return { events: events.map((event) => ({ ...event })), exit };
};
