// A suite can have several declared services sharing its default. Only a fixed name
// without an explicit account follows that choice.
import { Effect, Option } from "effect";

import { onOf, storedAccount, suiteOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { isServiceAccount } from "./contracts.ts";
import type { listAccounts, Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import {
  copies,
  holderOf,
  isFor,
  nameFor,
  sameHolder,
  sameName,
  sameReaders,
} from "./declared-copy-records.ts";
import type { Copy } from "./declared-copy-records.ts";
import { acceptedEntries, perAccountCopy } from "./declared-entries.ts";
import type { Handover } from "./declared-entries.ts";
import { permissionFor } from "./declared-permission.ts";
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
 * Whether an account's copy is where its entry puts it and holds its sign-in or key as it is now, as
 * connect reads it back, and may be kept current there.
 */
export const copyStands = Effect.fnUntraced(function* copyStands(
  service: Service,
  handover: Handover,
  record: AccountRecord
) {
  const key = deliveryKey(service.id, record.account, perAccountCopy(handover));
  const copy = Option.getOrUndefined(yield* copies.get(key));
  // Only the sign-in as last renewed, of an account that needs nobody.
  if (
    copy?.holder === undefined ||
    copy.writing !== undefined ||
    record.status !== "connected" ||
    !sameHolder(copy.holder, holderOf(record)) ||
    !sameName(copy.secret, nameFor(handover, record.account)) ||
    !sameReaders(copy.readers, handover.readers) ||
    !(yield* holdsKeyNow(service, record, copy))
  ) {
    return false;
  }
  // One it may not write anew is not kept current, whatever it holds now.
  const permission = yield* permissionFor(service, handover, record).pipe(
    Effect.catchTag("ServiceUnavailable", () => Effect.void)
  );
  if (permission === undefined) {
    return false;
  }
  return yield* holdsOurs(copy).pipe(
    Effect.map(Option.isSome),
    Effect.catchTag("TokenStoreFailed", () => Effect.succeed(false))
  );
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
  return (yield* copyStands(service, handover, record))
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
