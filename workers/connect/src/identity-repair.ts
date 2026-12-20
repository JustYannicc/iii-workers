// A key account linked from the Connections page before connect named a placeholder identity as
// its account kept the provisional name the link started with (`new-` and 8 hex digits) as the
// name of whom the key is. Named as the account is instead, when the account is checked. The
// identity's id, connect's placeholder, is never touched, and a name the service gave is kept.
import { unnamedIdentity } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";

const PROVISIONAL = /^new-[0-9a-f]{8}$/u;

/** The record with a provisional placeholder name replaced by the account's; else as it is. */
export const withNamedPlaceholder = (record: AccountRecord): AccountRecord =>
  unnamedIdentity(record) &&
  PROVISIONAL.test(record.identity.name) &&
  record.identity.name !== record.account
    ? { ...record, identity: { ...record.identity, name: record.account } }
    : record;
