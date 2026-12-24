// When what a worker keeps about an account goes: with connect's word that it was removed, or a day
// after connect stopped having it; and never for an account that is only renamed, signed out, or
// that connect could not answer for. connect and the worker's records are stand-ins.
import assert from "node:assert/strict";

import type { Service } from "connect/contracts";
import { Clock, Effect, Layer, PubSub, Stream } from "effect";
import { TestClock } from "effect/testing";
import { call, CallFailed, memoryState, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { accountRemoved } from "../src/contract.ts";
import { forgetsRemoved, ownerOf } from "../src/index.ts";
import type { Owner } from "../src/index.ts";
import { connectAccounts } from "../src/testing.ts";

const contract = accountRemoved("notes");
const SERVICE: Service = {
  api: { base_url: "https://notes.example.com" },
  auth: { in: "header", type: "api_key" },
  id: "notes",
  name: "Notes",
  suite: { id: "acme", name: "Acme" },
};

/** A clock that stands at `ms` and wakes nobody, so the worker's own looks rest. */
const clockAt = (ms: number) => {
  const nanos = BigInt(ms) * 1_000_000n;
  return Layer.succeed(Clock.Clock, {
    currentTimeMillis: Effect.succeed(ms),
    currentTimeMillisUnsafe: () => ms,
    currentTimeNanos: Effect.succeed(nanos),
    currentTimeNanosUnsafe: () => nanos,
    monotonicTimeNanos: Effect.succeed(nanos),
    monotonicTimeNanosUnsafe: () => nanos,
    sleep: () => Effect.never,
  });
};

const world = () => {
  const connect = connectAccounts("notes", "acme");
  const state = memoryState();
  const records: Owner[] = [];
  const observed: unknown[] = [];
  let busy = false;
  let engineAway = false;
  let expired = 0;
  let expiry: Effect.Effect<void> = Effect.void;
  let looks = 0;
  const back = Effect.runSync(PubSub.unbounded<undefined>());
  /** A second kind of record, which cannot be read or deleted while it is broken. */
  let broken = false;
  let unreadable = false;
  const others: Owner[] = [];
  const keep = (name: string) => {
    const owner = ownerOf(connect.add(name));
    assert.ok(owner !== undefined);
    records.push(owner);
  };
  const forgetting = forgetsRemoved<IIIWorker>({
    contract,
    kept: [
      {
        forget: ({ account_id }) =>
          Effect.sync(() => {
            if (!busy) {
              const left = records.filter(
                (each) => each.account_id !== account_id
              );
              records.splice(0, records.length, ...left);
            }
          }),
        owners: Effect.sync(() => [...records]),
      },
      {
        forget: ({ account_id }) =>
          broken
            ? Effect.die(new Error("a record that does not decode"))
            : Effect.sync(() => {
                const left = others.filter(
                  (each) => each.account_id !== account_id
                );
                others.splice(0, others.length, ...left);
              }),
        owners: Effect.suspend(() =>
          unreadable
            ? Effect.die(new Error("state does not answer"))
            : Effect.succeed([...others])
        ),
      },
    ],
    expire: Effect.suspend(() => {
      expired += 1;
      return expiry;
    }),
    service: SERVICE,
  });
  const run = async <A, E>(
    program: Effect.Effect<A, E, IIIWorker>,
    clock: Layer.Layer<never> = TestClock.layer()
  ) =>
    await Effect.runPromise(
      program.pipe(
        Effect.provide(
          Layer.mergeAll(forgetting, connect.layer).pipe(
            Layer.provideMerge(
              testLayer({
                intercept: (made, proceed) => {
                  if (made.functionId !== contract.id) {
                    return proceed;
                  }
                  looks += 1;
                  return engineAway
                    ? Effect.fail(
                        new CallFailed({
                          code: "TIMEOUT",
                          functionId: made.functionId,
                          message: "the engine is away",
                        })
                      )
                    : proceed;
                },
                reconnects: Stream.fromPubSub(back),
                onObserve: (observer) => {
                  observed.push(observer);
                },
                state,
              })
            ),
            Layer.provideMerge(clock)
          )
        )
      )
    );
  return {
    connect,
    keep,
    kept: () => records.map(({ account }) => account),
    ledger: () =>
      state("state::get", { key: contract.id, scope: "removed-accounts" })
        ?.value,
    observed,
    /** The engine is there again: the worker is told so. */
    comeBack: Effect.suspend(() => {
      engineAway = false;
      return PubSub.publish(back, undefined);
    }),
    expired: () => expired,
    goAway: () => {
      engineAway = true;
    },
    keepOther: (owner: Owner) => {
      others.push(owner);
    },
    looks: () => looks,
    othersKept: () => others.map(({ account }) => account),
    records,
    run,
    setUnreadable: (now: boolean) => {
      unreadable = now;
    },
    setBroken: (now: boolean) => {
      broken = now;
    },
    setExpiry: (next: Effect.Effect<void>) => {
      expiry = next;
    },
    setBusy: (now: boolean) => {
      busy = now;
    },
  };
};

const look = call(contract, {});
/** connect's event, as its observer receives it. */
const told = (account: string, service = "acme") =>
  call(contract, { input: { account, service, status: "removed" } });
const hours = (n: number) => TestClock.adjust(`${n} hours`);

test("connect says an account was removed: what is kept about it goes at once, the rest stays", async () => {
  const at = world();
  at.keep("work");
  at.keep("home");
  at.connect.remove("work");
  assert.deepEqual(await at.run(told("work")), {
    forgotten: 1,
    missing: 0,
    waiting: 0,
  });
  assert.deepEqual(at.kept(), ["home"]);
  assert.equal(at.ledger(), null, "nothing of the account is left behind");
});

test("a rename, which connect says as removed under the old name, deletes nothing", async () => {
  const at = world();
  at.keep("work");
  at.connect.rename("work", "office");
  await at.run(
    told("work").pipe(Effect.andThen(hours(48)), Effect.andThen(look))
  );
  assert.deepEqual(at.kept(), ["work"]);
});

test("an account that needs its person, or whose id connect made anew, keeps everything", async () => {
  const at = world();
  at.keep("work");
  at.connect.change("work", { status: "needs_sign_in" });
  await at.run(told("work"));
  at.connect.change("work", {
    account_id: "00000000-0000-4000-8000-00000000abcd",
  });
  await at.run(told("work"));
  assert.deepEqual(at.kept(), ["work"]);
});

test("a missed event is made up for once the account has been missing for a day", async () => {
  const at = world();
  at.keep("work");
  at.connect.remove("work");
  const [first, soon, later] = await at.run(
    Effect.gen(function* overADay() {
      const one = yield* look;
      yield* hours(2);
      const two = yield* look;
      yield* hours(22);
      return [one, two, yield* look] as const;
    })
  );
  assert.deepEqual(first, { forgotten: 0, missing: 1, waiting: 0 });
  assert.deepEqual(soon, first);
  // The worker's own hourly look may have been the one to delete it.
  assert.equal(later.missing, 0);
  assert.deepEqual(at.kept(), []);
  assert.equal(at.ledger(), null);
});

test("an account that is back before the day is over starts a new day when it goes missing again", async () => {
  const at = world();
  at.keep("work");
  at.connect.rename("work", "hidden");
  const hidden = "00000000-0000-4000-8000-00000000dead";
  at.connect.change("hidden", { account_id: hidden, connected_at: "never" });
  await at.run(look);
  assert.notEqual(at.ledger(), null);
  at.connect.change("hidden", {
    account_id: "00000000-0000-4000-8000-000000000001",
  });
  await at.run(look);
  assert.equal(at.ledger(), null);
  assert.deepEqual(at.kept(), ["work"]);
});

test("connect away, or not knowing the service yet, deletes nothing and is asked again soon", async () => {
  const at = world();
  at.keep("work");
  at.connect.remove("work");
  at.connect.setAway(true);
  assert.deepEqual(await at.run(told("work")), {
    forgotten: 0,
    missing: 0,
    waiting: 1,
  });
  at.connect.setAway(false);
  at.connect.setRegistered(false);
  const unknown = await at.run(told("work"));
  assert.equal(unknown.waiting, 1);
  assert.deepEqual(at.kept(), ["work"]);
  // connect's word is not lost with its answer: the first look it answers deletes.
  at.connect.setRegistered(true);
  const answered = await at.run(look);
  assert.equal(answered.forgotten, 1);
  assert.deepEqual(at.kept(), []);
});

test("what cannot go yet stays named and goes at a later look, with no second event", async () => {
  const at = world();
  at.keep("work");
  at.connect.remove("work");
  at.setBusy(true);
  assert.deepEqual(await at.run(told("work")), {
    forgotten: 0,
    missing: 0,
    waiting: 1,
  });
  at.setBusy(false);
  const later = await at.run(look);
  assert.equal(later.forgotten, 1);
  assert.deepEqual(at.kept(), []);
});

test("another suite's account of the same name is not this one", async () => {
  const at = world();
  at.keep("work");
  at.connect.remove("work");
  const other = await at.run(told("work", "elsewhere"));
  assert.equal(other.forgotten, 0);
  assert.deepEqual(at.kept(), ["work"]);
});

test("the worker hears connect's removals and looks by itself", async () => {
  const at = world();
  at.keep("work");
  at.connect.remove("work");
  await at.run(hours(26));
  assert.deepEqual(at.kept(), []);
  assert.deepEqual(at.observed, [
    {
      options: { id: contract.id },
      source: {
        capture: ["input"],
        filters: { "input.status": { $eq: "removed" } },
        function_id: "connect::accounts::on-changed",
      },
      target: contract.id,
    },
  ]);
});

test("a record connect cannot read for 25 hours is no account gone", async () => {
  const at = world();
  at.keep("work");
  at.connect.remove("work");
  at.connect.setUnreadable(true);
  await at.run(hours(25).pipe(Effect.andThen(look)));
  assert.deepEqual(at.kept(), ["work"]);
  assert.equal(at.ledger(), null, "nothing is counted against it");
});

const HOUR = 3_600_000;
const START = 1_800_000_000_000;

/** One look by hand at a time of the test's own. */
const lookAt = async (at: ReturnType<typeof world>, ms: number) =>
  await at.run(look, clockAt(ms));

test("a clock that jumps a day ahead between two answers deletes nothing", async () => {
  const at = world();
  at.keep("work");
  at.connect.remove("work");
  await lookAt(at, START);
  const jumped = await lookAt(at, START + 30 * HOUR);
  assert.equal(jumped.missing, 1);
  assert.deepEqual(at.kept(), ["work"]);
});

test("twelve answers are needed, a half hour or more apart, however long ago the first was", async () => {
  const at = world();
  at.keep("work");
  at.connect.remove("work");
  const later = START + 30 * HOUR;
  await lookAt(at, START);
  // The second counts; a minute apart, the twenty after it are one and the same.
  for (let minute = 0; minute <= 20; minute += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each look follows the one before it
    await lookAt(at, later + minute * 60_000);
  }
  // The third to the eleventh.
  for (let half = 1; half <= 9; half += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each look follows the one before it
    await lookAt(at, later + (half * HOUR) / 2);
  }
  assert.deepEqual(at.kept(), ["work"]);
  await lookAt(at, later + 5 * HOUR);
  assert.deepEqual(at.kept(), []);
});

test("a count goes on after connect did not answer", async () => {
  const at = world();
  at.keep("work");
  at.connect.remove("work");
  const later = START + 30 * HOUR;
  await lookAt(at, START);
  for (let half = 0; half < 11; half += 1) {
    assert.deepEqual(at.kept(), ["work"], `after ${half + 1} answers`);
    at.connect.setAway(true);
    // oxlint-disable-next-line no-await-in-loop -- each look follows the one before it
    const away = await lookAt(at, later + (half * HOUR) / 2 - 60_000);
    assert.equal(away.waiting, 1);
    at.connect.setAway(false);
    // oxlint-disable-next-line no-await-in-loop -- each look follows the one before it
    await lookAt(at, later + (half * HOUR) / 2);
  }
  assert.deepEqual(at.kept(), []);
});

test("a kind of record that cannot be read hides no other, and is asked about again without a second event", async () => {
  const at = world();
  at.keep("work");
  for (const owner of at.records) {
    at.keepOther(owner);
  }
  at.connect.remove("work");
  at.setUnreadable(true);
  at.setBroken(true);
  const during = await at.run(told("work"));
  assert.deepEqual(during, { forgotten: 0, missing: 0, waiting: 2 });
  assert.deepEqual(at.kept(), [], "what could be read is gone");
  const remembered = at.ledger();
  assert.deepEqual(Object.values(remembered ?? {}), ["removed"]);
  // Nothing that can be read names it any more, so a look finds nobody and must still remember it.
  const again = await at.run(look);
  assert.deepEqual(again, { forgotten: 0, missing: 0, waiting: 1 });
  assert.deepEqual(at.ledger(), remembered);
  at.setUnreadable(false);
  at.setBroken(false);
  const after = await at.run(look);
  assert.equal(after.forgotten, 1);
  assert.deepEqual(at.othersKept(), []);
  assert.equal(at.ledger(), null);
});

test("a clock set back begins the day again, which then has to pass whole", async () => {
  const at = world();
  at.keep("work");
  at.connect.remove("work");
  const early = START - 100 * HOUR;
  /** An answer every half hour of the clock's new time. */
  const answers = async (from: number, to: number) => {
    for (let half = from; half <= to; half += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each look follows the one before it
      await lookAt(at, early + (half * HOUR) / 2);
    }
  };
  await lookAt(at, START);
  await answers(0, 47);
  assert.deepEqual(at.kept(), ["work"]);
  await answers(48, 48);
  assert.deepEqual(at.kept(), []);
});

test("a removal said while connect does not answer is forgotten once connect has the account", async () => {
  const at = world();
  at.keep("work");
  at.connect.rename("work", "office");
  at.connect.setAway(true);
  // connect says removed of the old name too.
  await at.run(told("work"));
  assert.notEqual(at.ledger(), null);
  at.connect.setAway(false);
  await at.run(look);
  assert.equal(at.ledger(), null);
  at.connect.remove("office");
  const after = await at.run(look);
  assert.equal(after.missing, 1);
  assert.deepEqual(at.kept(), ["work"], "one answer is not enough again");
});

test("an account whose records give it two names is matched by either", async () => {
  const at = world();
  at.keep("work");
  const [first] = at.records;
  assert.ok(first !== undefined);
  at.keepOther({ ...first, account: "office" });
  at.connect.remove("work");
  const done = await at.run(told("office"));
  assert.equal(done.forgotten, 1);
  assert.deepEqual([...at.kept(), ...at.othersKept()], []);
});

test("one kind of record that cannot be deleted holds up neither the other nor another account", async () => {
  const at = world();
  at.keep("work");
  at.keep("home");
  for (const owner of at.records) {
    at.keepOther(owner);
  }
  at.connect.remove("work");
  at.connect.remove("home");
  at.setBroken(true);
  await at.run(told("work").pipe(Effect.andThen(told("home"))));
  assert.deepEqual(at.kept(), []);
  assert.deepEqual(at.othersKept(), ["work", "home"]);
  at.setBroken(false);
  const done = await at.run(look);
  assert.equal(done.forgotten, 2);
  assert.deepEqual(at.othersKept(), []);
});

test("what is old failing to go does not hold up a removed account", async () => {
  const at = world();
  at.keep("work");
  at.connect.remove("work");
  at.setExpiry(Effect.die(new Error("one bad old row")));
  const done = await at.run(told("work"));
  assert.equal(done.forgotten, 1);
  assert.equal(at.expired(), 1);
  assert.deepEqual(at.kept(), []);
});

test("after hours away the worker looks a minute after the engine is back, not an hour later", async () => {
  const at = world();
  at.goAway();
  const [away, later] = await at.run(
    Effect.gen(function* outage() {
      yield* hours(3);
      const before = at.looks();
      yield* at.comeBack;
      yield* TestClock.adjust("2 minutes");
      return [before, at.looks()] as const;
    })
  );
  assert.equal(later, away + 1);
});

test("something that cannot go for long is looked at ever less often, not every minute", async () => {
  const at = world();
  at.keep("work");
  at.connect.remove("work");
  at.setBusy(true);
  await at.run(told("work").pipe(Effect.andThen(hours(6))));
  // 1, 2, 4, 8, 16 and 32 minutes, then hourly, and the one the event asked for.
  assert.ok(at.looks() < 16, String(at.looks()));
  assert.deepEqual(at.kept(), ["work"]);
});
