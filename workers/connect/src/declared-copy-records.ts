// What connect keeps of each declared copy it wrote: where, for whom, and a fingerprint of what it
// wrote, by its key. Shared by the copies (declared-copies.ts) and the deliveries handed to a
// declaration (declared-deliveries.ts).
import { Schema } from "effect";
import type { Types } from "effect";

import type { AccountRecord } from "./accounts.ts";
import { credentialOf } from "./credential-parts.ts";
import type { CredentialParts } from "./credential-parts.ts";
import type { Handover } from "./declared-entries.ts";
import { perAccountCopy } from "./declared-entries.ts";
import { secretFor } from "./delivery-rules.ts";
import { collection } from "./records.ts";

/** A copy left under a name moved away from: the name, and what connect wrote there. */
const Left = Schema.Struct({ secret: Schema.String, written: Schema.String });

/** The exact account and declaration shown on the Allow page. */
export const Review = Schema.Struct({
  account_id: Schema.String,
  identity: Schema.String,
  template: Schema.String,
  /** A copy without this fingerprint needs the person’s Allow again. */
  scopes: Schema.optionalKey(Schema.String),
});
export type Reviewed = typeof Review.Type & { readonly scopes: string };

/** One value connect wrote: where, for whom, and a fingerprint of it. */
const Value = Schema.Struct({
  /** The account whose credential it is; empty for a one_time key, which has none. */
  account: Schema.String,
  /**
   * Which account and which of its credentials that was: a name can be given to someone else
   * later. A record written before connect kept this says nothing of it.
   */
  holder: Schema.optionalKey(
    Schema.Struct({
      account_id: Schema.optionalKey(Schema.String),
      grant: Schema.String,
      /** The renewal its token came from. A key has none. */
      renewed_at: Schema.optionalKey(Schema.String),
    })
  ),
  secret: Schema.String,
  readers: Schema.Array(Schema.String),
  written: Schema.String,
  /** When connect last wrote it. */
  at: Schema.String,
});
export type Written = typeof Value.Type;

/** A copy connect wrote, by the last value it read back. */
export const CopySchema = Schema.Struct({
  /** The service's id, and the account's after a colon when it is one per account. */
  key: Schema.String,
  service: Schema.String,
  ...Value.fields,
  reviewed: Schema.optionalKey(Review),
  /**
   * A value recorded before it is written, and until it is read back. While it is here the store
   * may hold it or the value above: either is connect's to replace or delete. The first write of
   * a copy has no value above it yet, and names this one in both places.
   */
  writing: Schema.optionalKey(
    Schema.Struct({
      ...Value.fields,
      /**
       * Who read the secret before connect took its readers off to write this: given back when it
       * turns out to be somebody else's still.
       */
      readers_before: Schema.optionalKey(Schema.Array(Schema.String)),
    })
  ),
  /** Written by an earlier connect: one copy left under a name moved away from. Read, never written. */
  left: Schema.optionalKey(Left),
  /**
   * The copies under every name the declaration moved it away from, until connect has deleted
   * each: its name and what connect wrote there. A connect from before it ignores it, and forgets
   * them rather than deleting anything.
   */
  leaving: Schema.optionalKey(Schema.Array(Left)),
  /**
   * What a person allowed on the Allow page, when this copy was a delivery handed to the
   * declaration: the account (its account_id), its credential as it was then (grantOf), the name
   * and the one reader. It lets this copy alone be kept current, and only while all four hold.
   */
  allowed: Schema.optionalKey(
    Schema.Struct({
      account_id: Schema.String,
      grant: Schema.String,
      reader: Schema.String,
      secret: Schema.String,
    })
  ),
});
export type Copy = typeof CopySchema.Type;
export type Leftover = typeof Left.Type;

/** A copy's person-given allow, when it has one. */
export type Allowed = NonNullable<Copy["allowed"]>;

/**
 * Which credential an account holds now: its sign-in's grant write, or the key it names. A sign-in
 * or key from anywhere changes it; a token renewed from the same grant, or a key rotated where it
 * is kept, does not.
 */
export const grantOf = (record: CredentialParts) => credentialOf(record);

/**
 * Whether a person's allow covers this account's copy as the declaration has it now: the same
 * account, the same credential, the same name, and no reader but the one allowed.
 */
export const allowCovers = (
  allowed: Allowed | undefined,
  record: { readonly account_id?: string | undefined } & Parameters<
    typeof grantOf
  >[0],
  name: string,
  readers: readonly string[]
) =>
  allowed !== undefined &&
  allowed.account_id === record.account_id &&
  allowed.grant === grantOf(record) &&
  allowed.secret === name &&
  readers.every((reader) => reader === allowed.reader);

/** Whose credential a value is, and from which renewal: never the credential itself. */
export const holderOf = (
  record: AccountRecord
): NonNullable<Copy["holder"]> => {
  const holder: Types.Mutable<NonNullable<Copy["holder"]>> = {
    grant: grantOf(record),
  };
  if (record.account_id !== undefined) {
    holder.account_id = record.account_id;
  }
  if (record.renewed_at !== undefined) {
    holder.renewed_at = record.renewed_at;
  }
  return holder;
};

export const sameHolder = (a: Copy["holder"], b: Copy["holder"]) =>
  a?.account_id === b?.account_id &&
  a?.grant === b?.grant &&
  a?.renewed_at === b?.renewed_at;

/** What of an account's record tells it from another that had its name. */
type Known = Pick<AccountRecord, "account" | "account_id" | "connected_at">;

/**
 * Whether a value was written for this very account, whatever it is called now, and not for
 * another that had its name. A value recorded without an account id is this account's when it was written since the account was made.
 */
export const isFor = (
  value: Pick<Written, "account" | "at" | "holder">,
  record: Known
) =>
  value.holder?.account_id === undefined
    ? value.account === record.account && value.at >= record.connected_at
    : value.holder.account_id === record.account_id;

/**
 * Whether a copy's record is this account's, under the name it had then: a rename changes nothing
 * a person decided about it.
 */
export const isOf = (
  copy: Pick<Written, "account" | "holder">,
  record: Pick<AccountRecord, "account" | "account_id">
) =>
  copy.holder?.account_id === undefined
    ? copy.account === record.account
    : copy.holder.account_id === record.account_id;

/** Every copy left under a name the declaration moved away from, in either form. */
export const leftOf = (copy: Copy): readonly Leftover[] => [
  ...(copy.left === undefined ? [] : [copy.left]),
  ...(copy.leaving ?? []),
];

/** Every value of connect's a copy's record names, wherever each was written. */
export const valuesOf = (copy: Copy): readonly Leftover[] => [
  copy,
  ...(copy.writing === undefined ? [] : [copy.writing]),
  ...leftOf(copy),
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
