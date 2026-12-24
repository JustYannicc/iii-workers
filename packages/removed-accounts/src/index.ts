// Forgetting the accounts a person removed on Connections: what a worker keeps about one goes when
// connect no longer has it. connect's event is not enough, since a rename says "removed" of the old
// name too; nor is an account missing from connect's answers, since connect leaves out a record it
// cannot read. Both together delete at once. An account only missing (its event was missed, or it
// was renamed before) is deleted once it has been missing for a day.
import {
  accountChanged,
  getAccountById,
  listAccounts,
} from "connect/contracts";
import type { AccountWithId, Service } from "connect/contracts";
import {
  Clock,
  Duration,
  Effect,
  Latch,
  Layer,
  Option,
  Schedule,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import {
  call,
  EvlogLogger,
  implement,
  observe,
  reconnects,
  saidOnce,
  sayingChanges,
  serve,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { Owner } from "iii-effect-adapters/owner";
import type { Kept } from "iii-effect-adapters/owner";
import type { CallFailed } from "iii-effect/contract";
import { stateGet, stateKeys, stateSet, stateTake } from "iii-effect/state";

import type { accountRemoved } from "./contract.ts";

export type { Kept, Owner } from "iii-effect-adapters/owner";

/** How often connect is asked with no event: what a missed one costs at most. */
const EVERY = Duration.hours(1);
/** The first wait before asking again about what is left; it doubles up to EVERY. */
const SOON = Duration.minutes(1);
/** How long an account is missing before that alone counts as removed. */
const MISSING = Duration.days(1);
/** After the start, so connect and this worker's own functions are there. */
const FIRST = Duration.seconds(5);

/**
 * How a record names the account it was read from, as `service.find()` answered it; undefined for
 * an account without an id of its own, whose records nothing could judge later.
 */
export const ownerOf = (
  found: Pick<AccountWithId, "account" | "account_id" | "connected_at">
): Owner | undefined =>
  found.account_id === undefined
    ? undefined
    : {
        account: found.account,
        account_id: found.account_id,
        connected_at: found.connected_at,
      };

/**
 * Whether connect still has this account. Missing only when it has none with its id and none
 * connected at its time: a rename keeps both, and an account whose id connect had to make again
 * keeps the time. Unsaid when it does not answer, or does not know the service yet.
 */
const askConnect = (service: string, owner: Owner) =>
  Effect.gen(function* askAboutOwner() {
    const byId = yield* call(getAccountById, {
      account_id: owner.account_id,
      service,
    }).pipe(
      Effect.as("there" as const),
      Effect.catchTag("ExactAccountRefused", () =>
        Effect.succeed("missing" as const)
      )
    );
    if (byId === "there") {
      return byId;
    }
    const { accounts } = yield* call(listAccounts, {});
    return accounts.some((each) => each.connected_at === owner.connected_at)
      ? "there"
      : "missing";
  }).pipe(
    Effect.catch(({ _tag }) =>
      Effect.gen(function* notSaid() {
        (yield* EvlogLogger).set({ accounts: { connect_did_not_say: _tag } });
        return "unsaid" as const;
      })
    )
  );

export interface ForgetsRemoved<R> {
  /** `accountRemoved("<worker>")`, exported from the worker's contracts. */
  readonly contract: ReturnType<typeof accountRemoved>;
  /** The service the accounts sign in to, as the worker describes it to connect. */
  readonly service: Service;
  /** Everything the worker keeps about accounts: `changes(…).kept`, and its own. */
  readonly kept: readonly Kept<R>[];
  /** What else goes with time, whatever connect says: run with every look, before it. */
  readonly expire?: Effect.Effect<void, CallFailed, R>;
}

/**
 * Since when connect has not had an account, by the account's id: one record per worker, there only
 * while an account is missing. `removed` for one connect said it removed.
 */
const Missing = Schema.Record(
  Schema.String,
  Schema.Union([Schema.Finite, Schema.Literal("removed")])
);
type MissingSince = typeof Missing.Type;
const readMissing = Schema.decodeUnknownOption(Missing);

const missingIn = (key: string) => {
  const slot = { key, scope: "removed-accounts" };
  return {
    read: call(stateGet, slot).pipe(
      Effect.map((stored) =>
        Option.getOrElse(readMissing(stored), (): MissingSince => ({}))
      )
    ),
    write: (before: MissingSince, next: MissingSince) => {
      if (JSON.stringify(before) === JSON.stringify(next)) {
        return Effect.void;
      }
      return Object.keys(next).length === 0
        ? Effect.asVoid(call(stateTake, slot))
        : Effect.asVoid(call(stateSet, { ...slot, value: next }));
    },
  };
};

/**
 * Serves `<worker>::on-account-removed` and runs it at start, when connect says an account was
 * removed, once the engine is back after it was away, and every hour.
 */
export const forgetsRemoved = <R = never>(options: ForgetsRemoved<R>) => {
  const { contract, expire = Effect.void, kept, service } = options;

  const ownersNow = Effect.all(kept.map(({ owners }) => owners)).pipe(
    Effect.map(
      (each) =>
        new Map(each.flat().map((owner) => [owner.account_id, owner] as const))
    )
  );

  const suite = service.suite?.id ?? service.id;
  const ledger = missingIn(contract.id);

  const look = Effect.fnUntraced(function* lookOnce(
    event: typeof contract.input.Type.input
  ) {
    yield* expire;
    const now = yield* Clock.currentTimeMillis;
    const before = yield* ledger.read;
    const said = (owner: Owner) =>
      event?.status === "removed" &&
      event.service === suite &&
      event.account === owner.account;

    const missing: Record<string, MissingSince[string]> = {};
    const removed: Owner[] = [];
    let counting = 0;
    let unsaid = 0;
    for (const owner of (yield* ownersNow).values()) {
      const id = owner.account_id;
      const answer = yield* askConnect(service.id, owner);
      if (answer === "there") {
        continue;
      }
      const known = said(owner) ? "removed" : before[id];
      if (answer === "unsaid") {
        unsaid += 1;
        // Nothing learned: what is known so far is judged once connect answers.
        if (known !== undefined) {
          missing[id] = known;
        }
        continue;
      }
      const since = known ?? now;
      missing[id] = since;
      if (since === "removed" || now - since >= Duration.toMillis(MISSING)) {
        removed.push(owner);
      } else {
        counting += 1;
      }
    }
    // Written before anything goes, so a look cut short goes on without connect's event.
    yield* ledger.write(before, missing);

    for (const owner of removed) {
      for (const { forget } of kept) {
        yield* forget(owner);
      }
    }
    const left = removed.length === 0 ? new Map() : yield* ownersNow;
    const forgotten = new Set(
      removed.flatMap(({ account_id: id }) => (left.has(id) ? [] : [id]))
    );
    yield* ledger.write(
      missing,
      Object.fromEntries(
        Object.entries(missing).filter((each) => !forgotten.has(each[0]))
      )
    );
    const found = {
      forgotten: forgotten.size,
      missing: counting,
      waiting: removed.length - forgotten.size + unsaid,
    };
    (yield* EvlogLogger).set({ accounts: found });
    return found;
  });

  // Until connect serves its event, asked again ever less often, up to EVERY.
  const patiently = Schedule.exponential("2 seconds").pipe(
    Schedule.modifyDelay(({ duration }) =>
      Effect.succeed(Duration.min(duration, EVERY))
    )
  );

  return Layer.unwrap(
    Effect.gen(function* forgetting() {
      // One look at a time, each waiting its turn: an event during a look may be about an account
      // that look has asked about already.
      const oneAtATime = yield* Semaphore.make(1);
      const soon = yield* Latch.make(false);
      const live = implement(contract, ({ input }) =>
        look(input).pipe(
          Effect.tap(({ waiting }) => (waiting > 0 ? soon.open : Effect.void)),
          oneAtATime.withPermits(1)
        )
      );
      const hear = observe(
        {
          capture: ["input"],
          filters: { "input.status": { $eq: "removed" } },
          function_id: accountChanged.id,
        },
        contract,
        { id: contract.id }
      ).pipe(
        sayingChanges("observing the accounts connect removes"),
        Effect.retry(patiently)
      );
      const clock = Effect.gen(function* lookNowAndThen() {
        yield* Effect.sleep(FIRST);
        let wait = SOON;
        for (;;) {
          yield* soon.close;
          // Through the engine, so each look is an invocation with its wide event.
          const done = yield* call(contract, {}, { dispatch: "remote" }).pipe(
            saidOnce("looking for removed accounts")
          );
          if (done._tag === "Some" && done.value.waiting === 0) {
            wait = SOON;
            yield* Effect.raceFirst(
              Effect.sleep(EVERY),
              soon.await.pipe(Effect.andThen(Effect.sleep(SOON)))
            );
          } else {
            yield* Effect.sleep(wait);
            wait = Duration.min(Duration.times(wait, 2), EVERY);
          }
        }
      });
      const back = reconnects.pipe(Stream.runForEach(() => soon.open));
      return Layer.mergeAll(
        serve(live),
        ...[hear, clock, back].map((each) =>
          Layer.effectDiscard(Effect.forkScoped(each))
        )
      );
    })
  );
};

const Owned = Schema.Struct({ owner: Owner });
const readOwned = Schema.decodeUnknownOption(Owned);

/** The records of a scope of iii's `state` that say whose they are in an `owner` field. */
export const ownedIn = (scope: string): Kept<IIIWorker> => {
  const owned = Effect.gen(function* readOwners() {
    const { keys } = yield* call(stateKeys, { scope });
    const found = yield* Effect.all(
      keys.map((key) =>
        call(stateGet, { key, scope }).pipe(
          Effect.map((stored) => ({
            key,
            owner: Option.getOrUndefined(readOwned(stored))?.owner,
          }))
        )
      )
    );
    return found.flatMap(({ key, owner }) =>
      owner === undefined ? [] : [{ key, owner }]
    );
  });
  return {
    forget: ({ account_id }) =>
      Effect.gen(function* forgetOwned() {
        for (const { key, owner } of yield* owned) {
          if (owner.account_id === account_id) {
            yield* call(stateTake, { key, scope });
          }
        }
      }),
    owners: owned.pipe(Effect.map((found) => found.map(({ owner }) => owner))),
  };
};
