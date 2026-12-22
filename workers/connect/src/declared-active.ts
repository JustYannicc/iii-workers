// A suite can have several declared services sharing its default. Only a fixed name
// without an explicit account follows that choice.
import { Effect, Option } from "effect";

import { onOf, storedAccount, suiteOf } from "./accounts.ts";
import { isServiceAccount } from "./contracts.ts";
import type { listAccounts, Service } from "./contracts.ts";
import {
  copies,
  holdsFor,
  sameName,
  sameReaders,
} from "./declared-copy-records.ts";
import { acceptedEntries, perAccountCopy } from "./declared-entries.ts";
import type { Handover } from "./declared-entries.ts";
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

/**
 * Where one fixed-name copy stands for the suite's default account: held, off when the account has
 * not turned that service on and nothing is kept for another, or pending.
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
  if (
    copy === undefined ||
    copy.writing !== undefined ||
    !holdsFor(copy, record) ||
    !sameName(copy.secret, handover.secret) ||
    !sameReaders(copy.readers, handover.readers)
  ) {
    return "pending" as const;
  }
  if (
    handover.onAllow === true &&
    (yield* permissionFor(service, handover, record).pipe(
      Effect.catchTag("ServiceUnavailable", () => Effect.void)
    )) === undefined
  ) {
    return "pending" as const;
  }
  return yield* holdsOurs(copy).pipe(
    Effect.map((held) =>
      Option.isSome(held) ? ("held" as const) : ("pending" as const)
    ),
    Effect.catchTag("TokenStoreFailed", () =>
      Effect.succeed("pending" as const)
    )
  );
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
