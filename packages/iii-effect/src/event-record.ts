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

// W3C ids: lowercase hex, never all zeros. Effect's tracer gives all-zero ids when the SDK runs
// without OpenTelemetry, and the engine would file every such event under that one trace.
export const isTraceId = (value: unknown): value is string =>
  typeof value === "string" && /^(?!0+$)[0-9a-f]{32}$/u.test(value);
const isSpanId = (value: unknown): value is string =>
  typeof value === "string" && /^(?!0+$)[0-9a-f]{16}$/u.test(value);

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

/** What the drain needs of the worker's client: a call sent without an answer, and the link. */
export interface EngineLogs {
  readonly send: CallVoid;
  readonly connected: () => boolean;
  /** How many times the connection has come back: a new value while down is a new outage. */
  readonly reconnects: () => number;
}

/**
 * How many events the drain hands the SDK while the connection is down. The SDK keeps them and
 * sends them when it is back, with no limit of its own; past this the newest are dropped and
 * counted. 1000 is what the engine keeps by default (`logs_max_count`).
 */
export const OUTAGE_LIMIT = 1000;

/**
 * evlog drain into the engine's logs: each event is one `engine::log::*` call through the worker's
 * own client, so it arrives whether or not the worker exports OpenTelemetry. The call is handed
 * over and not awaited (evlog waits for a drain before the invocation answers); one that fails is
 * reported on stderr. The engine stores it (`engine::logs::list`) and hands it to `observability::on-log`
 * observers. While the connection is down at most `limit` events per outage wait in the SDK; the
 * first event sent once it is back says how many were dropped (`iii.dropped`, in the event and on
 * the record), adding up back-to-back outages.
 */
export const engineDrain = (
  { connected, reconnects, send }: EngineLogs,
  limit = OUTAGE_LIMIT
) => {
  let waiting = 0;
  let outage = -1;
  let dropped = 0;
  const hand = async (functionId: string, payload: unknown) => {
    try {
      await send(functionId, payload);
    } catch (error) {
      console.error(`[iii-effect] ${functionId} failed:`, error);
    }
  };
  return ({ event }: DrainContext): void => {
    if (connected()) {
      waiting = 0;
      const lost = dropped;
      dropped = 0;
      if (lost === 0) {
        const { functionId, payload } = engineLogOf(event);
        void hand(functionId, payload);
        return;
      }
      const own = isRecord(event.iii) ? event.iii : undefined;
      const { functionId, payload } = engineLogOf({
        ...event,
        iii: { ...own, dropped: lost },
      });
      void hand(functionId, payload);
      return;
    }
    // The link can drop and come back with no event in between: a new reconnect count is a new outage.
    const current = reconnects();
    if (current !== outage) {
      outage = current;
      waiting = 0;
    }
    if (waiting >= limit) {
      dropped += 1;
      return;
    }
    waiting += 1;
    const { functionId, payload } = engineLogOf(event);
    void hand(functionId, payload);
  };
};
