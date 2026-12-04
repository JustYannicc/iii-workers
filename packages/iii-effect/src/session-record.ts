// The stored form of an open session and the pure rules that open and extend it.
import { randomUUID } from "node:crypto";

import { Predicate } from "effect";

import { isRecord } from "./event-safe.ts";

/** Enough to follow a long thread; a session that runs past it keeps counting. */
export const MAX_LINKS = 100;
/** The most a session's fields may hold, as JSON: its event must fit the 64 KiB event cap. */
export const MAX_SESSION_BYTES = 32 * 1024;

export interface Link {
  readonly traceId: string;
  readonly spanId: string;
}

/** An open session as iii's state worker holds it. */
export interface Stored {
  readonly id: string;
  readonly key: string;
  /** When it was opened and last touched, in milliseconds since the epoch. */
  readonly opened: number;
  readonly last: number;
  readonly touches: number;
  /** How many `set`s were not stored because the fields would have passed `MAX_SESSION_BYTES`. */
  readonly dropped: number;
  readonly invocations: readonly string[];
  readonly links: readonly Link[];
  /** The trace and span the session's own event is emitted in, chosen when it opens. */
  readonly trace: string;
  readonly span: string;
  readonly fields: Record<string, unknown>;
}

export const isStored = (value: unknown): value is Stored =>
  Predicate.hasProperty(value, "id") &&
  Predicate.hasProperty(value, "key") &&
  Predicate.hasProperty(value, "trace") &&
  Predicate.hasProperty(value, "fields") &&
  typeof value.id === "string" &&
  typeof value.key === "string" &&
  isRecord(value.fields);

/** A new session under `key`. */
export const opened = (
  key: string,
  now: number,
  random: (bytes: number) => { readonly toString: (encoding: "hex") => string }
): Stored => {
  const id = randomUUID();
  return {
    dropped: 0,
    fields: {},
    id,
    invocations: [],
    key,
    last: now,
    links: [],
    opened: now,
    span: random(8).toString("hex"),
    touches: 0,
    trace: random(16).toString("hex"),
  };
};

/** Deep-merge `source` into a copy of `target`, as `log.set` does: records merge, anything else replaces. */
const merged = (
  target: Record<string, unknown>,
  source: Record<string, unknown>
): Record<string, unknown> => {
  const out: Record<string, unknown> = { ...target };
  for (const [key, value] of Object.entries(source)) {
    const current = out[key];
    out[key] =
      isRecord(current) && isRecord(value) ? merged(current, value) : value;
  }
  return out;
};

const capped = <T>(
  list: readonly T[],
  value: T | undefined,
  same: (a: T) => boolean
) =>
  value === undefined || list.some(same) || list.length >= MAX_LINKS
    ? list
    : [...list, value];

/**
 * `session` after one more `set` of `fields` from `invocation` in `link`. Fields that would take
 * the session past `MAX_SESSION_BYTES` are not stored: the touch counts, `dropped` grows, and the
 * caller learns it (`dropped: true`).
 */
export const touched = (
  session: Stored,
  fields: Record<string, unknown>,
  touch: {
    readonly at: number;
    readonly invocation: string | undefined;
    readonly link: Link | undefined;
  }
): { readonly next: Stored; readonly dropped: boolean } => {
  const { at, invocation, link } = touch;
  const all = merged(session.fields, fields);
  const dropped = Buffer.byteLength(JSON.stringify(all)) > MAX_SESSION_BYTES;
  return {
    dropped,
    next: {
      ...session,
      dropped: session.dropped + (dropped ? 1 : 0),
      fields: dropped ? session.fields : all,
      invocations: capped(
        session.invocations,
        invocation,
        (id) => id === invocation
      ),
      last: at,
      links: capped(
        session.links,
        link,
        (known) => known.traceId === link?.traceId
      ),
      touches: session.touches + 1,
    },
  };
};
