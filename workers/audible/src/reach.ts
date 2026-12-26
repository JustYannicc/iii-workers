// Which of Audible's marketplaces an account reaches. One Amazon sign-in reaches every store, but
// a person's books are in one or two of them. Each marketplace's library is asked for one item:
// one that answers with a book is reached, one that does not know the account or is empty is not.
// What was found is kept in iii's state per account for `reachHours`, then asked again; none reached
// is `us`. Any other failure (Audible's limit or an outage, an answer that cannot be read, a sign-in
// the person must renew, connect away) says nothing of the store: it is the caller's, and nothing is
// kept.
import type { AccountWithId } from "connect/contracts";
import type { ServiceRefused } from "connect/service-contract";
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
      // A store the account never shopped in refuses it: not reached. Which store said what is on
      // the event, whatever it was.
      Effect.catchTag("ServiceRefused", (refused) =>
        note({ [`refused_${marketplace}`]: refused.status }).pipe(
          Effect.andThen(
            isUnknownThere(refused)
              ? Effect.succeed(false)
              : Effect.fail(refused)
          )
        )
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

/** The marketplaces the account reaches: as kept, or asked again now. */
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
      return kept.value.marketplaces;
    }
    const answers = yield* Effect.forEach(
      PROBED,
      (marketplace) =>
        holdsBooks(account, marketplace).pipe(
          Effect.map((holds) => (holds ? [marketplace] : []))
        ),
      { concurrency: PROBES_AT_ONCE }
    );
    const holding = answers.flat();
    const marketplaces: readonly Marketplace[] =
      holding.length === 0 ? ["us"] : holding;
    if (key !== undefined) {
      yield* keepReach(key, { checked_at: now, marketplaces });
    }
    yield* note({ reached: marketplaces.join(",") });
    return marketplaces;
  }).pipe(Effect.provide(keyValueStore({ scope: REACH_SCOPE })));
