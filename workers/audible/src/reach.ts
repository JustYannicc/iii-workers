// Which of Audible's marketplaces an account reaches. One Amazon sign-in reaches every store, but
// a person's books are in one or two of them. Each marketplace's library is asked for one item:
// one that answers with a book is reached, one that does not know the account or is empty is not.
// What was found is kept in iii's state per account for `reachHours`, then asked again; none reached
// is `us`. A store that refuses for another reason is left out of that one call, which says so, and
// nothing is kept. Audible's limit, an outage, an answer that cannot be read, a sign-in the person must
// renew or connect away says nothing of a store: it is the caller's, and nothing is kept either.
import type { AccountWithId } from "connect/contracts";
import { ServiceRefused } from "connect/service";
import { Clock, Effect, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { failureName } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import type { Marketplace } from "./service.ts";
import { at, MARKETPLACES, note, PROBED, service } from "./service.ts";
import { settings } from "./settings.ts";

/** The state scope the reach of each account is kept in. */
export const REACH_SCOPE = "audible.reach";

const Reach = Schema.Struct({
  checked_at: Schema.Finite,
  marketplaces: Schema.Array(Schema.Literals(MARKETPLACES)),
});
const ReachJson = Schema.fromJsonString(Reach);

/** Whether a store says that it does not know the account: 403 or 404, and nothing else does. */
export const isUnknownThere = ({ status }: ServiceRefused) =>
  status === 403 || status === 404;

/** Whether a refusal is of one store alone: a limit or an outage says nothing of the store. */
const isOfOneStore = (failure: unknown): failure is ServiceRefused =>
  failure instanceof ServiceRefused &&
  failure.status !== 408 &&
  failure.status !== 429 &&
  failure.status < 500;

/** A store left out of one call, and what it answered. */
export interface LeftOut {
  readonly marketplace: Marketplace;
  readonly refused: ServiceRefused;
}

/**
 * Looks at each store, and leaves out one that refuses for a reason of its own. When every store
 * refuses, the call fails with what the first one answered.
 */
export const eachStore = <A, E, R>(
  marketplaces: readonly Marketplace[],
  look: (marketplace: Marketplace) => Effect.Effect<A, E, R>,
  concurrency: number
) =>
  Effect.gen(function* looking() {
    const found: { readonly marketplace: Marketplace; readonly value: A }[] =
      [];
    const leftOut: LeftOut[] = [];
    const answers = yield* Effect.forEach(
      marketplaces,
      (marketplace) =>
        look(marketplace).pipe(
          Effect.map((value) => ({ marketplace, value })),
          Effect.tapError((failure) =>
            failure instanceof ServiceRefused
              ? note({ [`refused_${marketplace}`]: failure.status })
              : Effect.void
          ),
          Effect.catch((error) =>
            isOfOneStore(error)
              ? Effect.succeed({ marketplace, refused: error })
              : Effect.fail(error)
          )
        ),
      { concurrency }
    );
    for (const answer of answers) {
      if ("refused" in answer) {
        leftOut.push(answer);
      } else {
        found.push(answer);
      }
    }
    const [first] = leftOut;
    if (found.length === 0 && first !== undefined) {
      return yield* first.refused;
    }
    return { found, leftOut };
  });

/** Whether the account's library in one marketplace holds a book. */
const holdsBooks = (account: string, marketplace: Marketplace) =>
  service
    .send({
      account,
      method: "GET",
      path: "/1.0/library",
      query: { num_results: 1, response_groups: "product_attrs" },
      ...at(marketplace),
    })
    .pipe(
      service.as(Schema.Struct({ items: Schema.Array(Schema.Unknown) })),
      Effect.map(({ items }) => items.length > 0),
      // A store the account never shopped in refuses it: not reached, and said on the event.
      Effect.catchTag("ServiceRefused", (refused) =>
        isUnknownThere(refused)
          ? Effect.as(
              note({ [`refused_${marketplace}`]: refused.status }),
              false
            )
          : Effect.fail(refused)
      )
    );

/** What was found before, when it can still be read; state away reads as nothing kept. */
const keptReach = (key: string) =>
  Effect.gen(function* readKept() {
    const store = yield* KeyValueStore.KeyValueStore;
    const value = yield* store.get(key);
    return value === undefined
      ? Option.none()
      : Schema.decodeUnknownOption(ReachJson)(value);
  }).pipe(
    Effect.catchTag("KeyValueStoreError", (failure) =>
      Effect.logWarning(
        `the marketplaces found before could not be read: ${failureName(failure)}`
      ).pipe(Effect.as(Option.none()))
    )
  );

const keepReach = (key: string, reach: typeof Reach.Type) =>
  Effect.gen(function* write() {
    const store = yield* KeyValueStore.KeyValueStore;
    yield* store.set(key, Schema.encodeSync(ReachJson)(reach));
  }).pipe(
    Effect.catchTag("KeyValueStoreError", (failure) =>
      Effect.logWarning(
        `the marketplaces found could not be kept: ${failureName(failure)}`
      )
    )
  );

const PROBES_AT_ONCE = 4;

/** The marketplaces the account reaches, as kept or asked again now, and the stores left out. */
export const reached = ({ account, account_id: id }: AccountWithId) =>
  Effect.gen(function* findReach() {
    // A name can be reused. Older versions of Connect give no ID, so skip the cache.
    const key = id === undefined || id === "" ? undefined : `reach/id/${id}`;
    const { reachHours } = yield* settings.get;
    const now = yield* Clock.currentTimeMillis;
    const kept = key === undefined ? Option.none() : yield* keptReach(key);
    if (
      Option.isSome(kept) &&
      now - kept.value.checked_at < reachHours * 3_600_000
    ) {
      return { leftOut: [], marketplaces: kept.value.marketplaces };
    }
    const { found, leftOut } = yield* eachStore(
      PROBED,
      (marketplace) => holdsBooks(account, marketplace),
      PROBES_AT_ONCE
    );
    const holding = found
      .filter(({ value }) => value)
      .map(({ marketplace }) => marketplace);
    const us = leftOut.find(({ marketplace }) => marketplace === "us");
    if (holding.length === 0 && us !== undefined) {
      // No store to read is left.
      return yield* us.refused;
    }
    const marketplaces: readonly Marketplace[] =
      holding.length === 0 ? ["us"] : holding;
    if (key !== undefined && leftOut.length === 0) {
      yield* keepReach(key, { checked_at: now, marketplaces });
    }
    yield* note({ reached: marketplaces.join(",") });
    return { leftOut, marketplaces };
  }).pipe(Effect.provide(keyValueStore({ scope: REACH_SCOPE })));
