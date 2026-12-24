// Whose copy a book's record is: the key every copy is kept under, connect's `account_id` of the
// Audible account, the marketplace and the ASIN, as the audible worker keeps the copies themselves.
// A name can be renamed or given to another account, so it never decides; a record from before
// accounts were kept on it matches nothing.
import { APP_SERVICE } from "audible/contracts";
import { getAccount } from "connect/contracts";
import { Effect, Option } from "effect";
import { call, saidOnce } from "iii-effect";

import type { BookMarketplace, Entry } from "./contracts.ts";

/** One account and marketplace a book is copied for. */
export interface Whose {
  /** Connect's id of the account: what decides. */
  readonly accountId: string;
  /** The account's name in connect now: what the calls use. */
  readonly account: string;
  readonly marketplace: BookMarketplace;
}

/**
 * The Audible account a name stands for now (or the default), as connect says, when connect gives
 * its id. A failure is said once per change on the wide event and answered as none.
 */
export const accountOf = (account: string | undefined) =>
  call(
    getAccount,
    account === undefined
      ? { service: APP_SERVICE }
      : { account, service: APP_SERVICE }
  ).pipe(
    saidOnce("connect's id of the Audible account", { say: "kind" }),
    Effect.map((found) =>
      Option.isSome(found) && found.value.account_id !== undefined
        ? { account: found.value.account, accountId: found.value.account_id }
        : undefined
    )
  );

/** Whether a record is the copy for exactly this account and marketplace. */
export const isFor = (record: Entry, whose: Whose | undefined) =>
  whose !== undefined &&
  record.account_id !== undefined &&
  record.account_id === whose.accountId &&
  record.marketplace === whose.marketplace;

/** Whether a record waits for exactly this copy: under way, or failed and so tried again. */
export const waitsFor = (record: Entry | undefined, whose: Whose) =>
  (record?.status === "copying" || record?.status === "failed") &&
  isFor(record, whose);

/**
 * Whom an unfinished record is resumed for: the account and marketplace it was started for, never
 * another. A record without them (from before accounts were kept) is never resumed. Of a book the
 * feeds had, whose copy it was: undefined for an imported one.
 */
export const startedFor = (
  record: Pick<Entry, "account" | "account_id" | "marketplace"> | undefined
): Whose | undefined =>
  record?.account_id === undefined ||
  record.account === undefined ||
  record.marketplace === undefined
    ? undefined
    : {
        account: record.account,
        accountId: record.account_id,
        marketplace: record.marketplace,
      };
