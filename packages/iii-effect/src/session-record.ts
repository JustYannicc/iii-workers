// The stored form of a session and the pure rules that open, extend and end it. A key in the
// session scope holds an open session or a closing one (frozen, its event about to be emitted).
// Every value carries the id of the write that stored it, so a process that lost the answer to a
// write can tell whether it landed.
import { randomBytes, randomUUID } from "node:crypto";

import { Predicate } from "effect";

import { messageOf } from "./errors.ts";
import { isRecord } from "./event-safe.ts";

/** Enough to follow a long thread; a session that runs past it keeps counting. */
export const MAX_LINKS = 100;
/** The most a session's fields may hold, as JSON: its event must fit the 64 KiB event cap. */
export const MAX_SESSION_BYTES = 32 * 1024;

export interface Link {
  readonly traceId: string;
  readonly spanId: string;
}

/** Why a session's event was emitted. */
export type End = "closed" | "idle";

/** Who a session is: chosen when it opens, before anything is stored. */
export interface Ident {
  readonly id: string;
  readonly key: string;
  /** When it was opened, in milliseconds since the epoch. */
  readonly opened: number;
  /** The trace and span the session's own event is emitted in. */
  readonly trace: string;
  readonly span: string;
  /** The session this one continues: it was touched while that one was being closed. */
  readonly continues?: string;
}

/** A session as iii's state worker holds it. Records without `phase` are open (older versions). */
export interface Stored extends Ident {
  readonly last: number;
  readonly touches: number;
  /** How many touches' fields were not stored: not JSON, or past `MAX_SESSION_BYTES`. */
  readonly dropped: number;
  readonly invocations: readonly string[];
  readonly links: readonly Link[];
  readonly fields: Record<string, unknown>;
  readonly phase?: "open" | "closing";
  /** Set with `phase: "closing"`: why it ends. */
  readonly end?: End;
  /** The write that stored this value: a random id per batch of touches. */
  readonly write?: string;
}

export type Parsed =
  | { readonly kind: "absent" }
  | { readonly kind: "open"; readonly session: Stored }
  | { readonly kind: "closing"; readonly session: Stored; readonly end: End }
  /** A marker an earlier version left between the emit and the delete: only to be deleted. */
  | { readonly kind: "gone" }
  | { readonly kind: "unknown" };

const isSession = (value: unknown): value is Stored =>
  Predicate.hasProperty(value, "id") &&
  Predicate.hasProperty(value, "key") &&
  Predicate.hasProperty(value, "trace") &&
  Predicate.hasProperty(value, "fields") &&
  typeof value.id === "string" &&
  typeof value.key === "string" &&
  isRecord(value.fields);

const endOf = (value: Stored): End => {
  // Earlier versions put it on a claim.
  const claim = Predicate.hasProperty(value, "claim") ? value.claim : undefined;
  const end = isRecord(claim) ? claim.end : value.end;
  return end === "closed" ? "closed" : "idle";
};

/** What a stored value is. `null` (what `state::get` answers for a missing key) is absent. */
export const parse = (value: unknown): Parsed => {
  if (value === null || value === undefined) {
    return { kind: "absent" };
  }
  if (isRecord(value) && value.phase === "gone") {
    return { kind: "gone" };
  }
  if (!isSession(value)) {
    return { kind: "unknown" };
  }
  return value.phase === "closing"
    ? { end: endOf(value), kind: "closing", session: value }
    : { kind: "open", session: value };
};

/** Who the next session under `key` is, continuing `continues` when a touch outran its close. */
export const newIdent = (
  key: string,
  now: number,
  continues?: string
): Ident => ({
  id: randomUUID(),
  key,
  opened: now,
  span: randomBytes(8).toString("hex"),
  trace: randomBytes(16).toString("hex"),
  ...(continues === undefined ? {} : { continues }),
});

export const identOf = ({
  continues,
  id,
  key,
  opened,
  span,
  trace,
}: Stored): Ident => ({
  id,
  key,
  opened,
  span,
  trace,
  ...(continues === undefined ? {} : { continues }),
});

/** `ident` stored for the first time, with nothing in it yet. */
export const opened = (ident: Ident): Stored => ({
  ...ident,
  dropped: 0,
  fields: {},
  invocations: [],
  last: ident.opened,
  links: [],
  phase: "open",
  touches: 0,
});

export const newWriteId = () => randomBytes(8).toString("hex");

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

/**
 * Fields as they will be stored: a JSON copy, so nothing the caller changes later and nothing
 * JSON cannot hold (a `BigInt`, a cycle) reaches a write. `error` says why they cannot be.
 */
export const checkFields = (
  fields: Record<string, unknown>
):
  | { readonly fields: Record<string, unknown> }
  | { readonly error: string } => {
  let text: string | undefined;
  try {
    text = JSON.stringify(fields);
  } catch (error) {
    return { error: `fields are not JSON: ${messageOf(error)}` };
  }
  const parsed: unknown = text === undefined ? {} : JSON.parse(text);
  if (!isRecord(parsed)) {
    return { error: "fields are not a JSON object" };
  }
  if (text !== undefined && Buffer.byteLength(text) > MAX_SESSION_BYTES) {
    return { error: `fields are over ${MAX_SESSION_BYTES} bytes as JSON` };
  }
  return { fields: parsed };
};

/** One `set`, `add` or `close` of an invocation, waiting to be written. */
export interface Touch {
  /** Checked by `checkFields`; `undefined` when they were dropped there. */
  readonly fields: Record<string, unknown> | undefined;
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
 * `session` after `touch`. Fields that were dropped at the touch, or would take the session past
 * `MAX_SESSION_BYTES`, are not stored: the touch counts and `dropped` grows. Amounts always add.
 */
export const touched = (session: Stored, touch: Touch): Stored => {
  const { at, invocation, link } = touch;
  const counted = added(session.fields, touch.amounts);
  const all =
    touch.fields === undefined ? undefined : merged(counted, touch.fields);
  const fits =
    all !== undefined &&
    Buffer.byteLength(JSON.stringify(all)) <= MAX_SESSION_BYTES;
  return {
    ...session,
    dropped: session.dropped + (fits ? 0 : 1),
    fields: fits ? all : counted,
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
  };
};
