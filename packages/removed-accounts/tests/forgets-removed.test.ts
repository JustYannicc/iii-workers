// When what a worker keeps about an account goes: with connect's word that it was removed, or a day
// after connect stopped having it; and never for an account that is only renamed, signed out, or
// that connect could not answer for. connect and the worker's records are stand-ins.
import assert from "node:assert/strict";

import type { Service } from "connect/contracts";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { call, memoryState, testLayer } from "iii-effect";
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

const world = () => {
  const connect = connectAccounts("notes", "acme");
  const state = memoryState();
  const records: Owner[] = [];
  const observed: unknown[] = [];
  let busy = false;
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
    ],
    service: SERVICE,
  });
  const run = async <A, E>(program: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(
      program.pipe(
        Effect.provide(
          Layer.mergeAll(forgetting, connect.layer).pipe(
            Layer.provideMerge(
              testLayer({
                onObserve: (observer) => {
                  observed.push(observer);
                },
                state,
              })
            ),
            Layer.provideMerge(TestClock.layer())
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
    run,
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
