// The worker's Effect tracer: OpenTelemetry's, with every span's failure cleaned before it is
// recorded. A failed span records `exception.stacktrace`, and Effect adds each span's call site,
// with this host's absolute paths. Cleaned here, it holds for every span in the worker, including
// a handler's own `Effect.withSpan`: an expected failure is recorded with its tag and message and
// no stack; a defect keeps its stack, without this host's paths.
import * as OtelTracer from "@effect/opentelemetry/OtelTracer";
import { Cause, Effect, Exit, Layer, Predicate, Tracer } from "effect";

import { messageOf } from "./errors.ts";
import { cleanPaths } from "./host-paths.ts";
import { defectOf } from "./wire.ts";

const tagOf = (failure: unknown) =>
  Predicate.hasProperty(failure, "_tag") && typeof failure._tag === "string"
    ? failure._tag
    : "Failure";

const expectedForSpan = (failure: unknown): Error => {
  const own = failure instanceof Error ? messageOf(failure) : "";
  const error = new Error(own === "" ? tagOf(failure) : own);
  error.name = tagOf(failure);
  Reflect.deleteProperty(error, "stack");
  return error;
};

const defectForSpan = (defect: unknown): Error => {
  const raw = defectOf(defect);
  const error = new Error(cleanPaths(raw.message));
  error.name = raw.name;
  if (raw.stack === undefined) {
    Reflect.deleteProperty(error, "stack");
  } else {
    error.stack = cleanPaths(raw.stack);
  }
  return error;
};

/**
 * The exit a span records: each failure rebuilt as a fresh cause, without the annotations Effect
 * renders as call sites, an expected failure without a stack, a defect without host paths.
 */
export const cleanExit = (
  exit: Exit.Exit<unknown, unknown>
): Exit.Exit<unknown, unknown> => {
  if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) {
    return exit;
  }
  const reasons = exit.cause.reasons.flatMap((reason) => {
    if (Cause.isFailReason(reason)) {
      return [Cause.fail(expectedForSpan(reason.error))];
    }
    if (Cause.isDieReason(reason)) {
      return [Cause.die(defectForSpan(reason.defect))];
    }
    return [];
  });
  let cleaned: Cause.Cause<unknown> = Cause.empty;
  for (const cause of reasons) {
    cleaned = Cause.combine(cleaned, cause);
  }
  return Exit.failCause(cleaned);
};

/** `inner` with `cleanExit` applied to every span it ends. */
export const cleaning = (inner: Tracer.Tracer): Tracer.Tracer =>
  Tracer.make({
    context: inner.context,
    span: (options) => {
      const span = inner.span(options);
      const end = span.end.bind(span);
      span.end = (endTime, exit) => {
        end(endTime, cleanExit(exit));
      };
      return span;
    },
  });

/** The `OtelTracer` in the context as the Effect tracer, its failures cleaned. */
export const cleanTracer = Layer.effect(
  Tracer.Tracer,
  OtelTracer.make.pipe(Effect.map(cleaning))
);

/** OpenTelemetry's global tracer as the Effect tracer, its failures cleaned. */
export const tracerLayer = cleanTracer.pipe(
  Layer.provideMerge(OtelTracer.layerGlobalTracer)
);
