// The accounts a service's functions can use, as connect::accounts::list answers them. An account is
// stored under its suite, so a member's (gmail) are those of its suite that have it on. A service can
// also send as accounts kept for another one (accounts_in): one Atlassian token serves Jira,
// Confluence and Service Management, and whoever asks for Jira's accounts means it too.
import { Effect, Option } from "effect";

import { accountOrder, keyOf, suiteOf } from "./accounts.ts";
import { isServiceAccount } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { sendersBeside } from "./owner-only.ts";
import { ownersOf } from "./service-owners.ts";
import { accountsIncludingSteps, listingWithSteps } from "./steps-accounts.ts";
import { findStepService } from "./steps-records.ts";

type Row = Effect.Success<ReturnType<typeof accountsIncludingSteps>>[number];

/**
 * For each service whose accounts others can use as well: which. A description alone opens nothing.
 * It counts where the worker it is from may send as those accounts: it owns both services, or whoever
 * runs the engine lists it (CONNECT_SENDERS).
 */
export const usedBesides = Effect.fnUntraced(function* usedBesides(
  registered: readonly Service[],
  access?: {
    readonly owners: ReadonlyMap<string, string>;
    readonly beside: ReadonlyMap<string, readonly string[]>;
  }
) {
  const users = new Map<string, readonly string[]>();
  const naming = registered.filter(
    ({ accounts_in: kept = [] }) => kept.length > 0
  );
  if (naming.length === 0) {
    return users;
  }
  const owners =
    access?.owners ?? (yield* ownersOf(registered.map(({ id }) => id)));
  for (const service of naming) {
    const worker = owners.get(service.id);
    const kept = registered.filter(
      (other) =>
        service.accounts_in?.includes(other.id) === true &&
        suiteOf(other) !== suiteOf(service)
    );
    for (const other of kept) {
      const maySend =
        worker !== undefined &&
        (worker === owners.get(other.id) ||
          (access === undefined
            ? yield* sendersBeside(other)
            : (access.beside.get(other.id) ?? [])
          ).includes(worker));
      if (maySend) {
        users.set(other.id, [...(users.get(other.id) ?? []), service.id]);
      }
    }
  }
  return users;
});

/**
 * A suite's accounts that have the service on. All of them where a worker signs the suite's accounts
 * in itself: what is on is not told apart there.
 */
const havingOn = Effect.fnUntraced(function* havingOn(
  suite: string,
  id: string,
  listing: Effect.Success<typeof listingWithSteps>
) {
  const rows = yield* accountsIncludingSteps(suite, listing);
  return Option.isSome(yield* findStepService(suite))
    ? rows
    : rows.filter((row) => row.services?.includes(id) === true);
});

/** Every account a service can use, or every one there is. `id` can be a suite's too: all of its own. */
export const accountsFor = Effect.fnUntraced(function* accountsFor(
  id?: string
) {
  const listing = yield* listingWithSteps;
  const { registered, all: stored } = listing.ordinary;
  const users = yield* usedBesides(registered);
  const withUsers = (row: Row) => {
    if (!isServiceAccount(row)) {
      return row;
    }
    const also = [
      ...new Set(row.services.flatMap((on) => users.get(on) ?? [])),
    ].toSorted();
    return also.length === 0 ? row : { ...row, also_for: also };
  };
  if (id === undefined) {
    return {
      registered,
      stored,
      rows: (yield* accountsIncludingSteps(undefined, listing)).map(withUsers),
    };
  }
  const member = registered.find((service) => service.id === id);
  const suite =
    member === undefined || Option.isSome(yield* findStepService(id))
      ? id
      : suiteOf(member);
  const own = yield* suite === id
    ? accountsIncludingSteps(id, listing)
    : havingOn(suite, id, listing);
  const beside = yield* Effect.forEach(
    registered.filter(
      (service) => users.get(service.id)?.includes(id) === true
    ),
    (service) => havingOn(suiteOf(service), service.id, listing),
    { concurrency: "unbounded" }
  );
  const rows = new Map(
    [...own, ...beside.flat()].map((row) => [
      keyOf(row.service, row.account),
      withUsers(row),
    ])
  );
  return {
    registered,
    stored,
    rows: [...rows.values()].toSorted(accountOrder),
  };
});
