// A suite can have several declared services sharing its default. Only a fixed name
// without an explicit account follows that choice.
import { Effect, Option } from "effect";

import { keyOf, onOf, storedAccount, suiteOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { isServiceAccount } from "./contracts.ts";
import type { listAccounts, Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import {
  copies,
  grantOf,
  holderOf,
  isFor,
  sameHolder,
  sameName,
  sameReaders,
} from "./declared-copy-records.ts";
import type { Copy } from "./declared-copy-records.ts";
import { settled } from "./declared-copy-writes.ts";
import { acceptedEntries, perAccountCopy } from "./declared-entries.ts";
import type { Handover } from "./declared-entries.ts";
import { permissionFor } from "./declared-permission.ts";
import { nameFor } from "./declared-places.ts";
import { InUse, useKey } from "./declared-use.ts";
import { deliveryKey } from "./delivery-rules.ts";
import { fingerprintOf, holdsOurs } from "./delivery-secrets.ts";
import { atSite } from "./sites.ts";

export const defaultCopies = Effect.fnUntraced(function* defaultCopies(
  suite?: string
) {
  const entries = yield* acceptedEntries();
  return entries.flatMap(({ entry, handover }) => {
    const service = entry.description;
    if (
      entry.kind === "one_time" ||
      handover === undefined ||
      handover.account !== undefined ||
      perAccountCopy(handover) ||
      (suite !== undefined && suiteOf(service) !== suite)
    ) {
      return [];
    }
    return [{ service, handover }];
  });
});

type Listed = (typeof listAccounts.output.Type)["accounts"][number];

/** A key can change where it is kept without its account saying so: compare the key itself. */
const holdsKeyNow = Effect.fnUntraced(function* holdsKeyNow(
  service: Service,
  record: AccountRecord,
  copy: Copy
) {
  if (service.auth.type !== "api_key") {
    return true;
  }
  return yield* (yield* Credentials)
    .trial(atSite(service, record.site), record)
    .pipe(
      Effect.flatMap(fingerprintOf),
      Effect.map((now) => now === copy.written),
      Effect.catch(() => Effect.succeed(false))
    );
});

/**
 * Where an account's copy stands, as connect reads it back: held where its entry puts it, with the
 * sign-in or key as it is now; gone, when nothing of the account's is there or it may not be; or
 * unknown, when the store does not say, or has the account's from before a renewal or another sign-in,
 * which the next hand-over replaces.
 */
export const copyState = Effect.fnUntraced(function* copyState(
  service: Service,
  handover: Handover,
  record: AccountRecord
) {
  const key = deliveryKey(service.id, record.account, perAccountCopy(handover));
  const copy = Option.getOrUndefined(yield* copies.get(key));
  // One it may not write anew is not kept current, whatever it holds now.
  const permission = yield* permissionFor(service, handover, record).pipe(
    // Swallowed on purpose: unknown is the answer, and the hand-over, which asks the same, says it.
    Effect.catchTag("ServiceUnavailable", () =>
      Effect.succeed("unknown" as const)
    )
  );
  if (copy === undefined || permission === undefined) {
    return "gone" as const;
  }
  const isTheirs = yield* settled(copy).pipe(
    Effect.flatMap((held) =>
      holdsOurs(held).pipe(
        Effect.map((ours) => Option.isSome(ours) && isFor(held, record))
      )
    ),
    // Swallowed on purpose: as above.
    Effect.catchTag("TokenStoreFailed", () => Effect.void)
  );
  if (isTheirs === false) {
    return "gone" as const;
  }
  // Only the sign-in as last renewed, of an account that needs nobody.
  return isTheirs === true &&
    permission !== "unknown" &&
    copy.holder !== undefined &&
    copy.writing === undefined &&
    record.status === "connected" &&
    sameHolder(copy.holder, holderOf(record)) &&
    sameName(copy.secret, yield* nameFor(service, handover, record.account)) &&
    sameReaders(copy.readers, handover.readers) &&
    (yield* holdsKeyNow(service, record, copy))
    ? ("held" as const)
    : ("unknown" as const);
});

/**
 * Where one fixed-name copy stands for the suite's default account: held, off when the account has
 * not turned that service on and nothing is kept for another, or waits for its person with its own
 * copy still there, or pending.
 */
const standingOf = Effect.fnUntraced(function* standingOf(
  service: Service,
  handover: Handover,
  account: { readonly account: string; readonly service: string }
) {
  const record = Option.getOrUndefined(yield* storedAccount(account));
  const copy = Option.getOrUndefined(yield* copies.get(service.id));
  if (record === undefined) {
    return "pending" as const;
  }
  if (copy === undefined && !(service.id in onOf(record))) {
    return "off" as const;
  }
  // The account's own copy stays until it is signed in again, which its row already asks for.
  if (
    record.status !== "connected" &&
    copy?.writing === undefined &&
    copy !== undefined &&
    isFor(copy, record)
  ) {
    return "off" as const;
  }
  return (yield* copyState(service, handover, record)) === "held"
    ? ("held" as const)
    : ("pending" as const);
});

/**
 * Active is said only of a copy read back that holds this account's sign-in or key as it is now:
 * an account's name alone says nothing, since a removed account's can be given to someone else.
 */
export const withDelivery = Effect.fnUntraced(function* withDelivery(
  accounts: readonly Listed[]
) {
  const bySuite = Map.groupBy(yield* defaultCopies(), ({ service }) =>
    suiteOf(service)
  );
  const rows: Listed[] = [];
  for (const account of accounts) {
    // A sign-in its own worker drives has no copy.
    if (!isServiceAccount(account)) {
      rows.push(account);
      continue;
    }
    const targets = bySuite.get(account.service);
    if (!account.default || targets === undefined) {
      rows.push(account);
      continue;
    }
    const standing: ("held" | "off" | "pending")[] = [];
    for (const { service, handover } of targets) {
      standing.push(yield* standingOf(service, handover, account));
    }
    if (standing.includes("pending")) {
      rows.push({ ...account, delivery_pending: true });
    } else if (standing.includes("held")) {
      rows.push({ ...account, delivers: true });
    } else {
      rows.push(account);
    }
  }
  return rows;
});

/**
 * Where the copies of an account's own stand, by connect's records alone: one for each account, or one
 * an entry names the account of. Late, when connect tried twice in a row and the account's sign-in or key
 * is not there; or it waits, for the first time or after one try. None while each is there, and where the
 * account's row says what a copy waits for, such as the person's Allow.
 */
const ownCopyOf = Effect.fnUntraced(function* ownCopyOf(record: AccountRecord) {
  const { missed } = yield* InUse;
  let waits = false;
  for (const { entry, handover } of yield* acceptedEntries()) {
    const service = entry.description;
    if (
      entry.kind === "one_time" ||
      handover === undefined ||
      suiteOf(service) !== record.service ||
      !(service.id in onOf(record)) ||
      !(perAccountCopy(handover) || handover.account === record.account)
    ) {
      continue;
    }
    const key = deliveryKey(
      service.id,
      record.account,
      perAccountCopy(handover)
    );
    const copy = Option.getOrUndefined(yield* copies.get(key));
    const isWritten = copy !== undefined && copy.writing === undefined;
    if (isWritten && sameHolder(copy.holder, holderOf(record))) {
      continue;
    }
    const permission = yield* permissionFor(service, handover, record).pipe(
      // Swallowed on purpose: the account's row says that its Allow couldn't be checked.
      Effect.catchTag("ServiceUnavailable", () => Effect.undefined)
    );
    if (permission === undefined) {
      continue;
    }
    const times = missed.get(useKey(service.id, record)) ?? 0;
    if (times > 1) {
      return "late" as const;
    }
    // A sign-in that was only renewed is there from before for now.
    waits ||=
      copy?.holder?.grant !== grantOf(record) || (!isWritten && times > 0);
  }
  return waits ? ("waits" as const) : undefined;
});

/** The accounts whose own copy isn't there, by keyOf, each with how it stands. */
export const ownCopies = Effect.fn("connect.declared.ownCopies")(
  function* ownCopies(records: readonly AccountRecord[]) {
    const standing = new Map<string, "late" | "waits">();
    for (const record of records) {
      const stands =
        record.status === "connected" ? yield* ownCopyOf(record) : undefined;
      if (stands !== undefined) {
        standing.set(keyOf(record.service, record.account), stands);
      }
    }
    return standing;
  }
);
