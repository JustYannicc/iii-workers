// The stored form of a session and the pure rules that open, extend and end it. A key in the
// session scope holds one of: an open session; a closing one (frozen, claimed by the process
// that will emit it); or a small "gone" marker between the emit and the delete. Every change is
// a compare-and-set of the whole value, so whoever wins a step owns it.
import { randomBytes, randomUUID } from "node:crypto";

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

/** Why a session's event was emitted. `evicted` is no longer produced (records stored it once). */
export type End = "closed" | "idle";

/** A session as iii's state worker holds it. Records without `phase` are open (older versions). */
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
  /** The session this one continues: a touch arrived while that one was being closed. */
  readonly continues?: string;
  readonly phase?: "open" | "closing";
  /** Who claimed it for emitting, when, and why: set with `phase: "closing"`. */
  readonly claim?: Claim;
}

export interface Claim {
  /** The claiming process (a random id per session layer). */
  readonly by: string;
  readonly at: number;
  readonly end: End;
}

/** Between the emit and the delete: the session is out; nobody writes here. */
export interface Gone {
  readonly phase: "gone";
  readonly id: string;
  readonly key: string;
  readonly by: string;
  readonly at: number;
}

export type Parsed =
  | { readonly kind: "absent" }
  | { readonly kind: "open"; readonly session: Stored }
  | {
      readonly kind: "closing";
      readonly session: Stored;
      readonly claim: Claim;
    }
  | { readonly kind: "gone"; readonly gone: Gone }
  | { readonly kind: "unknown" };

const isSession = (value: unknown): value is Stored =>
  Predicate.hasProperty(value, "id") &&
  Predicate.hasProperty(value, "key") &&
  Predicate.hasProperty(value, "trace") &&
  Predicate.hasProperty(value, "fields") &&
  typeof value.id === "string" &&
  typeof value.key === "string" &&
  isRecord(value.fields);

const isClaim = (value: unknown): value is Claim =>
  isRecord(value) &&
  typeof value.by === "string" &&
  typeof value.at === "number" &&
  typeof value.end === "string";

/** What a stored value is. `null` (what `state::get` answers for a missing key) is absent. */
export const parse = (value: unknown): Parsed => {
  if (value === null || value === undefined) {
    return { kind: "absent" };
  }
  if (
    isRecord(value) &&
    value.phase === "gone" &&
    typeof value.id === "string" &&
    typeof value.key === "string" &&
    typeof value.by === "string" &&
    typeof value.at === "number"
  ) {
    return {
      gone: {
        at: value.at,
        by: value.by,
        id: value.id,
        key: value.key,
        phase: "gone",
      },
      kind: "gone",
    };
  }
  if (!isSession(value)) {
    return { kind: "unknown" };
  }
  if (value.phase === "closing" && isClaim(value.claim)) {
    return { claim: value.claim, kind: "closing", session: value };
  }
  return { kind: "open", session: value };
};

/** A new session under `key`, continuing `continues` when a touch outran its close. */
export const opened = (
  key: string,
  now: number,
  continues?: string
): Stored => ({
  dropped: 0,
  fields: {},
  id: randomUUID(),
  invocations: [],
  key,
  last: now,
  links: [],
  opened: now,
  phase: "open",
  span: randomBytes(8).toString("hex"),
  touches: 0,
  trace: randomBytes(16).toString("hex"),
  ...(continues === undefined ? {} : { continues }),
});

export const closing = (session: Stored, claim: Claim): Stored => ({
  ...session,
  claim,
  phase: "closing",
});

export const gone = (session: Stored, by: string, at: number): Gone => ({
  at,
  by,
  id: session.id,
  key: session.key,
  phase: "gone",
});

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

/** Amounts to add: numbers, nested in records, at the paths the session's fields use. */
export interface Amounts {
  readonly [name: string]: number | Amounts;
}

/** `target` with every number in `amounts` added at its path; a missing or non-number field counts from 0. */
export const added = (
  target: Record<string, unknown>,
  amounts: Amounts
): Record<string, unknown> => {
  const out: Record<string, unknown> = { ...target };
  for (const [key, amount] of Object.entries(amounts)) {
    const current = out[key];
    if (typeof amount === "number") {
      if (Number.isFinite(amount)) {
        out[key] = (typeof current === "number" ? current : 0) + amount;
      }
    } else if (isRecord(amount)) {
      out[key] = added(isRecord(current) ? current : {}, amount);
    }
  }
  return out;
};

/** One `set`, `add` or `close` of an invocation, waiting to be written. */
export interface Touch {
  readonly fields: Record<string, unknown>;
  readonly amounts: Amounts;
  readonly at: number;
  readonly invocation: string | undefined;
  readonly link: Link | undefined;
}

const capped = <T>(
  list: readonly T[],
  value: T | undefined,
  same: (a: T) => boolean
) =>
  value === undefined || list.some(same) || list.length >= MAX_LINKS
    ? list
    : [...list, value];

/**
 * `session` after `touch`. Fields that would take the session past `MAX_SESSION_BYTES` are not
 * stored: the touch counts, `dropped` grows, and the caller learns it. Amounts are always added.
 */
export const touched = (
  session: Stored,
  touch: Touch
): { readonly next: Stored; readonly dropped: boolean } => {
  const { at, invocation, link } = touch;
  const counted = added(session.fields, touch.amounts);
  const all = merged(counted, touch.fields);
  const dropped = Buffer.byteLength(JSON.stringify(all)) > MAX_SESSION_BYTES;
  return {
    dropped,
    next: {
      ...session,
      dropped: session.dropped + (dropped ? 1 : 0),
      fields: dropped ? counted : all,
      invocations: capped(
        session.invocations,
        invocation,
        (id) => id === invocation
      ),
      last: Math.max(session.last, at),
      links: capped(
        session.links,
        link,
        (known) => known.traceId === link?.traceId
      ),
      touches: session.touches + 1,
    },
  };
};
