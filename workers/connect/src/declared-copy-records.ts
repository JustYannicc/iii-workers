// What connect keeps of each declared copy it wrote: where, for whom, and a fingerprint of what it
// wrote, by its key. Shared by the copies (declared-copies.ts) and the deliveries handed to a
// declaration (declared-deliveries.ts).
import { Schema } from "effect";

import type { Handover } from "./declared-entries.ts";
import { perAccountCopy } from "./declared-entries.ts";
import { secretFor } from "./delivery-rules.ts";
import { collection } from "./records.ts";

/** A copy left under a name moved away from: the name, and what connect wrote there. */
const Left = Schema.Struct({ secret: Schema.String, written: Schema.String });

/** A copy connect wrote: where, for whom, and a fingerprint of what it wrote. */
export const CopySchema = Schema.Struct({
  /** The service's id, and the account's after a colon when it is one per account. */
  key: Schema.String,
  service: Schema.String,
  /** The account whose credential it is; empty for a one_time key, which has none. */
  account: Schema.String,
  secret: Schema.String,
  readers: Schema.Array(Schema.String),
  written: Schema.String,
  /** When connect last wrote it. */
  at: Schema.String,
  /** Written by an earlier connect: one copy left under a name moved away from. Read, never written. */
  left: Schema.optionalKey(Left),
  /**
   * The copies under every name the declaration moved it away from, until connect has deleted
   * each: its name and what connect wrote there. A connect from before it ignores it, and forgets
   * them rather than deleting anything.
   */
  leaving: Schema.optionalKey(Schema.Array(Left)),
});
export type Copy = typeof CopySchema.Type;
export type Leftover = typeof Left.Type;

/** Every copy left under a name the declaration moved away from, in either form. */
export const leftOf = (copy: Copy): readonly Leftover[] => [
  ...(copy.left === undefined ? [] : [copy.left]),
  ...(copy.leaving ?? []),
];

/**
 * Whether two secret names are the same one: a name differing only in case is not a move, so its
 * copy is never deleted as one left behind.
 */
export const sameName = (a: string, b: string) =>
  a.toLowerCase() === b.toLowerCase();

export const copies = collection("connect.declared-copies", CopySchema);

export const sameReaders = (a: readonly string[], b: readonly string[]) =>
  [...a].toSorted().join(",") === [...b].toSorted().join(",");

/** The copy's name for an account: the declared name, with the account in it when per account. */
export const nameFor = (handover: Handover, account: string) =>
  perAccountCopy(handover)
    ? secretFor(handover.secret, account)
    : handover.secret;
