import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Fiber } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { onTestFinished, test, vi } from "vitest";

import { findAccount, services } from "../src/accounts.ts";
import { retryMissedChecks } from "../src/check-recovery.ts";
import { offline } from "../src/check-retry.ts";
import { checkAll, retryChecks } from "../src/check.ts";
import { checksFinished, isServiceAccount } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { checkAccountsLive, listAccountsLive } from "../src/functions.ts";
import { keeperStatusLive } from "../src/keeper.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { say, sayingOf } from "../src/said.ts";
import { TokenStore } from "../src/token-store.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const service: Service = {
  api: { base_url: provider.service.api.base_url },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "search",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Search",
};
const key = "synthetic-search-key";
const setup = (intercept?: Parameters<typeof makeWorld>[1]) => {
  provider.keys.set(key, { email: "reader@example.com", id: "reader" });
  const world = makeWorld({}, intercept);
  const { run, close } = open(world);
  onTestFinished(close);
  return { world, run };
};

const linked = Effect.gen(function* linked() {
  yield* services.set(service.id, service);
  yield* linkNewKeyLive.handler({ key, service: service.id });
  return yield* findAccount(service.id, "reader-example-com");
});

test("a missed daily check keeps the last result and retries after one minute, then two", async () => {
  const { world, run } = setup();
  const exit = await run(
    Effect.gen(function* missed() {
      const before = yield* linked;
      yield* TestClock.adjust("24 hours");
      world.readsDown = true;
      assert.deepEqual((yield* checkAll(false)).unreachable, [
        "search:reader-example-com",
      ]);
      const [row] = (yield* listAccountsLive.handler({})).accounts;
      assert.ok(row);
      assert.equal(row.status, "connected");
      assert.equal(row.checked_at, before.checked_at);
      assert.equal(row.last_error, undefined);
      assert.equal(row.check_pending, true);
      yield* TestClock.adjust("59 seconds");
      assert.deepEqual((yield* checkAll(false)).unreachable, []);
      yield* TestClock.adjust("1 second");
      assert.deepEqual((yield* checkAll(false)).unreachable, [
        "search:reader-example-com",
      ]);
      world.readsDown = false;
      yield* TestClock.adjust("119 seconds");
      assert.deepEqual((yield* checkAll(false)).checked, []);
      yield* TestClock.adjust("1 second");
      assert.deepEqual((yield* checkAll(false)).checked, [
        "search:reader-example-com",
      ]);
      assert.deepEqual((yield* checkAll(false)).checked, []);
      const after = yield* findAccount(service.id, "reader-example-com");
      assert.equal(after.last_error, undefined);
      assert.equal(after.check_retry, undefined);
      assert.notEqual(after.checked_at, before.checked_at);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test.each(["a successful read", "a fresh vault check"])(
  "%s wakes the running worker and tells the open page once",
  async (signal) => {
    const finished = Effect.runSync(Deferred.make<undefined>());
    let notices = 0;
    const { world, run } = setup(({ functionId }, proceed) => {
      if (functionId === "configuration::list") {
        return Effect.succeed({ configurations: [{ id: "secrets" }] });
      }
      if (functionId === "configuration::get") {
        return Effect.succeed({
          id: "secrets",
          value: { backend: { provider: "worker", worker: "onepassword" } },
        });
      }
      if (functionId === "secrets::list") {
        return Effect.succeed({ secrets: [] });
      }
      if (functionId === "onepassword::status") {
        return Effect.succeed({
          reason: "ok",
          reachable: true,
          token: true,
          vault: true,
        });
      }
      if (functionId !== checksFinished.id) {
        return proceed;
      }
      notices += 1;
      return Deferred.succeed(finished, undefined).pipe(Effect.as({}));
    });
    const exit = await run(
      Effect.gen(function* resumed() {
        yield* linked;
        yield* Effect.forkScoped(retryMissedChecks, { startImmediately: true });
        world.readsDown = true;
        assert.deepEqual((yield* checkAll(true)).unreachable, [
          "search:reader-example-com",
        ]);
        const calls = provider.apiCalls.length;
        world.readsDown = false;
        if (signal === "a fresh vault check") {
          const status = yield* keeperStatusLive.handler({ fresh: true });
          assert.equal(status.keeper, "onepassword");
          assert.equal(status.state, "working");
        } else {
          const store = yield* TokenStore;
          world.secrets.set("OTHER", "synthetic");
          yield* store.read("OTHER");
          yield* store.read("OTHER");
        }
        yield* Deferred.await(finished);
        const [row] = (yield* listAccountsLive.handler({})).accounts;
        assert.ok(row);
        assert.equal(row.check_pending, undefined);
        assert.equal(row.last_error, undefined);
        assert.equal(provider.apiCalls.length - calls, 1);
        assert.equal(notices, 1);
        assert.equal(world.events.length, 1, "no second sign-in announcement");
      }).pipe(Effect.scoped)
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  }
);

test.each(["credentials.store-silent", "oauth.store-silent"] as const)(
  "a restart and recovery together clear an older %s error only once",
  async (id) => {
    const { world, run } = setup();
    const exit = await run(
      Effect.gen(function* restart() {
        const before = yield* linked;
        world.changeAccount(service.id, before.account, (record) => ({
          ...record,
          last_error: sayingOf(say(id)),
        }));
        const [row] = (yield* listAccountsLive.handler({})).accounts;
        assert.ok(row);
        assert.equal(row.check_pending, true);
        assert.equal(row.last_error, undefined);
        assert.equal(row.checked_at, undefined);
        const calls = provider.apiCalls.length;
        const results = yield* Effect.all(
          [retryChecks("start"), retryChecks("store"), checkAll(false)],
          { concurrency: "unbounded" }
        );
        assert.deepEqual(
          results.flatMap((result) => result.checked),
          ["search:reader-example-com"]
        );
        assert.equal(provider.apiCalls.length - calls, 1);
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  }
);

test("a server without a route retries, a service error waits for the next round", async () => {
  const { world, run } = setup();
  const exit = await run(
    Effect.gen(function* network() {
      const before = yield* linked;
      const missed = yield* checkAll(true).pipe(
        Effect.provideService(FetchHttpClient.Fetch, async () => {
          await Promise.resolve();
          throw new TypeError("fetch failed", {
            cause: Object.assign(new Error("no route"), {
              code: "ENETUNREACH",
            }),
          });
        })
      );
      assert.deepEqual(missed.unreachable, ["search:reader-example-com"]);
      assert.ok((yield* findAccount(service.id, before.account)).check_retry);
      assert.deepEqual((yield* retryChecks("store")).checked, []);
      yield* TestClock.adjust("1 minute");
      provider.wantsClientId = true;
      const refused = yield* retryChecks("timer");
      provider.wantsClientId = false;
      assert.deepEqual(refused.unreachable, ["search:reader-example-com"]);
      const failed = yield* findAccount(service.id, before.account);
      assert.equal(failed.check_retry, undefined);
      assert.equal(failed.last_error?.id, "check.answered");
      yield* TestClock.adjust("5 hours");
      const calls = provider.apiCalls.length;
      yield* retryChecks("start");
      yield* retryChecks("store");
      yield* checkAll(false);
      assert.equal(provider.apiCalls.length, calls);
      yield* TestClock.adjust("1 hour");
      world.readsDown = true;
      yield* checkAll(false);
      const waiting = yield* findAccount(service.id, before.account);
      assert.deepEqual(waiting.last_error, failed.last_error);
      assert.equal(waiting.checked_at, failed.checked_at);
      world.readsDown = false;
      assert.deepEqual((yield* retryChecks("store")).checked, [
        "search:reader-example-com",
      ]);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a real refusal on recovery needs a person and stops retries", async () => {
  const { world, run } = setup();
  const exit = await run(
    Effect.gen(function* refused() {
      yield* linked;
      world.readsDown = true;
      yield* checkAll(true);
      world.readsDown = false;
      provider.keys.delete(key);
      assert.deepEqual((yield* retryChecks("start")).needs_sign_in, [
        "search:reader-example-com",
      ]);
      const [row] = (yield* listAccountsLive.handler({})).accounts;
      assert.equal(row?.status, "needs_sign_in");
      assert.equal(row.check_pending, undefined);
      assert.equal(row.reason, "Search refused the key.");
      const calls = provider.apiCalls.length;
      yield* retryChecks("store");
      yield* checkAll(false);
      assert.equal(provider.apiCalls.length, calls);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a forbidden read and an absent service do not keep waking the page", async () => {
  const { world, run } = setup();
  const exit = await run(
    Effect.gen(function* noAccess() {
      const before = yield* linked;
      assert.ok(before.secret !== undefined);
      const name = before.secret.slice("secret://".length);
      world.readsDown = true;
      yield* checkAll(true);
      world.readsDown = false;
      yield* services.remove(service.id);
      assert.deepEqual((yield* retryChecks("store")).unreachable, []);
      yield* services.set(service.id, service);
      world.forbidden.add(name);
      assert.equal((yield* retryChecks("start")).unreachable.length, 1);
      const after = yield* findAccount(service.id, before.account);
      assert.equal(after.last_error?.id, "token-store.read-denied");
      assert.equal(after.check_retry, undefined);
      assert.deepEqual((yield* retryChecks("start")).unreachable, []);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("an unreachable first address alone does not make the server offline", () => {
  const noRoute = Object.assign(new Error("no route"), { code: "ENETUNREACH" });
  const refused = Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
  const mixed = Object.assign(
    new AggregateError([noRoute, refused], "failed"),
    { code: noRoute.code }
  );
  assert.equal(offline(new TypeError("fetch failed", { cause: mixed })), false);
  assert.equal(offline(new AggregateError([noRoute, noRoute], "failed")), true);
  assert.equal(
    offline(Object.assign(new Error("one host"), { code: "EHOSTUNREACH" })),
    false
  );
});

test.each(["blocked site", "disabled member"])(
  "a %s leaves the account intact and stops repeated page updates",
  async (reason) => {
    const { world, run } = setup();
    const exit = await run(
      Effect.gen(function* blocked() {
        const before = yield* linked;
        world.readsDown = true;
        yield* checkAll(true);
        world.readsDown = false;
        if (reason === "blocked site") {
          yield* services.set(service.id, {
            ...service,
            api: { base_url: "https://{site}" },
            site: {
              example: "search.example.com",
              kind: "host",
              name: "Server",
            },
          });
          world.changeAccount(service.id, before.account, (record) => ({
            ...record,
            site: "localhost",
          }));
        } else {
          yield* services.remove(service.id);
          yield* services.set("other", {
            ...service,
            id: "other",
            suite: { id: service.id, name: service.name },
          });
        }
        yield* TestClock.adjust("1 minute");
        assert.equal((yield* retryChecks("timer")).needs_sign_in.length, 1);
        yield* TestClock.adjust("1 minute");
        assert.deepEqual((yield* retryChecks("timer")).needs_sign_in, []);
        const after = yield* findAccount(service.id, before.account);
        assert.equal(after.status, "connected");
        assert.equal(after.check_retry, undefined);
      }).pipe(Effect.provide(TestClock.layer()))
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  }
);

test("50 accounts nothing has proved, checked after a start or by the schedule, tell the open page once", async () => {
  let notices = 0;
  const { run, world } = setup(({ functionId }, proceed) => {
    if (functionId !== checksFinished.id) {
      return proceed;
    }
    notices += 1;
    return Effect.succeed({});
  });
  const { identity: _identity, ...unnamed } = service;
  const many = Array.from({ length: 50 }, (_, index): Service => ({
    ...unnamed,
    api: { ...service.api, check: { path: "/api/me" } },
    id: `search-${index}`,
  }));
  const exit = await run(
    Effect.gen(function* started() {
      for (const each of many) {
        yield* services.set(each.id, each);
        yield* linkNewKeyLive.handler({ key, service: each.id });
      }
      const { accounts } = yield* listAccountsLive.handler({});
      for (const { account, service: of } of accounts.filter(
        isServiceAccount
      )) {
        world.changeAccount(
          of,
          account,
          ({ key_worked_at: _worked, proved_at: _proved, ...old }) => old
        );
      }
      const before = provider.apiCalls.length;
      notices = 0;
      const running = yield* Effect.forkChild(retryMissedChecks);
      yield* Effect.promise(async () => {
        await vi.waitFor(() => {
          assert.equal(notices, 1);
        });
      });
      yield* Fiber.interrupt(running);
      assert.equal(provider.apiCalls.length - before, 50);
      const checked = yield* checkAccountsLive.handler({ force: true });
      assert.equal(checked.checked.length, 50);
      assert.equal(notices, 2);
      // A round that found nothing due says so too: the page's other reads live off it.
      const none = yield* checkAccountsLive.handler({});
      assert.deepEqual(none.checked, []);
      assert.equal(notices, 3);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});
