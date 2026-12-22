// A suite can have several declared services sharing its default. Only a fixed name
// without an explicit account follows that choice.
import { Effect, Option } from "effect";

import { storedAccount, suiteOf } from "./accounts.ts";
import { isServiceAccount } from "./contracts.ts";
import type { listAccounts } from "./contracts.ts";
import { copies, sameName, sameReaders } from "./declared-copy-records.ts";
import { acceptedEntries, perAccountCopy } from "./declared-entries.ts";
import { permissionFor } from "./declared-permission.ts";
import { holdsOurs } from "./delivery-secrets.ts";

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

/** A copy's record changes only after read-back. A failed switch needs no separate retry flag. */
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
    let confirmed = true;
    for (const { service, handover } of targets) {
      if (handover.onAllow === true) {
        const record = Option.getOrUndefined(yield* storedAccount(account));
        if (
          record === undefined ||
          (yield* permissionFor(service, handover, record).pipe(
            Effect.catchTag("ServiceUnavailable", () =>
              Effect.succeed(undefined)
            )
          )) === undefined
        ) {
          confirmed = false;
          break;
        }
      }
      const copy = Option.getOrUndefined(yield* copies.get(service.id));
      if (
        copy === undefined ||
        copy.account !== account.account ||
        !sameName(copy.secret, handover.secret) ||
        !sameReaders(copy.readers, handover.readers) ||
        !(yield* holdsOurs(copy).pipe(
          Effect.map(Option.isSome),
          Effect.catchTag("TokenStoreFailed", () => Effect.succeed(false))
        ))
      ) {
        confirmed = false;
        break;
      }
    }
    rows.push(
      confirmed
        ? { ...account, delivers: true }
        : { ...account, delivery_pending: true }
    );
  }
  return rows;
});
