// Forgetting the accounts a person removed on Connections: what a worker keeps about one goes when
// connect no longer has it. connect's event is not enough, since a rename says "removed" of the old
// name too; nor is an account missing from connect's answers, since connect leaves out a record it
// cannot read. Both together delete at once. An account only missing (its event was missed, or it
// was renamed before) is deleted once a day of answers has said so.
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
import {
  stateGet,
  stateKeys,
  stateSet,
  stateSwap,
  stateTake,
} from "iii-effect/state";

import type { accountRemoved } from "./contract.ts";

export type { Kept, Owner } from "iii-effect-adapters/owner";

/** How often connect is asked with no event: what a missed one costs at most. */
const EVERY = Duration.hours(1);
/** The first wait before asking again about what is left; it doubles up to EVERY. */
const SOON = Duration.minutes(1);
/**
 * How long an account is missing before that alone counts as removed, and how many answers must
 * have said so, each half an hour or more after the one before: a clock that jumps ahead makes a
 * day pass, never the answers.
 */
const MISSING = Duration.days(1);
const ANSWERS = 12;
const APART = Duration.minutes(30);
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
  /** What else goes with time, whatever connect says: run with every look, after it. */
  readonly expire?: Effect.Effect<void, CallFailed, R>;
}

/**
 * What is known of an account connect does not have: `removed` once connect said it removed it, else
 * since when, and how many answers said so, the last one when.
 */
const KnownAbsence = Schema.Union([
  Schema.Literal("removed"),
  Schema.Struct({
    answers: Schema.Int,
    last: Schema.Finite,
    since: Schema.Finite,
  }),
]);
type Absence = typeof KnownAbsence.Type;

/** By the account's id: one record per worker, there only while an account is missing. */
const MissingRecord = Schema.Record(Schema.String, KnownAbsence);
type Missing = typeof MissingRecord.Type;
const readMissing = Schema.decodeUnknownOption(MissingRecord);

/** An absence after one more answer that connect does not have the account. */
const oneMore = (known: Absence | undefined, now: number): Absence => {
  if (known === "removed") {
    return known;
  }
  // A clock set back since makes what it counted worthless: a new day begins.
  if (known === undefined || known.last > now) {
    return { answers: 1, last: now, since: now };
  }
  return now - known.last < Duration.toMillis(APART)
    ? known
    : { ...known, answers: known.answers + 1, last: now };
};

const isRemoved = (absence: Absence) =>
  absence === "removed" ||
  (absence.answers >= ANSWERS &&
    absence.last - absence.since >= Duration.toMillis(MISSING));

const missingIn = (key: string) => {
  const slot = { key, scope: "removed-accounts" };
  return {
    read: call(stateGet, slot).pipe(
      Effect.map((stored) =>
        Option.getOrElse(readMissing(stored), (): Missing => ({}))
      )
    ),
    write: (before: Missing, next: Missing) => {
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

  /**
   * Whose records there are now, by the account's id, under every name they give it, and whether
   * every kind could be read. One kind that cannot does not hide the others.
   */
  const ownersNow = Effect.gen(function* readOwners() {
    const owners = new Map<string, Owner[]>();
    let unread = 0;
    for (const [at, { owners: read }] of kept.entries()) {
      const found = yield* read.pipe(
        saidOnce(`${contract.id}: reading whose the records ${at + 1} are`)
      );
      if (Option.isNone(found)) {
        unread += 1;
        continue;
      }
      for (const owner of found.value) {
        owners.set(owner.account_id, [
          ...(owners.get(owner.account_id) ?? []),
          owner,
        ]);
      }
    }
    return { owners, unread };
  });

  const suite = service.suite?.id ?? service.id;
  const ledger = missingIn(contract.id);

  const look = Effect.fnUntraced(function* lookOnce(
    event: typeof contract.input.Type.input
  ) {
    const now = yield* Clock.currentTimeMillis;
    const before = yield* ledger.read;
    const said = (owners: readonly Owner[]) =>
      event?.status === "removed" &&
      event.service === suite &&
      owners.some(({ account }) => account === event.account);

    const { owners: found, unread } = yield* ownersNow;
    // What could not be read may be about these: they are judged when it can.
    const missing: Record<string, Absence> =
      unread === 0
        ? {}
        : Object.fromEntries(
            Object.entries(before).filter(([id]) => !found.has(id))
          );
    const removed: Owner[] = [];
    let counting = 0;
    let unsaid = 0;
    for (const [id, owners] of found) {
      const [owner] = owners;
      if (owner === undefined) {
        continue;
      }
      const answer = yield* askConnect(service.id, owner);
      // connect has it: whatever was counted, or said of a name it had, is forgotten.
      if (answer === "there") {
        continue;
      }
      const known = said(owners) ? "removed" : before[id];
      if (answer === "unsaid") {
        unsaid += 1;
        // Nothing learned: what is known so far is judged once connect answers.
        if (known !== undefined) {
          missing[id] = known;
        }
        continue;
      }
      const absence = oneMore(known, now);
      missing[id] = absence;
      if (isRemoved(absence)) {
        removed.push(owner);
      } else {
        counting += 1;
      }
    }
    // Written before anything goes, so a look cut short goes on without connect's event.
    yield* ledger.write(before, missing);

    // Each account's records of each kind by themselves: one that fails keeps no other.
    for (const owner of removed) {
      for (const [at, { forget }] of kept.entries()) {
        yield* forget(owner).pipe(
          saidOnce(
            `${contract.id}: deleting the records ${at + 1} of account ${owner.account_id}`
          )
        );
      }
    }
    const left =
      removed.length === 0 ? { owners: found, unread } : yield* ownersNow;
    const forgotten = new Set(
      removed.flatMap(({ account_id: id }) =>
        left.unread > 0 || left.owners.has(id) ? [] : [id]
      )
    );
    yield* ledger.write(
      missing,
      Object.fromEntries(
        Object.entries(missing).filter((each) => !forgotten.has(each[0]))
      )
    );
    // Last and by itself, so nothing old holds up a removal.
    yield* expire.pipe(saidOnce(`${contract.id}: deleting what is old`));
    const result = {
      forgotten: forgotten.size,
      missing: counting,
      waiting: removed.length - forgotten.size + unsaid + left.unread,
    };
    (yield* EvlogLogger).set({ accounts: result });
    return result;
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
          // Only a look somebody else asked for: the clock knows of its own what is left.
          Effect.tap(({ waiting }) =>
            waiting > 0 && input !== undefined ? soon.open : Effect.void
          ),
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
          const settled = done._tag === "Some" && done.value.waiting === 0;
          if (settled) {
            wait = SOON;
          }
          const woken = yield* Effect.raceFirst(
            Effect.sleep(settled ? EVERY : wait).pipe(Effect.as(false)),
            soon.await.pipe(Effect.as(true))
          );
          if (woken) {
            // The engine is back, or an event left something: a minute from now, whatever the
            // wait had grown to.
            wait = SOON;
            yield* Effect.sleep(SOON);
          } else if (!settled) {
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
            stored,
            owner: Option.getOrUndefined(readOwned(stored))?.owner,
          }))
        )
      )
    );
    return found.flatMap(({ key, owner, stored }) =>
      owner === undefined ? [] : [{ key, owner, stored }]
    );
  });
  return {
    forget: ({ account_id }) =>
      Effect.gen(function* forgetOwned() {
        for (const { key, owner, stored } of yield* owned) {
          if (owner.account_id === account_id) {
            // Only what was read: the name may be another account's since, with a record of its own.
            // One written in the moment between these two calls goes too: for a cache, read again.
            const { swapped } = yield* call(stateSwap, {
              expected: stored,
              key,
              scope,
              value: null,
            });
            if (swapped) {
              yield* call(stateTake, { key, scope });
            }
          }
        }
      }),
    owners: owned.pipe(Effect.map((found) => found.map(({ owner }) => owner))),
  };
};
