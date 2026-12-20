// A suite can have several declared services sharing its default. Only a fixed name
// without an explicit account follows that choice.
import { Effect, Option } from "effect";

import { suiteOf } from "./accounts.ts";
import type { Account, listAccounts } from "./contracts.ts";
import { copies, sameName, sameReaders } from "./declared-copy-records.ts";
import { acceptedEntries, perAccountCopy } from "./declared-entries.ts";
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
  accounts: readonly Account[]
) {
  const bySuite = Map.groupBy(yield* defaultCopies(), ({ service }) =>
    suiteOf(service)
  );
  const rows: Listed[] = [];
  for (const account of accounts) {
    const targets = bySuite.get(account.service);
    if (!account.default || targets === undefined) {
      rows.push(account);
      continue;
    }
    let listed: Listed = account;
    for (const { service, handover } of targets) {
      const copy = Option.getOrUndefined(yield* copies.get(service.id));
      if (copy !== undefined && copy.account !== account.account) {
        listed = { ...account, delivery_pending: true };
        break;
      }
      if (
        copy === undefined ||
        !sameName(copy.secret, handover.secret) ||
        !sameReaders(copy.readers, handover.readers) ||
        !(yield* holdsOurs(copy).pipe(
          Effect.map(Option.isSome),
          Effect.catchTag("TokenStoreFailed", () => Effect.succeed(false))
        ))
      ) {
        listed = account;
        break;
      }
      listed = { ...account, delivers: true };
    }
    rows.push(listed);
  }
  return rows;
});
