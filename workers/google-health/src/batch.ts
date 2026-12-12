// What one pull works with and what it has gathered so far, shared by the pass (pass.ts) and the
// backfill (backfill.ts), and how many records each kind of request can add to the answer.
import type { HealthRecord, Window } from "health/contracts";

import { dateOf, isInstant, objectAt, payloadOf, textAt } from "./points.ts";
import type { Json, Point } from "./points.ts";
import type { Pulled } from "./records.ts";
import type { Settings } from "./settings.ts";
import { layoutOf } from "./types.ts";
import { MOST_WORN, WORN_FROM } from "./wear.ts";
import type { Worn } from "./wear.ts";

/** The most records one answer carries: one engine message. */
export const MOST = 5000;
/** The most windows one answer declares, as the layer takes them. */
export const MOST_WINDOWS = 500;
/** Google answers at most 25 sleep or exercise sessions a page. */
const SESSIONS = 25;
/** Total calories are rolled up at most 14 days a request. */
export const ROLL_UP_DAYS = 14;

/** What one pull works with. */
export interface Context {
  readonly account: string | undefined;
  readonly now: number;
  readonly today: string;
  readonly earliest: string | undefined;
  readonly tuned: Settings;
}

/** What one pull has gathered so far. */
export interface Batch {
  account?: string;
  readonly records: HealthRecord[];
  readonly complete: Window[];
  readonly types: Record<string, number>;
  /** Requests sent so far. */
  requests: number;
  /** A pass's reads of one type's day begun on their first page in this batch: only they may be declared complete. */
  readonly whole: Set<string>;
  /** The read this answer's first request began, which had the whole answer to itself. */
  first?: string;
  /** Points that gave no record, by why: never which point, nor its value. */
  readonly skipped: Partial<Record<Skip, number>>;
  /** A pass finished in this batch, so no other starts in it. */
  passed: boolean;
  /** Worn minutes from the steps of the day being read, handed in when that day came whole. */
  readonly worn: Worn;
}

export const newBatch = (): Batch => ({
  complete: [],
  passed: false,
  records: [],
  requests: 0,
  skipped: {},
  types: {},
  whole: new Set(),
  worn: new Map(),
});

export type Step =
  | { readonly kind: "list"; readonly pulled: Pulled; readonly pass: boolean }
  | { readonly kind: "total"; readonly pass: boolean };

/** Points asked for in one page of a type. */
export const sizeOf = (type: string, tuned: Settings, pass = false) => {
  if (type === "sleep" || type === "exercise") {
    return SESSIONS;
  }
  if (pass && type === WORN_FROM) {
    // Room for the wear time the day's last page of steps adds.
    return Math.min(tuned.pageSize, MOST - MOST_WORN);
  }
  return type === "heart-rate-variability"
    ? Math.floor(tuned.pageSize / 2)
    : tuned.pageSize;
};

/** Records one point of a type adds: heart-rate variability gives two. */
const perPoint = (type: string) => (type === "heart-rate-variability" ? 2 : 1);

/** Records a list step adds beside its points: the wear time a pass's day of steps ends with. */
const besides = (pulled: Pulled, pass: boolean) =>
  pass && pulled.type === WORN_FROM ? MOST_WORN : 0;

/** The most records a step can add with a full page. */
export const roomFor = (step: Step, tuned: Settings) => {
  if (step.kind === "total") {
    return ROLL_UP_DAYS;
  }
  const { pulled } = step;
  return (
    sizeOf(pulled.type, tuned, step.pass) * perPoint(pulled.type) +
    besides(pulled, step.pass)
  );
};

/**
 * Points a pass's page asks for. A read starts on a full page; a read under way (`going`) asks
 * for no more than is left of the answer, so a day that fits in one answer is read whole in it.
 * Google honours a page size changed between pages (AIP-158).
 */
export const pageFor = (
  pulled: Pulled,
  tuned: Settings,
  batch: Batch,
  going: boolean
) => {
  const size = sizeOf(pulled.type, tuned, true);
  if (!going) {
    return size;
  }
  const left = MOST - batch.records.length - besides(pulled, true);
  return Math.min(size, Math.floor(left / perPoint(pulled.type)));
};

/**
 * Why a point gave no record: Google's answer has no payload of its type, no time that can be
 * read, or no value that can be.
 */
export type Skip = "no_payload" | "no_time" | "no_value";

const instant = (value: string | undefined) =>
  value !== undefined && isInstant(value);

/** Whether a payload has the time its layout is read by. */
const timed = (payload: Json, type: string) => {
  const layout = layoutOf(type);
  if (layout === "daily") {
    return dateOf(objectAt(payload, "date")) !== undefined;
  }
  if (layout === "sample") {
    return instant(textAt(objectAt(payload, "sampleTime"), "physicalTime"));
  }
  const interval = objectAt(payload, "interval");
  return (
    instant(textAt(interval, "startTime")) &&
    (layout !== "session" || instant(textAt(interval, "endTime")))
  );
};

/** Why a point of a data type gave no record, judged by its layout as the records read it. */
export const skipOf =
  (type: string) =>
  (point: Point): Skip => {
    const payload = payloadOf(point, type);
    if (payload === undefined) {
      return "no_payload";
    }
    return timed(payload, type) ? "no_value" : "no_time";
  };

/** Why a day of a roll-up gave no record: no day, or no sum. */
export const skipOfDay = (day: Json): Skip =>
  dateOf(objectAt(day, "civilStartTime", "date")) === undefined
    ? "no_time"
    : "no_value";

/** Add records to the batch under a type. */
export const keepRecords = (
  batch: Batch,
  type: string,
  got: readonly HealthRecord[]
) => {
  batch.records.push(...got);
  if (got.length > 0) {
    batch.types[type] = (batch.types[type] ?? 0) + got.length;
  }
};

/** Add what a page's points gave to the batch, counting each point that gave nothing by why. */
export const keep = (
  batch: Batch,
  type: string,
  points: readonly Json[],
  recordsOf: (point: Json) => readonly HealthRecord[],
  why: (point: Json) => Skip
) => {
  for (const point of points) {
    const got = recordsOf(point);
    if (got.length === 0) {
      const skip = why(point);
      batch.skipped[skip] = (batch.skipped[skip] ?? 0) + 1;
    }
    keepRecords(batch, type, got);
  }
};

export const earlierOf = (a: string, b: string) => (b < a ? b : a);
