// One wide event per invocation, built by evlog and sent to the engine as an OpenTelemetry log
// record in the invocation's trace, so the iii console shows it next to the trace.
import { SeverityNumber, getLogger } from "@iii-dev/helpers/observability";
import { ROOT_CONTEXT, TraceFlags, trace } from "@opentelemetry/api";
import { Cause, Effect, Exit, Option, Predicate } from "effect";
import type { DrainContext, WideEvent } from "evlog";
import { set, withLogger } from "evlog/effect";
import type { EvlogLogger } from "evlog/effect";
import type { InvocationContext } from "iii-sdk";

export interface InvocationInfo {
  readonly functionId: string;
  readonly workerName: string;
  readonly invocation: InvocationContext | undefined;
}

const outcomeOf = (exit: Exit.Exit<unknown, unknown>): string => {
  if (Exit.isSuccess(exit)) {
    return "success";
  }
  return Cause.hasInterruptsOnly(exit.cause) ? "interrupted" : "failure";
};

// A typed failure's tag, so failures can be counted and filtered by kind.
const failureOf = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) {
    return {};
  }
  const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
  return Predicate.hasProperty(error, "_tag") && typeof error._tag === "string"
    ? { failure: error._tag }
    : {};
};

const callerOf = (invocation: InvocationContext | undefined) => {
  const caller = invocation?.caller;
  if (caller === undefined) {
    return {};
  }
  return {
    caller: {
      function: caller.function_id,
      invocation: caller.invocation_id,
      worker: caller.worker_name,
    },
  };
};

/**
 * Run `self` as the wide event of one invocation: evlog's `withLogger` opens it in a span named
 * after the function, the handler adds fields through `EvlogLogger`, and the outcome closes it.
 */
export const asWideEvent =
  (info: InvocationInfo) =>
  <A, E, R>(
    self: Effect.Effect<A, E, R>
  ): Effect.Effect<A, E, Exclude<R, EvlogLogger>> =>
    self.pipe(
      Effect.onExit((exit) =>
        set({ outcome: outcomeOf(exit), ...failureOf(exit) })
      ),
      withLogger(info.functionId, {
        fields: {
          iii: {
            function: info.functionId,
            invocation: info.invocation?.invocation_id,
            worker: info.workerName,
            ...callerOf(info.invocation),
          },
        },
      })
    );

const SEVERITY: Record<string, SeverityNumber> = {
  debug: SeverityNumber.DEBUG,
  error: SeverityNumber.ERROR,
  fatal: SeverityNumber.FATAL,
  info: SeverityNumber.INFO,
  trace: SeverityNumber.TRACE,
  warn: SeverityNumber.WARN,
};

type Attribute = string | number | boolean;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Nested fields as dotted attributes (`iii.function`), which the engine's log store can filter on. */
export const flatten = (
  value: Record<string, unknown>,
  prefix = "",
  out: Record<string, Attribute> = {}
): Record<string, Attribute> => {
  for (const [key, child] of Object.entries(value)) {
    const path = prefix === "" ? key : `${prefix}.${key}`;
    if (child === undefined || child === null) {
      continue;
    }
    if (
      typeof child === "string" ||
      typeof child === "number" ||
      typeof child === "boolean"
    ) {
      out[path] = child;
    } else if (isRecord(child) && Object.keys(child).length > 0) {
      flatten(child, path, out);
    } else {
      out[path] = JSON.stringify(child);
    }
  }
  return out;
};

const isTraceId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{32}$/u.test(value);
const isSpanId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{16}$/u.test(value);

/** The wide event as an OpenTelemetry log record: the whole event in the body, its fields as attributes. */
export const toLogRecord = (event: WideEvent) => {
  const { traceId, spanId } = event;
  const context =
    isTraceId(traceId) && isSpanId(spanId)
      ? trace.setSpanContext(ROOT_CONTEXT, {
          spanId,
          traceFlags: TraceFlags.SAMPLED,
          traceId,
        })
      : undefined;
  const attributes: Record<string, Attribute> = {
    ...flatten(event),
    "evlog.wide_event": true,
  };
  return {
    attributes,
    body: JSON.stringify(event),
    severityNumber: SEVERITY[event.level] ?? SeverityNumber.INFO,
    severityText: event.level.toUpperCase(),
    timestamp: new Date(event.timestamp),
    ...(context === undefined ? {} : { context }),
  };
};

/**
 * evlog drain into the engine's observability: the SDK's OpenTelemetry log exporter carries the
 * record to the engine, which stores it (`engine::logs::list`) and shows it in the console.
 * With OpenTelemetry off there is no exporter, and evlog's own console output is the only copy.
 */
export const engineDrain = ({ event }: DrainContext): void => {
  getLogger()?.emit(toLogRecord(event));
};
