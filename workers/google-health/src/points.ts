// Reading one Google Health data point: its payload, times, origin and a stable key. Google writes
// int64 values as JSON strings and offsets as durations ("-14400s"); both are read here once.
import { createHash } from "node:crypto";

import { Predicate, Schema } from "effect";
import { Instant } from "health/contracts";
import type { Origin } from "health/contracts";

import { payloadField } from "./types.ts";

export type Json = Readonly<Record<string, unknown>>;

/** A data point as the API answers it: `name`, `dataSource`, and one payload field. */
export type Point = Json;

/** An object, or undefined for anything else. */
export const asJson = (value: unknown): Json | undefined =>
  Predicate.isObject(value) && !Array.isArray(value) ? value : undefined;

export const objectAt = (
  value: unknown,
  ...keys: string[]
): Json | undefined => {
  let inner = value;
  for (const key of keys) {
    inner = Predicate.hasProperty(inner, key) ? inner[key] : undefined;
  }
  return asJson(inner);
};

/** The objects in an array field; anything else in it is skipped. */
export const listAt = (value: Json | undefined, key: string): Json[] => {
  const inner = value?.[key];
  return Array.isArray(inner)
    ? inner.flatMap((each: unknown) => {
        const item = asJson(each);
        return item === undefined ? [] : [item];
      })
    : [];
};

export const textAt = (
  value: Json | undefined,
  key: string
): string | undefined => {
  const inner = value?.[key];
  return typeof inner === "string" && inner !== "" ? inner : undefined;
};

/** A number, or an int64 written as a string; undefined for anything else. */
export const numberAt = (
  value: Json | undefined,
  key: string
): number | undefined => {
  const inner = value?.[key];
  if (typeof inner === "string" && inner.trim() !== "") {
    return numberAt({ [key]: Number(inner) }, key);
  }
  return typeof inner === "number" && Number.isFinite(inner)
    ? inner
    : undefined;
};

export const isInstant = Schema.is(Instant);

/** "-14400s" → -240 minutes east of UTC; undefined when it is not a whole minute in range. */
export const offsetOf = (duration: string | undefined): number | undefined => {
  const match = /^(?<seconds>-?\d+(?:\.\d+)?)s$/u.exec(duration ?? "");
  const minutes = Number(match?.groups?.seconds) / 60;
  return Number.isInteger(minutes) && minutes >= -720 && minutes <= 840
    ? minutes
    : undefined;
};

const pad = (value: number, width = 2) => String(value).padStart(width, "0");

/** `{ year, month, day }` → YYYY-MM-DD; undefined when incomplete. */
export const dateOf = (date: Json | undefined): string | undefined => {
  const year = numberAt(date, "year");
  const month = numberAt(date, "month");
  const day = numberAt(date, "day");
  return year === undefined ||
    month === undefined ||
    day === undefined ||
    year < 1 ||
    month < 1 ||
    day < 1
    ? undefined
    : `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
};

/** The local day of a moment at an offset, as YYYY-MM-DD. */
export const localDay = (instant: string, offset: number | undefined) =>
  new Date(Date.parse(instant) + (offset ?? 0) * 60_000)
    .toISOString()
    .slice(0, 10);

/** The day after (or `days` after) a YYYY-MM-DD day. */
export const addDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

export const payloadOf = (point: Point, type: string) =>
  objectAt(point, payloadField(type));

/** Where a point came from, in the API's own words. */
export interface Source {
  readonly platform?: string;
  readonly app?: string;
  readonly device?: string;
  readonly recording?: string;
}

export const sourceOf = (point: Point): Source => {
  const source = objectAt(point, "dataSource");
  const platform = textAt(source, "platform");
  const app = textAt(objectAt(source, "application"), "packageName");
  const device = textAt(objectAt(source, "device"), "displayName");
  const recording = textAt(source, "recordingMethod");
  return {
    ...(platform === undefined ? {} : { platform }),
    ...(app === undefined ? {} : { app }),
    ...(device === undefined ? {} : { device }),
    ...(recording === undefined ? {} : { recording }),
  };
};

const LABEL = 200;

/**
 * The health layer's origin: the device, and the platform with the app that wrote it, such as
 * `health_kit/com.google.android.apps.fitness` or `fitbit`. Points copied in from Apple Health
 * come with platform HEALTH_KIT, so they stay a source of their own.
 */
export const originOf = (point: Point): Origin | undefined => {
  const { app, device, platform } = sourceOf(point);
  const writer =
    platform === undefined
      ? app
      : `${platform.toLowerCase()}${app === undefined ? "" : `/${app}`}`;
  if (writer === undefined && device === undefined) {
    return undefined;
  }
  return {
    ...(writer === undefined ? {} : { app: writer.slice(0, LABEL) }),
    ...(device === undefined ? {} : { device: device.slice(0, LABEL) }),
  };
};

/**
 * A key the same every time the point is read: the point's own id where Google gives one
 * (sleep, exercise), else its type, time and origin. Never the user id in the point's name.
 */
export const keyOf = (point: Point, type: string, at: string) => {
  const id = textAt(point, "name")?.split("/").at(-1);
  if (id !== undefined) {
    return `${type}/${id}`.slice(0, LABEL);
  }
  const origin = originOf(point);
  const who = createHash("sha256")
    .update(`${origin?.app ?? ""}|${origin?.device ?? ""}`)
    .digest("hex")
    .slice(0, 12);
  return `${type}/${at}/${who}`.slice(0, LABEL);
};
