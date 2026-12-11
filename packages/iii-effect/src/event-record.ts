// A prepared wide event sent to the engine as an OpenTelemetry log record in its own trace.
import { SeverityNumber, getLogger } from "@iii-dev/helpers/observability";
import { ROOT_CONTEXT, TraceFlags, trace } from "@opentelemetry/api";
import type { DrainContext, WideEvent } from "evlog";

import { jsonSafe } from "./event-safe.ts";
import { isRecord } from "./is-record.ts";

const SEVERITY: Record<string, SeverityNumber> = {
  debug: SeverityNumber.DEBUG,
  error: SeverityNumber.ERROR,
  fatal: SeverityNumber.FATAL,
  info: SeverityNumber.INFO,
  trace: SeverityNumber.TRACE,
  warn: SeverityNumber.WARN,
};

type Attribute = string | number | boolean;

/** Nested fields as dotted attributes (`iii.function`). */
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
      out[path] = JSON.stringify(jsonSafe(child));
    }
  }
  return out;
};

// Only these become attributes, to group and filter by; the whole event is the body.
const ATTRIBUTE_KEYS = ["action", "failure", "iii", "outcome", "session"];

const isTraceId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{32}$/u.test(value);
const isSpanId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{16}$/u.test(value);

/**
 * A prepared wide event (see `prepareEvent`) as an OpenTelemetry log record: the whole event in
 * the body, its key fields as attributes.
 */
export const toLogRecord = (event: WideEvent) => {
  const safe: Record<string, unknown> = event;
  const { traceId, spanId } = safe;
  const context =
    isTraceId(traceId) && isSpanId(spanId)
      ? trace.setSpanContext(ROOT_CONTEXT, {
          spanId,
          traceFlags: TraceFlags.SAMPLED,
          traceId,
        })
      : undefined;
  const keyFields = Object.fromEntries(
    ATTRIBUTE_KEYS.filter((key) => key in safe).map((key) => [key, safe[key]])
  );
  const level = typeof safe.level === "string" ? safe.level : "info";
  const timestamp = new Date(String(safe.timestamp));
  return {
    attributes: { ...flatten(keyFields), "evlog.wide_event": true },
    body: JSON.stringify(safe),
    severityNumber: SEVERITY[level] ?? SeverityNumber.INFO,
    severityText: level.toUpperCase(),
    timestamp: Number.isNaN(timestamp.getTime()) ? new Date() : timestamp,
    ...(context === undefined ? {} : { context }),
  };
};

/**
 * evlog drain into the engine's observability: the SDK's OpenTelemetry log exporter carries the
 * record to the engine, which stores it (`engine::logs::list`) and shows it in the console.
 * With OpenTelemetry off there is no exporter, and evlog's own console output is the only copy.
 * An event that cannot be turned into a record still arrives, as its core fields and the reason.
 */
export const engineDrain = ({ event }: DrainContext): void => {
  const logger = getLogger();
  if (!logger) {
    return;
  }
  try {
    logger.emit(toLogRecord(event));
  } catch (error) {
    logger.emit({
      attributes: { "evlog.drain_error": true, "evlog.wide_event": true },
      body: JSON.stringify({
        action: String(event.action),
        drainError: String(error),
        level: "error",
        traceId: String(event.traceId),
      }),
      severityNumber: SeverityNumber.ERROR,
      severityText: "ERROR",
      timestamp: new Date(),
    });
  }
};
