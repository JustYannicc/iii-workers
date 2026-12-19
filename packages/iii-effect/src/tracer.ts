// The worker's Effect tracer: OpenTelemetry's, with every span's failure cleaned before it is
// recorded. A failed span records `exception.stacktrace`, and Effect adds each span's call site,
// with this host's absolute paths. Cleaned here, it holds for every span in the worker, including
// a handler's own `Effect.withSpan`: an expected failure is recorded with its tag and message and
// no stack; a defect keeps its stack, without this host's paths.
import * as OtelTracer from "@effect/opentelemetry/OtelTracer";
import { Cause, Effect, Exit, Layer, Option, Schema, Tracer } from "effect";

import {
  expectedError,
  failureIdentity,
  FailureIdentitySourceSchema,
} from "./errors.ts";
import { cleanPaths } from "./host-paths.ts";
import { defectOf } from "./wire.ts";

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
      const source = Option.getOrUndefined(
        Schema.decodeUnknownOption(FailureIdentitySourceSchema)(reason.error)
      );
      const error = expectedError(source);
      return [Cause.fail(error)];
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

// Effect SQL adds the compiled statement even when SDK payload tracing is off.
// OpenTelemetry records each attribute as it is set, before the span ends.
const sqlPayload =
  /^db\.(?:statement|query\.text|(?:(?:query|operation|sql)\.)?parameters?)(?:\.|$)/u;

/** Omit SQL payloads at the point of recording and clean failures at span end. */
export const cleaning = (inner: Tracer.Tracer): Tracer.Tracer =>
  Tracer.make({
    context: inner.context,
    span: (options) => {
      const span = inner.span(options);
      const attribute = span.attribute.bind(span);
      span.attribute = (key, value) => {
        if (!sqlPayload.test(key)) {
          attribute(key, value);
        }
      };
      const end = span.end.bind(span);
      span.end = (endTime, exit) => {
        if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
          for (const reason of exit.cause.reasons) {
            if (Cause.isFailReason(reason)) {
              const source = Option.getOrUndefined(
                Schema.decodeUnknownOption(FailureIdentitySourceSchema)(
                  reason.error
                )
              );
              const identity = failureIdentity(source);
              attribute("error.type", identity.tag);
              attribute("error.code", identity.code);
            }
          }
        }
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
