// From a log record the engine stored to a wide event worth keeping. A wide event is recognised
// by the mark iii-effect puts on every one it sends (the attribute `evlog.wide_event`) and by a
// body that is a JSON object; every other log record is left alone.
import type { KeyObject } from "node:crypto";

import { Schema } from "effect";

import { verified } from "./admin-record.ts";
import { MAX_TIME } from "./db.ts";
import { isRecord, parseObject, withoutFields } from "./facts.ts";
import type { Incoming } from "./writer.ts";

/** The attribute iii-effect's engine drain sets on each wide event. */
export const WIDE_EVENT_MARK = "evlog.wide_event";

// The producer caps an event at 64 KiB; anything far past that is not one of ours.
const MAX_BODY_CHARS = 512 * 1024;
// A clock that is a little ahead is believed; an event from further in the future is stored as
// arriving now, so it cannot sit past every newer event.
const MAX_AHEAD_MS = 5 * 60_000;

const timeOfRecord = (
  record: Record<string, unknown>,
  event: Record<string, unknown>,
  now: number
): number => {
  const nanos = record.timestamp_unix_nano;
  // Nanoseconds arrive as a JSON number, exact only to a few hundred of them: rounded, a
  // millisecond stays the millisecond it was.
  const fromRecord =
    typeof nanos === "number" && nanos > 0
      ? Math.round(nanos / 1e6)
      : Number.NaN;
  const fromEvent =
    typeof event.timestamp === "string"
      ? Date.parse(event.timestamp)
      : Number.NaN;
  // The record's time, else the event's own, else now. A time before 1970 or beyond what an id
  // holds is not believed: stored under it, the event could never be read back.
  const time = [fromRecord, fromEvent].find(
    (candidate) => candidate >= 0 && candidate <= MAX_TIME
  );
  return time === undefined || time > now + MAX_AHEAD_MS ? now : time;
};

/** Which worker an event says it is from: `iii.worker`, as iii-effect writes it, else `service`. */
const workerOf = (event: Record<string, unknown>): unknown =>
  isRecord(event.iii) && event.iii.worker !== undefined
    ? event.iii.worker
    : event.service;

/** Why a record is not kept. */
export type Skipped = "not-wide" | "unreadable" | "own";

/**
 * The wide event in a log record, without the fields `neverStored` names, or why the record is
 * not kept (`not-wide`: an ordinary log line; `unreadable`: marked as a wide event, but not a
 * JSON object; `own`: an event of the worker `own` names, which is this one).
 */
export const wideEventOf = (
  record: unknown,
  {
    neverStored,
    adminKey,
    now,
    own,
  }: {
    readonly adminKey?: KeyObject | undefined;
    readonly neverStored: (field: string) => boolean;
    /** Unix milliseconds. */
    readonly now: number;
    readonly own?: string | undefined;
  }
): Incoming | Skipped => {
  if (!isRecord(record) || !isRecord(record.attributes)) {
    return "not-wide";
  }
  if (record.attributes[WIDE_EVENT_MARK] !== true) {
    return "not-wide";
  }
  const { body } = record;
  if (typeof body !== "string" || body.length > MAX_BODY_CHARS) {
    return "unreadable";
  }
  if (adminKey !== undefined) {
    const proof = record.attributes["admin.proof"];
    if (!Schema.is(Schema.String)(proof)) {
      return "unreadable";
    }
    const event = verified(adminKey, body, proof);
    if (
      event === undefined ||
      event.at > MAX_TIME ||
      event.at > now + MAX_AHEAD_MS
    ) {
      return "unreadable";
    }
    // Only the signed time and canonical body participate in replay detection.
    return {
      event: withoutFields(event, neverStored).event,
      raw: body,
      time: event.at,
    };
  }
  const parsed = parseObject(body);
  if (parsed === undefined) {
    return "unreadable";
  }
  if (own !== undefined && workerOf(parsed) === own) {
    return "own";
  }
  return {
    event: withoutFields(parsed, neverStored).event,
    raw: body,
    time: timeOfRecord(record, parsed, now),
  };
};
