// What connect keeps of each declared copy it wrote: where, for whom, and a fingerprint of what it
// wrote, by its key. Shared by the copies (declared-copies.ts) and the deliveries handed to a
// declaration (declared-deliveries.ts).
import { Schema } from "effect";

import type { Handover } from "./declared-entries.ts";
import { perAccountCopy } from "./declared-entries.ts";
import { secretFor } from "./delivery-rules.ts";
import { collection } from "./records.ts";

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
  /**
   * The copy under the name the declaration moved it away from, until connect has deleted it:
   * its name and what connect wrote there.
   */
  left: Schema.optionalKey(
    Schema.Struct({ secret: Schema.String, written: Schema.String })
  ),
});
export type Copy = typeof CopySchema.Type;

export const copies = collection("connect.declared-copies", CopySchema);

export const sameReaders = (a: readonly string[], b: readonly string[]) =>
  [...a].toSorted().join(",") === [...b].toSorted().join(",");

/** The copy's name for an account: the declared name, with the account in it when per account. */
export const nameFor = (handover: Handover, account: string) =>
  perAccountCopy(handover)
    ? secretFor(handover.secret, account)
    : handover.secret;
