// A prepared wide event sent to the engine's own log functions, in its own trace.
import type { DrainContext, LogLevel, WideEvent } from "evlog";

import { jsonSafe } from "./event-safe.ts";
import { isRecord } from "./is-record.ts";
import type { CallVoid } from "./sdk-client.ts";

// The engine has no `fatal`: such an event goes to `error`, and its own level stays in the data.
const LOG_FUNCTION: Record<LogLevel, string> = {
  debug: "engine::log::debug",
  error: "engine::log::error",
  fatal: "engine::log::error",
  info: "engine::log::info",
  trace: "engine::log::trace",
  warn: "engine::log::warn",
};

const isLogLevel = (level: string): level is LogLevel => level in LOG_FUNCTION;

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

// Only these become attributes, to group and filter by; the whole event is the message.
const ATTRIBUTE_KEYS = ["action", "failure", "iii", "outcome", "session"];

const isTraceId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{32}$/u.test(value);
const isSpanId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{16}$/u.test(value);

/** The call that stores one wide event: which `engine::log::*` function, and its input. */
export interface EngineLog {
  readonly functionId: string;
  readonly payload: {
    readonly message: string;
    readonly data: Record<string, Attribute>;
    readonly service_name?: string;
    readonly trace_id?: string;
    readonly span_id?: string;
  };
}

/**
 * A prepared wide event (see `prepareEvent`) as an `engine::log::*` call: the whole event as the
 * message, its key fields as the record's attributes. The engine stamps the record with the time
 * it receives the call and has no `fatal`, so the event's own `timestamp` and `level` are
 * attributes too.
 */
export const toEngineLog = (event: WideEvent): EngineLog => {
  const safe: Record<string, unknown> = event;
  const { traceId, spanId } = safe;
  const keyFields = Object.fromEntries(
    ATTRIBUTE_KEYS.filter((key) => key in safe).map((key) => [key, safe[key]])
  );
  const level = typeof safe.level === "string" ? safe.level : "info";
  return {
    functionId: isLogLevel(level) ? LOG_FUNCTION[level] : LOG_FUNCTION.info,
    payload: {
      data: {
        ...flatten(keyFields),
        "evlog.wide_event": true,
        level,
        timestamp: String(safe.timestamp),
      },
      message: JSON.stringify(safe),
      ...(typeof safe.service === "string"
        ? { service_name: safe.service }
        : {}),
      ...(isTraceId(traceId) && isSpanId(spanId)
        ? { span_id: spanId, trace_id: traceId }
        : {}),
    },
  };
};

/** What arrives when an event cannot be turned into a call: its core fields and the reason. */
const drainErrorLog = (event: WideEvent, error: unknown): EngineLog => ({
  functionId: LOG_FUNCTION.error,
  payload: {
    data: { "evlog.drain_error": true, "evlog.wide_event": true },
    message: JSON.stringify({
      action: String(event.action),
      drainError: String(error),
      level: "error",
      traceId: String(event.traceId),
    }),
  },
});

const engineLogOf = (event: WideEvent): EngineLog => {
  try {
    return toEngineLog(event);
  } catch (error) {
    return drainErrorLog(event, error);
  }
};

/**
 * evlog drain into the engine's logs: each event is one `engine::log::*` call through the worker's
 * own client, sent without waiting for an answer, so it arrives whether or not the worker exports
 * OpenTelemetry. The engine stores it (`engine::logs::list`) and hands it to `observability::on-log`
 * observers.
 */
export const engineDrain =
  (send: CallVoid) =>
  async ({ event }: DrainContext): Promise<void> => {
    const log = engineLogOf(event);
    await send(log.functionId, log.payload);
  };
