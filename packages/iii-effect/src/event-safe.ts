// A wide event made safe to leave the process (evlog's enrich hook): JSON-safe, this host's paths
// out of its error, capped in size.
import type { EnrichContext } from "evlog";

import { cleanPaths } from "./host-paths.ts";

/** A plain object, not an array. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Large enough for a real event, small enough that one runaway field cannot flood the logs.
export const MAX_EVENT_BYTES = 64 * 1024;
const MAX_DEPTH = 12;
// What a truncated event keeps: enough to find it, count it and follow its trace.
const CORE_KEYS = [
  "action",
  "duration",
  "durationMs",
  "environment",
  "error",
  "failure",
  "iii",
  "level",
  "outcome",
  "parentSpanId",
  "service",
  "session",
  "spanId",
  "status",
  "timestamp",
  "traceId",
] as const;
// What an event keeps when even its shortened core fields are too big.
const MINIMAL_KEYS = [
  "action",
  "durationMs",
  "failure",
  "level",
  "outcome",
  "service",
  "spanId",
  "timestamp",
  "traceId",
] as const;

const readable = (value: object, key: string): unknown => {
  try {
    const child: unknown = Reflect.get(value, key);
    return child;
  } catch {
    // A getter that throws.
    return "[Unreadable]";
  }
};

/**
 * A JSON-safe copy: BigInt as a string, cycles and depth cut, functions and symbols dropped,
 * throwing getters read as `[Unreadable]`. The same object reached twice (not a cycle) is copied
 * twice.
 */
export const jsonSafe = (
  value: unknown,
  ancestors = new WeakSet<object>(),
  depth = 0
): unknown => {
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "function" || typeof value === "symbol") {
    return undefined;
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (ancestors.has(value) || depth > MAX_DEPTH) {
    return "[Truncated]";
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => jsonSafe(item, ancestors, depth + 1) ?? null);
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      const safe = jsonSafe(readable(value, key), ancestors, depth + 1);
      if (safe !== undefined) {
        out[key] = safe;
      }
    }
    return out;
  } catch {
    // A proxy whose keys cannot be listed.
    return "[Unreadable]";
  } finally {
    ancestors.delete(value);
  }
};

/** Every string in `value` with this host's paths taken out. */
const withoutPaths = (value: unknown): unknown => {
  if (typeof value === "string") {
    return cleanPaths(value);
  }
  if (Array.isArray(value)) {
    return value.map(withoutPaths);
  }
  return isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).map(([key, child]) => [key, withoutPaths(child)])
      )
    : value;
};

// A core field kept on an oversized event keeps at most this much of each string.
const MAX_CORE_STRING = 2048;

const shorten = (value: unknown): unknown => {
  if (typeof value === "string") {
    return value.length > MAX_CORE_STRING
      ? `${value.slice(0, MAX_CORE_STRING)}…[${value.length - MAX_CORE_STRING} more characters]`
      : value;
  }
  if (Array.isArray(value)) {
    return value.map(shorten);
  }
  return isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).map(([key, child]) => [key, shorten(child)])
      )
    : value;
};

const sizeOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/**
 * The event made JSON-safe and capped at `MAX_EVENT_BYTES`: an oversized event keeps its core
 * fields, each string in them shortened, and lists the fields it dropped. Its `error` (message,
 * stack, cause) loses this host's paths here, the one place an event's error is cleaned.
 */
export const safeEvent = (
  event: Record<string, unknown>
): Record<string, unknown> => {
  const safe = jsonSafe(event);
  const record = isRecord(safe) ? safe : {};
  if ("error" in record) {
    record.error = withoutPaths(record.error);
  }
  const bytes = sizeOf(record);
  if (bytes <= MAX_EVENT_BYTES) {
    return record;
  }
  const core: Record<string, unknown> = Object.fromEntries(
    CORE_KEYS.filter((key) => key in record).map((key) => [
      key,
      shorten(record[key]),
    ])
  );
  const dropped = Object.keys(record).filter((key) => !(key in core));
  const capped = { ...core, truncated: { bytes, dropped } };
  if (sizeOf(capped) <= MAX_EVENT_BYTES) {
    return capped;
  }
  // Still too big (a huge list in a core field): keep only what finds and counts the event.
  const minimal = Object.fromEntries(
    MINIMAL_KEYS.filter((key) => key in core).map((key) => [key, core[key]])
  );
  return {
    ...minimal,
    truncated: {
      bytes,
      dropped: Object.keys(record).filter((key) => !(key in minimal)),
    },
  };
};

/** evlog `enrich` hook: replace the event, in place, with its safe form before any output or drain. */
export const prepareEvent = ({
  event,
}: {
  readonly event: EnrichContext["event"];
}): void => {
  const safe = safeEvent(event);
  for (const key of Object.keys(event)) {
    Reflect.deleteProperty(event, key);
  }
  Object.assign(event, safe);
};
