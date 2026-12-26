// Requests as an account: where the token may go, how it renews, and what a dead sign-in does.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Fiber, Option, Predicate } from "effect";
import { test } from "vitest";

import {
  accountsOf,
  deleteAccount,
  findAccount,
  services,
} from "../src/accounts.ts";
import { sendAs, urlOf, withhold } from "../src/api.ts";
import { checkAccount, checkAll, recover } from "../src/check.ts";
import type { OAuthService } from "../src/contracts.ts";
import {
  getAccountLive,
  labelAccountLive,
  renameAccountLive,
  requestLive,
} from "../src/functions.ts";
import { fromSaying } from "../src/said.ts";
import { tokenName } from "../src/token-store.ts";
import { connect, makeWorld, open } from "./harness.ts";
import type { World } from "./harness.ts";
import { startProvider } from "./provider.ts";

// One stand-in service for the file; its server does not keep the process alive.
const provider = await startProvider();

const tag = <A, E>(exit: Exit.Exit<A, E>): string => {
  if (Exit.isSuccess(exit)) {
    return "Success";
  }
  const [reason] = exit.cause.reasons;
  return reason !== undefined &&
    reason._tag === "Fail" &&
    Predicate.hasProperty(reason.error, "_tag")
    ? String(reason.error._tag)
    : "Defect";
};

const refused = (path: string) =>
  tag(Effect.runSyncExit(urlOf(provider.service, { method: "GET", path })));

const get = (path: string) =>
  Effect.gen(function* getAsMain() {
    const record = yield* findAccount("tasks", undefined);
    return yield* sendAs(provider.service, record, { method: "GET", path });
  });

/**
 * Tell connect that a stored sign-in changed, and make `request` once the notice has arrived:
 * a request made after it reads the store again, one made before it does not. The notice is
 * repeated, since it is only heard once connect listens.
 */
const afterNotice = <A, E, R>(
  world: World,
  name: string,
  request: Effect.Effect<A, E, R>
) =>
  Effect.gen(function* untilHeard() {
    const { reads } = world;
    const deadline = Date.now() + 30_000;
    for (;;) {
      world.tell(name);
      const exit = yield* Effect.exit(request);
      if (world.reads > reads) {
        return exit;
      }
      if (Date.now() > deadline) {
        return yield* Effect.die(
          new Error(`connect never heard that ${name} changed`)
        );
      }
      yield* Effect.sleep("5 millis");
    }
  });

test("a request carries the account's token and returns the service's answer", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* plain() {
      yield* connect(provider, "main");
      yield* labelAccountLive.handler({
        account: "main",
        labels: ["work"],
        service: "tasks",
      });
      // What a rule would ask before the call: the default account, with its labels.
      const before = yield* getAccountLive.handler({ service: "tasks" });
      const answer = yield* requestLive.handler({
        body: { title: "x" },
        method: "POST",
        path: "/api/items",
        query: { a: "1" },
        service: "tasks",
      });
      return { answer, before };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.before.account, "main");
  assert.deepEqual(exit.value.before.labels, ["work"]);
  assert.deepEqual(exit.value.answer, {
    account: "main",
    body: {
      body: { title: "x" },
      method: "POST",
      path: "/api/items",
      query: { a: "1" },
    },
    content_type: "application/json",
    headers: {},
    labels: ["work"],
    status: 200,
  });
});

test("the token is sent to the service's own origin only", () => {
  assert.equal(refused("https://evil.example.com/steal"), "RequestRefused");
  assert.equal(refused("//evil.example.com/steal"), "RequestRefused");
  assert.equal(refused("/\\evil.example.com"), "RequestRefused");
  assert.equal(refused("api/me"), "RequestRefused");
  assert.equal(refused("/api/me"), "Success");
});

test("an expired token is renewed once, however many calls wait for it", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  provider.lifetime = 1;
  const exit = await run(
    Effect.gen(function* expired() {
      yield* connect(provider, "main");
      provider.lifetime = 3600;
      const before = provider.refreshes;
      const stored = world.secrets.get(tokenName("tasks", "main"));
      const answers = yield* Effect.forEach(
        Array.from({ length: 8 }),
        () => get("/api/me"),
        { concurrency: "unbounded" }
      );
      return {
        refreshes: provider.refreshes - before,
        rotated: world.secrets.get(tokenName("tasks", "main")) !== stored,
        statuses: answers.map((answer) => answer.status),
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value, {
    refreshes: 1,
    rotated: true,
    statuses: Array.from({ length: 8 }, () => 200),
  });
});

test("a token the service refuses early is renewed and the request sent again", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* refusedEarly() {
      yield* connect(provider, "main");
      const before = provider.refreshes;
      provider.expireAccessToken();
      const answer = yield* get("/api/me");
      return { refreshes: provider.refreshes - before, status: answer.status };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value, { refreshes: 1, status: 200 });
});

test("a revoked sign-in fails clearly, is recorded once, and is not asked for again", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* revoked() {
      yield* connect(provider, "main");
      provider.revoked = true;
      const first = yield* get("/api/me").pipe(Effect.exit);
      const calls = provider.apiCalls.length;
      const second = yield* get("/api/me").pipe(Effect.exit);
      const [record] = yield* accountsOf("tasks");
      return {
        asked: provider.apiCalls.length - calls,
        first,
        record,
        second: tag(second),
      };
    })
  );
  provider.revoked = false;
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { asked, first, record, second } = exit.value;
  assert.equal(tag(first), "SignInRequired");
  assert.equal(second, "SignInRequired");
  assert.equal(asked, 0, "an account waiting for a person is not tried again");
  assert.equal(record?.status, "needs_sign_in");
  // People read the reason; the service's own code is kept beside it for whoever debugs.
  assert.equal(
    fromSaying(record?.reason).text,
    "Tasks no longer accepts the saved sign-in."
  );
  assert.match(fromSaying(record?.last_error).text, /^invalid_grant/u);
  const needs = world.events.filter(
    (event) => event.status === "needs_sign_in"
  );
  assert.equal(needs.length, 1);
  assert.match(
    needs[0]?.message ?? "",
    /Tasks \(main\) needs you to sign in again/u
  );
  assert.match(
    needs[0]?.sign_in_url ?? "",
    // A renewal of what it has on, which asks for nothing more.
    /\/connect\/start\?service=tasks&account=main&again=1$/u
  );
  // Signing in again clears it.
  const again = open(world);
  const fixed = await again.run(
    Effect.gen(function* reconnect() {
      yield* connect(provider, "main");
      return (yield* get("/api/me")).status;
    })
  );
  await again.close();
  assert.ok(Exit.isSuccess(fixed));
  assert.equal(fixed.value, 200);
});

test("an outage during renewal keeps the sign-in and says the service is unavailable", async () => {
  const world = makeWorld({ renew_again_seconds: 0.001 });
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* outage() {
      yield* connect(provider, "main");
      const stored = world.secrets.get(tokenName("tasks", "main"));
      provider.expireAccessToken();
      provider.down = true;
      const during = yield* get("/api/me").pipe(Effect.exit);
      const [record] = yield* accountsOf("tasks");
      provider.down = false;
      // Longer than the wait before the service is asked again, set to 1 ms above.
      yield* Effect.sleep("50 millis");
      const afterwards = yield* get("/api/me");
      return {
        afterwards: afterwards.status,
        during: tag(during),
        kept: world.secrets.get(tokenName("tasks", "main")) === stored,
        record,
      };
    })
  );
  provider.down = false;
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.during, "ServiceUnavailable");
  assert.equal(exit.value.record?.status, "connected");
  assert.ok(exit.value.record?.last_error !== undefined);
  assert.equal(exit.value.afterwards, 200);
  assert.equal(
    world.events.filter((event) => event.status === "needs_sign_in").length,
    0
  );
});

test("a store that refuses a renewed sign-in does not lose it", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* storeOutage() {
      yield* connect(provider, "main");
      const name = tokenName("tasks", "main");
      const stored = world.secrets.get(name);
      const before = provider.refreshes;
      provider.expireAccessToken();
      world.storeDown = true;
      // The service has already replaced the refresh token; the store cannot take the new one.
      const during = (yield* get("/api/me")).status;
      const heldBack = world.secrets.get(name) === stored;
      world.storeDown = false;
      const afterwards = (yield* get("/api/me")).status;
      return {
        afterwards,
        during,
        heldBack,
        refreshes: provider.refreshes - before,
        savedLater: world.secrets.get(name) !== stored,
      };
    })
  );
  world.storeDown = false;
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value, {
    afterwards: 200,
    during: 200,
    heldBack: true,
    refreshes: 1,
    savedLater: true,
  });
});

test("a renewal lands while the store cannot be read, written against the value last seen there", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* readsAway() {
      yield* connect(provider, "main");
      const name = tokenName("tasks", "main");
      const stored = world.secrets.get(name);
      provider.expireAccessToken();
      // The store's backend is away for reads; the service replaces the refresh token.
      world.readsDown = true;
      const { status } = yield* get("/api/me");
      world.readsDown = false;
      return { saved: world.secrets.get(name) !== stored, status };
    })
  );
  world.readsDown = false;
  await close();
  assert.deepEqual(exit, Exit.succeed({ saved: true, status: 200 }));
});

test("a sign-in changed in the store is picked up once connect is told", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* edited() {
      yield* connect(provider, "main");
      yield* get("/api/me");
      const name = tokenName("tasks", "main");
      world.secrets.set(
        name,
        JSON.stringify({ access_token: "from-elsewhere" })
      );
      const stale = (yield* get("/api/me")).status;
      const fresh = yield* afterNotice(world, name, get("/api/me"));
      return { fresh: tag(fresh), stale };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  // Before the notice the remembered token is used; after it the stored one is, which this
  // service refuses and which cannot be renewed.
  assert.deepEqual(exit.value, { fresh: "SignInRequired", stale: 200 });
});

test("a newer sign-in in the store wins, even when nobody said it changed", async () => {
  const world = makeWorld();
  const first = open(world);
  const name = tokenName("tasks", "main");
  const signedIn = await first.run(
    Effect.gen(function* early() {
      yield* connect(provider, "main");
      return (yield* get("/api/me")).status;
    })
  );
  const old = /"access_token":"(?<token>[^"]+)"/u.exec(
    world.secrets.get(name) ?? ""
  )?.groups?.token;
  // Another writer signs the account in again; this process hears nothing of it.
  const other = open(world);
  await other.run(connect(provider, "main"));
  await other.close();
  provider.expire(old ?? "");
  const asked = provider.refreshRequests;
  const exit = await first.run(get("/api/me"));
  await first.close();
  assert.deepEqual(signedIn, Exit.succeed(200));
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.status, 200);
  assert.equal(
    provider.refreshRequests - asked,
    0,
    "the old refresh token was not sent: the stored sign-in was used"
  );
});

test("many calls on a revoked sign-in ask the service once and tell a person once", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* stampede() {
      yield* connect(provider, "main");
      provider.revoked = true;
      const asked = provider.refreshRequests;
      const answers = yield* Effect.forEach(
        Array.from({ length: 6 }),
        () => get("/api/me").pipe(Effect.exit),
        { concurrency: "unbounded" }
      );
      return {
        asked: provider.refreshRequests - asked,
        outcomes: [...new Set(answers.map(tag))],
      };
    })
  );
  provider.revoked = false;
  await close();
  assert.deepEqual(
    exit,
    Exit.succeed({ asked: 1, outcomes: ["SignInRequired"] })
  );
  assert.equal(
    world.events.filter((event) => event.status === "needs_sign_in").length,
    1
  );
});

test("a renewal whose answer is lost never replays the spent refresh token", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const { replays } = provider;
  const exit = await run(
    Effect.gen(function* lostAnswer() {
      yield* connect(provider, "main");
      provider.expireAccessToken();
      // The service replaces the refresh token, then the connection drops before the answer.
      provider.loseNextAnswer = true;
      const during = (yield* get("/api/me")).status;
      const kept = world.secrets.get(tokenName("tasks", "main")) ?? "";
      // The new refresh token is gone for good, so the sign-in lasts until its token runs out.
      provider.expireAccessToken();
      const later = yield* get("/api/me").pipe(Effect.exit);
      return {
        during,
        later: tag(later),
        spentKept: kept.includes("refresh_token"),
      };
    })
  );
  await close();
  assert.deepEqual(
    exit,
    Exit.succeed({ during: 200, later: "SignInRequired", spentKept: false })
  );
  assert.equal(provider.replays - replays, 0, "the service saw no replay");
  assert.equal(provider.revoked, false);
});

test("a service that keeps its refresh token costs the store nothing after sign-in", async () => {
  const world = makeWorld();
  provider.rotates = false;
  const steady = {
    ...provider.service,
    auth: { ...provider.service.auth, rotating_refresh_tokens: false },
  };
  const renewThrice = Effect.gen(function* steadyToken() {
    const record = yield* findAccount("tasks", undefined);
    const statuses: number[] = [];
    for (const _round of [1, 2, 3]) {
      provider.expireAccessToken();
      const answer = yield* sendAs(steady, record, {
        method: "GET",
        path: "/api/me",
      });
      statuses.push(answer.status);
    }
    return statuses;
  });
  const first = open(world);
  const signedIn = await first.run(connect(provider, "main", steady));
  const written = world.writes;
  const before = await first.run(renewThrice);
  await first.close();
  // A restart: nothing is remembered, and the stored refresh token still renews.
  const second = open(world);
  const after = await second.run(renewThrice);
  await second.close();
  provider.rotates = true;
  assert.ok(Exit.isSuccess(signedIn));
  assert.deepEqual(before, Exit.succeed([200, 200, 200]));
  assert.deepEqual(after, Exit.succeed([200, 200, 200]));
  assert.equal(
    world.writes - written,
    0,
    "six renewals, no write to the store"
  );
});

test("a service that replaces its refresh token is saved at every renewal", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* rotating() {
      yield* connect(provider, "main");
      const written = world.writes;
      provider.expireAccessToken();
      yield* get("/api/me");
      provider.expireAccessToken();
      yield* get("/api/me");
      return world.writes - written;
    })
  );
  await close();
  assert.deepEqual(exit, Exit.succeed(2));
});

test("renaming an account changes only its title: its name, its sign-in and its place as the default stay, and nothing is announced", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* rename() {
      yield* connect(provider, "main");
      yield* services.set("tasks", provider.service);
      const renamed = yield* renameAccountLive.handler({
        account: "main",
        service: "tasks",
        to: "personal",
      });
      const asDefault = yield* requestLive.handler({
        method: "GET",
        path: "/api/me",
        service: "tasks",
      });
      const again = yield* renameAccountLive
        .handler({ account: "main", service: "tasks", to: "personal" })
        .pipe(Effect.exit);
      return {
        accounts: (yield* accountsOf("tasks")).map((record) => [
          record.account,
          record.title,
        ]),
        again: tag(again),
        asDefault,
        renamed,
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value.accounts, [["main", "personal"]]);
  assert.deepEqual(exit.value.renamed, {
    account: "main",
    service: "tasks",
  });
  assert.equal(exit.value.again, "Success");
  assert.ok(world.secrets.has(tokenName("tasks", "main")));
  assert.equal(world.secrets.has(tokenName("tasks", "personal")), false);
  assert.deepEqual(
    world.events.map((event) => [event.account, event.status]),
    [["main", "connected"]]
  );
});

test("an account cannot take a name another one has", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* taken() {
      yield* connect(provider, "main");
      provider.person = { email: "work@example.com", id: "u-3" };
      yield* connect(provider, "work");
      return yield* renameAccountLive
        .handler({ account: "work", service: "tasks", to: "main" })
        .pipe(Effect.exit);
    })
  );
  provider.person = { email: "ada@example.com", id: "u-1" };
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(tag(exit.value), "NameTaken");
});

test("a service re-registered at another address does not get the account's token", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const other = await startProvider();
  const exit = await run(
    Effect.gen(function* moved() {
      yield* connect(provider, "main");
      yield* services.set("tasks", {
        ...provider.service,
        api: { base_url: other.service.api.base_url },
      });
      const answer = yield* requestLive
        .handler({ method: "GET", path: "/api/me", service: "tasks" })
        .pipe(Effect.exit);
      const [record] = yield* accountsOf("tasks");
      return { answer: tag(answer), status: record?.status };
    })
  );
  await close();
  assert.deepEqual(
    exit,
    Exit.succeed({ answer: "SignInRequired", status: "needs_sign_in" })
  );
  assert.deepEqual(other.apiCalls, [], "nothing was sent to the new address");
});

test("fields a service marks are withheld from every answer, at any depth", () => {
  assert.deepEqual(
    withhold({ id: 1, nested: [{ name: "x", token: "t-2" }], token: "t-1" }, [
      "token",
    ]),
    { id: 1, nested: [{ name: "x", token: "[withheld]" }], token: "[withheld]" }
  );
  assert.equal(withhold("text", ["token"]), "text");
});

test("an account waiting for a person recovers when a working sign-in is put back in the store", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const name = tokenName("tasks", "main");
  const exit = await run(
    Effect.gen(function* restored() {
      yield* connect(provider, "main");
      const good = world.secrets.get(name) ?? "";
      // The stored sign-in is lost; the next call finds nothing and asks for a person.
      world.secrets.delete(name);
      const lost = yield* afterNotice(world, name, get("/api/me"));
      // A copy of it is put back, as a restore from another store would.
      world.secrets.set(name, good);
      yield* recover(name, Effect.void);
      const [record] = yield* accountsOf("tasks");
      return {
        after: (yield* get("/api/me")).status,
        lost: tag(lost),
        status: record?.status,
      };
    })
  );
  await close();
  assert.deepEqual(
    exit,
    Exit.succeed({ after: 200, lost: "SignInRequired", status: "connected" })
  );
  assert.deepEqual(
    world.events.map((event) => event.status),
    ["connected", "needs_sign_in", "connected"]
  );
});

test("an account made again from the store turns on what its grant shows, not one of several that ask for the same", async () => {
  const asks = (
    id: string,
    more: Partial<OAuthService> = {}
  ): OAuthService => ({
    ...provider.service,
    id,
    name: id,
    suite: { id: "tasks", name: "Tasks" },
    ...more,
  });
  const world = makeWorld();
  const first = open(world);
  await first.run(connect(provider, "main"));
  await first.close();
  world.lose("connect.accounts", "connect.defaults", "connect.clients");
  const second = open(world);
  const exit = await second.run(
    Effect.gen(function* rebuilt() {
      for (const service of [
        asks("tasks"),
        asks("tasks-create", { opt_in: true }),
        asks("tasks-delete", { opt_in: true }),
      ]) {
        yield* services.set(service.id, service);
      }
      yield* recover(tokenName("tasks", "main"), Effect.void);
      const [record] = yield* accountsOf("tasks");
      return Object.keys(record?.on ?? {});
    })
  );
  await second.close();
  assert.deepEqual(exit, Exit.succeed(["tasks"]));
});

test("a sign-in in the store with no account behind it becomes an account again", async () => {
  const world = makeWorld();
  const first = open(world);
  await first.run(connect(provider, "main"));
  await first.close();
  // The engine's records are lost; the token store still holds the sign-in.
  world.lose("connect.accounts", "connect.defaults", "connect.clients");
  const second = open(world);
  const exit = await second.run(
    Effect.gen(function* rebuilt() {
      yield* recover(tokenName("tasks", "main"), Effect.void);
      const [record] = yield* accountsOf("tasks");
      return {
        answer: (yield* get("/api/me")).status,
        identity: record?.identity,
        status: record?.status,
      };
    })
  );
  await second.close();
  assert.deepEqual(
    exit,
    Exit.succeed({
      answer: 200,
      identity: { id: "u-1", name: "ada@example.com" },
      status: "connected",
    })
  );
});

test("a sign-in put in the store for someone else does not take over an account", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* swapped() {
      yield* connect(provider, "main");
      provider.person = { email: "eve@example.com", id: "u-2" };
      yield* connect(provider, "other");
      provider.person = { email: "ada@example.com", id: "u-1" };
      const main = tokenName("tasks", "main");
      // The account waits for a person, and its stored sign-in is replaced by someone else's.
      provider.revoked = true;
      yield* get("/api/me").pipe(Effect.exit);
      provider.revoked = false;
      world.secrets.set(
        main,
        world.secrets.get(tokenName("tasks", "other")) ?? ""
      );
      yield* recover(main, Effect.void);
      const records = yield* accountsOf("tasks");
      return records.find((record) => record.account === "main")?.status;
    })
  );
  provider.person = { email: "ada@example.com", id: "u-1" };
  await close();
  assert.deepEqual(exit, Exit.succeed("needs_sign_in"));
});

test("a trial that is cut short, or overtaken, leaves the account as it found it", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const name = tokenName("tasks", "main");
  const exit = await run(
    Effect.gen(function* interrupted() {
      const { record } = yield* connect(provider, "main");
      // Records lost, sign-in still stored: a trial starts, and is stopped while it waits.
      yield* deleteAccount(record);
      const cut = yield* recover(name, Effect.never).pipe(
        Effect.timeoutOption("30 millis")
      );
      const afterCut = (yield* accountsOf("tasks")).length;
      // A trial starts again, and the account is removed for good before it decides.
      world.secrets.delete(name);
      yield* recover(name, Effect.void);
      const afterRemoval = (yield* accountsOf("tasks")).length;
      // A third one is overtaken by a person who signs in while it waits.
      const signedIn = yield* Deferred.make<true>();
      const fiber = yield* recover(
        name,
        Effect.asVoid(Deferred.await(signedIn))
      ).pipe(Effect.forkChild);
      yield* connect(provider, "main");
      yield* Deferred.succeed(signedIn, true);
      yield* Fiber.join(fiber);
      const [account] = yield* accountsOf("tasks");
      return {
        afterCut,
        afterRemoval,
        cut: Option.isNone(cut),
        identity: account?.identity.name,
        status: account?.status,
      };
    })
  );
  await close();
  assert.deepEqual(
    exit,
    Exit.succeed({
      afterCut: 0,
      afterRemoval: 0,
      cut: true,
      identity: "ada@example.com",
      status: "connected",
    })
  );
  // The one "connected" a person caused, and no second one from the trial.
  assert.deepEqual(
    world.events.map((event) => event.status),
    ["connected", "connected"]
  );
});

test("signing in again ends the wait after a service could not be reached", async () => {
  const world = makeWorld({ renew_again_seconds: 3600 });
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* signInDuringWait() {
      yield* connect(provider, "main");
      provider.expireAccessToken();
      provider.down = true;
      const during = yield* get("/api/me").pipe(Effect.exit);
      provider.down = false;
      yield* connect(provider, "main");
      // The notice of that sign-in makes connect read the store again: it must not still be
      // holding calls back.
      const after = yield* afterNotice(
        world,
        tokenName("tasks", "main"),
        get("/api/me")
      );
      return { after: tag(after), during: tag(during) };
    })
  );
  provider.down = false;
  await close();
  assert.deepEqual(
    exit,
    Exit.succeed({ after: "Success", during: "ServiceUnavailable" })
  );
});

test("a sign-in that cannot be saved does not throw away a renewal that is waiting to be", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const name = tokenName("tasks", "main");
  const exit = await run(
    Effect.gen(function* waiting() {
      yield* connect(provider, "main");
      provider.expireAccessToken();
      world.storeDown = true;
      // Renewed, and held in memory because the store refuses it.
      yield* get("/api/me");
      // Signing in again fails for the same reason.
      const again = yield* connect(provider, "main").pipe(Effect.exit);
      world.storeDown = false;
      const before = world.secrets.get(name);
      const { status } = yield* get("/api/me");
      return {
        again: Exit.isFailure(again),
        savedAfterwards: world.secrets.get(name) !== before,
        status,
      };
    })
  );
  world.storeDown = false;
  await close();
  assert.deepEqual(
    exit,
    Exit.succeed({ again: true, savedAfterwards: true, status: 200 })
  );
});

test("a service that does not answer is not asked again by every call behind it", async () => {
  const { close, run } = open(makeWorld({ renew_again_seconds: 3600 }));
  const exit = await run(
    Effect.gen(function* outage() {
      yield* connect(provider, "main");
      provider.expireAccessToken();
      provider.down = true;
      const asked = provider.tokenRequests;
      const answers = yield* Effect.forEach(
        Array.from({ length: 5 }),
        () => get("/api/me").pipe(Effect.exit),
        { concurrency: "unbounded" }
      );
      return {
        asked: provider.tokenRequests - asked,
        outcomes: [...new Set(answers.map(tag))],
      };
    })
  );
  provider.down = false;
  await close();
  // One try and its immediate second try, for five calls.
  assert.deepEqual(
    exit,
    Exit.succeed({ asked: 2, outcomes: ["ServiceUnavailable"] })
  );
});

test("the scheduled check finds a revoked sign-in before anything needs it", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* sweep() {
      yield* connect(provider, "main");
      const notDue = yield* checkAll(false);
      provider.revoked = true;
      const forced = yield* checkAll(true);
      return { forced, notDue };
    })
  );
  provider.revoked = false;
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value.notDue, {
    checked: [],
    needs_sign_in: [],
    unreachable: [],
  });
  assert.deepEqual(exit.value.forced.needs_sign_in, ["tasks:main"]);
  assert.equal(world.events.at(-1)?.status, "needs_sign_in");
});

/** The stand-in service, saying in a 403's body that a token is no token, as Cloudflare does. */
const refusingInBody = {
  ...provider.service,
  api: {
    ...provider.service.api,
    token_refused: {
      field: "errors.0.message",
      values: ["Invalid access token"],
    },
  },
};

test("the scheduled check renews a sign-in once when the service's 4xx body says its token is refused; a request's same 4xx renews nothing", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* refusedInBody() {
      yield* connect(provider, "main", refusingInBody);
      provider.expireAccessToken();
      provider.refusesInBody = true;
      const asked = provider.refreshes;
      const [before] = yield* accountsOf("tasks");
      assert.ok(before);
      const request = yield* sendAs(refusingInBody, before, {
        method: "GET",
        path: "/api/me",
      });
      const afterRequest = provider.refreshes - asked;
      const [record] = yield* accountsOf("tasks");
      assert.ok(record);
      const checked = yield* checkAccount(refusingInBody, record);
      return {
        afterRequest,
        checked,
        renewed: provider.refreshes - asked,
        request: request.status,
      };
    })
  );
  provider.refusesInBody = false;
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    afterRequest: 0,
    checked: "connected",
    renewed: 1,
    request: 403,
  });
});

test("the renewed identity check still reads a 403 body as a refused token", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* refusedAgain() {
      const { record } = yield* connect(provider, "main", refusingInBody);
      const { refreshes } = provider;
      const result = yield* sendAs(
        refusingInBody,
        record,
        { method: "GET", path: "/api/says-no-token" },
        undefined,
        [],
        undefined,
        "identity-check"
      ).pipe(Effect.exit);
      return { outcome: tag(result), renewed: provider.refreshes - refreshes };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, { outcome: "SignInRequired", renewed: 1 });
});
