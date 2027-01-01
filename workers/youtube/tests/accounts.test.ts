// Account discovery on connect's stand-in.
import assert from "node:assert/strict";

import { getAccount, listAccounts } from "connect/contracts";
import { withConnect } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, serve } from "iii-effect";
import { stateGet } from "iii-effect/state";
import { test } from "vitest";

import {
  AccountChecks,
  accountsToRead,
  channelChecks,
} from "../src/accounts.ts";
import { BUDGET_SCOPE } from "../src/budget.ts";
import { watchingAccounts } from "../src/contracts.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { providers } from "../src/watching.ts";
import { accountRow as row, ok, page, SETTINGS, success } from "./fixtures.ts";

const connected = (tuned: Partial<typeof SETTINGS> = {}) => {
  const checks: string[] = [];
  const logged: unknown[] = [];
  const memory = AccountChecks.defaultValue();
  const world = {
    accounts: [row("b"), row("a")],
    logged,
    channels: new Set(["a", "b"]),
    checks,
    failed: new Set<string>(),
    incomplete: new Set<string>(),
    ids: true,
    replaced: false,
  };
  const { run } = withConnect(
    serve(...providers).pipe(
      Layer.provide(settings.of({ ...SETTINGS, ...tuned })),
      Layer.provide(Layer.succeed(AccountChecks, memory))
    ),
    ({ account = "a" }) => {
      world.checks.push(account);
      if (world.failed.has(account)) {
        return { body: {}, status: 503 };
      }
      if (world.incomplete.has(account)) {
        return ok({ items: [], pageInfo: { totalResults: 1 } });
      }
      if (account === "a" && !world.channels.has(account)) {
        return ok({ pageInfo: { totalResults: 0 } });
      }
      return ok(page(world.channels.has(account) ? [{ id: "UC1" }] : []));
    },
    {
      service: service.service,
      onEvent: (event) => {
        if (event.youtube !== undefined) {
          logged.push(event.youtube);
        }
      },
      intercept: ({ functionId, payload }, proceed) => {
        if (functionId === listAccounts.id) {
          assert.deepEqual(payload, { delivery: false, service: "youtube" });
          return Effect.succeed({ accounts: world.accounts });
        }
        if (functionId === getAccount.id && (!world.ids || world.replaced)) {
          const { account } = Schema.decodeUnknownSync(getAccount.input)(
            payload
          );
          const found = row(account ?? "a");
          return Effect.succeed(
            world.replaced ? { ...found, account_id: "replacement" } : found
          );
        }
        return proceed;
      },
    }
  );
  return { memory, run, world };
};

const discoverNames = accountsToRead.pipe(
  Effect.map((answer) => answer.accounts)
);
const accounts = call(watchingAccounts, {}).pipe(
  Effect.map((answer) => answer.accounts)
);

test("only a confirmed missing channel excludes an account, even when it is the default", async () => {
  const { run, world } = connected();
  world.channels.delete("a");
  world.accounts.push(
    row("c", { status: "needs_sign_in" }),
    row("d", { services: ["gmail"] })
  );
  assert.deepEqual(success(await run(accounts)), ["b", "c"]);
  assert.deepEqual(world.checks.toSorted(), ["a", "b"]);
});

test("a failed check stays visible and is tried again, with the default first", async () => {
  const { run, world } = connected();
  world.failed.add("a");
  world.incomplete.add("b");
  assert.deepEqual(success(await run(accounts)), ["a", "b"]);
  world.failed.clear();
  world.incomplete.clear();
  world.channels.delete("a");
  assert.deepEqual(success(await run(accounts)), ["b"]);
  assert.deepEqual(world.checks.toSorted(), ["a", "a", "b", "b"]);
});

test("a channel is remembered for a day, its absence for an hour", async () => {
  const { run, world } = connected();
  world.channels.delete("a");
  const answers = success(
    await run(
      Effect.gen(function* checking() {
        const first = yield* discoverNames;
        world.channels = new Set(["a"]);
        yield* TestClock.adjust("59 minutes");
        const before = yield* discoverNames;
        yield* TestClock.adjust("1 minute");
        const hour = yield* discoverNames;
        yield* TestClock.adjust("23 hours");
        const day = yield* discoverNames;
        return [first, before, hour, day];
      }).pipe(
        Effect.provide(settings.of(SETTINGS)),
        Effect.provideService(AccountChecks, new Map()),
        Effect.provide(TestClock.layer())
      )
    )
  );
  assert.deepEqual(answers, [["b"], ["b"], ["a", "b"], ["a"]]);
  assert.deepEqual(world.checks.toSorted(), ["a", "a", "b", "b"]);
});

test("a failed check after an absence expires keeps the account visible and is retried", async () => {
  const { run, world } = connected();
  world.channels.delete("a");
  const answers = success(
    await run(
      Effect.gen(function* checking() {
        const first = yield* discoverNames;
        yield* TestClock.adjust("1 hour");
        world.failed.add("a");
        const failing = yield* discoverNames;
        world.failed.clear();
        world.channels.add("a");
        return [first, failing, yield* discoverNames];
      }).pipe(
        Effect.provide(settings.of(SETTINGS)),
        Effect.provideService(AccountChecks, new Map()),
        Effect.provide(TestClock.layer())
      )
    )
  );
  assert.deepEqual(answers, [["b"], ["a", "b"], ["a", "b"]]);
  assert.equal(world.checks.filter((name) => name === "a").length, 3);
});

test("a new account under the same name gets its own channel check", async () => {
  const { run, world } = connected();
  world.accounts = [row("a")];
  world.channels.clear();
  assert.deepEqual(success(await run(accounts)), []);
  world.replaced = true;
  world.channels.add("a");
  assert.deepEqual(success(await run(accounts)), ["a"]);
  assert.deepEqual(world.checks, ["a", "a"]);
});

test("an account without an id is checked every time", async () => {
  const { run, world } = connected();
  world.ids = false;
  assert.deepEqual(success(await run(accounts)), ["a", "b"]);
  world.channels.clear();
  assert.deepEqual(success(await run(accounts)), []);
  assert.deepEqual(world.checks.toSorted(), ["a", "a", "b", "b"]);
});

test("discovery spends the call budget even with no quota reserved for checks", async () => {
  const { run } = connected({ look_share_percent: 0 });
  const [both, spent] = success(
    await run(
      Effect.all([
        accounts,
        call(stateGet, { key: "today", scope: BUDGET_SCOPE }),
      ])
    )
  );
  assert.deepEqual(both, ["a", "b"]);
  assert.deepEqual(
    Schema.decodeUnknownSync(
      Schema.Struct({ looked: Schema.Int, units: Schema.Int })
    )(spent),
    { looked: 0, units: 2 }
  );
});

test("the account listing logs only units actually spent, including failed requests", async () => {
  const { run, world } = connected({ daily_units: 2 });
  world.failed.add("a");
  success(await run(Effect.all([accounts, accounts])));
  assert.deepEqual(world.logged, [
    { accounts: 2, units: 2 },
    { accounts: 2, units: 0 },
  ]);
});

test("forgetting an account removes only its channel check", async () => {
  const { memory, run, world } = connected();
  assert.deepEqual(success(await run(accounts)), ["a", "b"]);
  const owners = channelChecks.owners.pipe(
    Effect.provideService(AccountChecks, memory)
  );
  const old = success(await run(owners)).find(({ account }) => account === "a");
  assert.ok(old);
  success(
    await run(
      channelChecks
        .forget(old)
        .pipe(Effect.provideService(AccountChecks, memory))
    )
  );
  assert.deepEqual(
    success(await run(owners)).map(({ account }) => account),
    ["b"]
  );
  world.channels.clear();
  assert.deepEqual(success(await run(accounts)), ["b"]);
  assert.deepEqual(world.checks.toSorted(), ["a", "a", "b"]);
});
