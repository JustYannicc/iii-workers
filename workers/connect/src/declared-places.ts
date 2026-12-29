// The number each account's declared copy has in its secret's name, for a name with {PLACE}. The
// worker that reads the copies names its secrets once, in settings no account is known in yet, so a
// name made of what an account is called can be one those settings lack. A number cannot: the first
// account has 1, the next the lowest one free, and each keeps its own until it is removed.
//
// A number is the key it is kept under, written only while nobody has it. So no two accounts can have
// one, and a record that no longer reads still holds its number.
import { Effect, Option, Schema, Semaphore } from "effect";

import { accountsOf, everyAccountOf, suiteOf } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { copies } from "./declared-copy-records.ts";
import { PLACE } from "./declared-entries.ts";
import type { Handover } from "./declared-entries.ts";
import { deliveryKey, secretFor } from "./delivery-rules.ts";
import { collection } from "./records.ts";

/** Whose a number is, by the service's id and the number. */
const places = collection(
  "connect.declared-places",
  Schema.Struct({
    account: Schema.String,
    /** The number of its key, so that one list reads them all. */
    place: Schema.Int,
    service: Schema.String,
    suite: Schema.String,
  })
);

/** How often giving starts anew because another connect gave a number first. */
const MOST_ROUNDS = 10;

const keyOf = (service: string, place: number) => `${service}:${place}`;

/** Numbers are given, and forgotten, one at a time. */
const oneAtATime = Semaphore.withPermits(Semaphore.makeUnsafe(1), 1);

const lowestFree = (taken: ReadonlySet<number>): number => {
  let place = 1;
  while (taken.has(place)) {
    place += 1;
  }
  return place;
};

/** The numbers of a service that are taken, and whose they are where that reads. */
const keptOf = Effect.fnUntraced(function* keptOf(service: string) {
  const taken = new Set<number>();
  const byAccount = new Map<string, number>();
  const before = keyOf(service, 0).slice(0, -1);
  for (const key of yield* places.keys) {
    const place = Number(key.slice(before.length));
    if (!key.startsWith(before) || !Number.isInteger(place)) {
      continue;
    }
    taken.add(place);
  }
  for (const { account, place, service: whose } of yield* places.list) {
    if (whose === service) {
      byAccount.set(account, Math.min(place, byAccount.get(account) ?? place));
    }
  }
  return { byAccount, taken };
});

/**
 * The number of each account of the service's suite. Those without one come in the order accounts are
 * listed in, and are `fresh`: nothing keeps theirs yet. `next` is what one that is not there yet gets.
 */
const numbered = Effect.fnUntraced(function* numbered(service: Service) {
  const { byAccount, taken } = yield* keptOf(service.id);
  const fresh: { readonly account: string; readonly place: number }[] = [];
  for (const { account } of yield* accountsOf(suiteOf(service))) {
    if (!byAccount.has(account)) {
      const place = lowestFree(taken);
      taken.add(place);
      byAccount.set(account, place);
      fresh.push({ account, place });
    }
  }
  return { byAccount, fresh, next: lowestFree(taken) };
});

const nameAt = (secret: string, place: number) =>
  secret.replaceAll(PLACE, String(place));

/**
 * The copy's name for an account: the declared one, with its name or number in it where it says so.
 * Nothing is written: an account without a number is told the one it gets.
 */
export const nameFor = Effect.fnUntraced(function* nameFor(
  service: Service,
  { secret }: Handover,
  account: string
) {
  if (!secret.includes(PLACE)) {
    return secretFor(secret, account);
  }
  const { byAccount, next } = yield* numbered(service);
  return nameAt(secret, byAccount.get(account) ?? next);
});

/**
 * Whether the next account added gets this one's number once this one is gone, and with it whatever reads
 * the copy of that number. Not where a lower one is free, or an account there is still gets one.
 */
export const passesOn = Effect.fnUntraced(function* passesOn(
  service: Service,
  { secret }: Handover,
  account: string
) {
  if (!secret.includes(PLACE)) {
    return false;
  }
  const { byAccount, fresh, next } = yield* numbered(service);
  return fresh.length === 0 && (byAccount.get(account) ?? next) < next;
});

/** The copy's name where it is about to be written: from here on its account keeps its number. */
export const nameToWrite = Effect.fnUntraced(function* nameToWrite(
  service: Service,
  handover: Handover,
  account: string
) {
  if (!handover.secret.includes(PLACE)) {
    return yield* nameFor(service, handover, account);
  }
  return yield* oneAtATime(
    Effect.gen(function* giving() {
      for (let round = 0; round < MOST_ROUNDS; round += 1) {
        const { byAccount, fresh, next } = yield* numbered(service);
        let isGiven = true;
        for (const { account: whose, place } of fresh) {
          const isKept = yield* places.create(keyOf(service.id, place), {
            account: whose,
            place,
            service: service.id,
            suite: suiteOf(service),
          });
          isGiven &&= isKept;
        }
        // Another connect, one that is just being replaced, may have given one of them meanwhile.
        if (isGiven) {
          return nameAt(handover.secret, byAccount.get(account) ?? next);
        }
      }
      return yield* Effect.die(
        new Error("no number could be kept for a declared copy")
      );
    })
  );
});

/** Forgets the numbers of accounts that are gone, once no copy is kept under them any more. */
export const forgetPlaces = oneAtATime(
  Effect.gen(function* forgetting() {
    for (const { account, place, service, suite } of yield* places.list) {
      const all = yield* everyAccountOf(suite);
      if (
        Option.isSome(all) &&
        !all.value.some((record) => record.account === account) &&
        Option.isNone(yield* copies.get(deliveryKey(service, account, true)))
      ) {
        yield* places.remove(keyOf(service, place));
      }
    }
  })
);
