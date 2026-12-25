// A worker that changes how its services sign in registers the new shape over its old one, and
// the old over the new after a rollback: the members of the suite it is stored as owning that sign
// in differently are replaced, and the suite's accounts are marked to sign in again. Every refusal
// is decided before anything is written, registrations run one at a time, and a member another
// worker owns, nobody owns or is only pinned is not touched. Plex's two key services and its four
// sign-in-by-code services are the two shapes.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Fiber, Option, Redacted } from "effect";
import { CallFailed, CurrentInvocation } from "iii-effect";
import { stateSet, stateSwap } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import {
  findAccount,
  needsSignIn,
  saveAccount,
  services,
} from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import type { Service } from "../src/contracts.ts";
import { Credentials } from "../src/credentials.ts";
import { confirmDelivery } from "../src/deliver.ts";
import { say } from "../src/said.ts";
import { PinnedOwners, removeServiceLive } from "../src/service-owners.ts";
import { registerServiceLive } from "../src/services.ts";
import { inScope, makeWorld, open } from "./harness.ts";
import type { Intercept, World, WorldOptions } from "./harness.ts";
import { describePin, startPinStandIn } from "./pin-stand-in.ts";

/** Call as this worker, as the engine names a caller. */
const asWorker =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::services::register",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

/** The old shape: a server at the person's own address, and the account, each by a key. */
const OLD_SERVER: Service = {
  api: { base_url: "https://{site}", withhold: ["authToken"] },
  auth: { in: "header", name: "X-Plex-Token", type: "api_key" },
  id: "plex",
  identity: { id: "id", name: "name", path: "/myplex/account" },
  name: "Plex",
  site: { example: "plex.example.com", kind: "host", name: "Server address" },
};

/** The old server's description, its key sent another way. */
const keySentIn = (where: "header" | "query"): Service => ({
  ...OLD_SERVER,
  auth: { in: where, name: "X-Plex-Token", type: "api_key" },
});

const OLD_ACCOUNT: Service = {
  api: { base_url: "https://discover.example.com" },
  auth: { in: "header", name: "X-Plex-Token", type: "api_key" },
  id: "plex-tv",
  name: "Plex account (watchlist)",
};

/** The new shape: four services of the suite plex, one sign-in by code. */
const byCodeServices = (url: string): readonly Service[] =>
  ["plex-tv", "plex-discover", "plex-metadata", "plex-community"].map((id) => ({
    ...describePin(url, id),
    name: id,
  }));

/** An account of the suite plex, as one signed in the other way would be kept. */
const KEPT: AccountRecord = {
  account: "main",
  connected_at: "2026-12-01T00:00:00.000Z",
  identity: { id: "someone", name: "someone" },
  scopes: [],
  service: "plex",
  status: "connected",
};

const ids = (all: readonly Service[]) => all.map(({ id }) => id).toSorted();

const registerAll = (all: readonly Service[], worker: string) =>
  Effect.all(
    all.map((service) =>
      registerServiceLive.handler(service).pipe(asWorker(worker))
    )
  );

const world = async (options: WorldOptions = {}, intercept?: Intercept) => {
  const stand = await startPinStandIn();
  const made = makeWorld(options, intercept);
  const opened = open(made);
  onTestFinished(async () => {
    await opened.close();
    await stand.close();
  });
  return { ...opened, byCode: byCodeServices(stand.url), made };
};

/** How often a person was told an account must sign in again. */
const marked = (made: World, account: string) =>
  made.events.filter(
    (event) => event.account === account && event.status === "needs_sign_in"
  ).length;

test("the new shape replaces the old one its worker registered, and the account is asked to sign in again", async () => {
  const { run, byCode } = await world();
  const exit = await run(
    Effect.gen(function* upgrade() {
      yield* registerAll([OLD_SERVER, OLD_ACCOUNT], "plex");
      yield* saveAccount(KEPT);
      yield* registerAll(byCode, "plex");
      return {
        account: yield* findAccount("plex", "main"),
        registered: yield* services.list,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(ids(exit.value.registered), [
    "plex-community",
    "plex-discover",
    "plex-metadata",
    "plex-tv",
  ]);
  assert.equal(exit.value.account.status, "needs_sign_in");
  assert.equal(
    exit.value.account.reason?.id,
    "suite-replaced.signs-in-differently"
  );
});

test("after a rollback the old shape replaces the new one, and the account is asked to sign in again", async () => {
  const { run, byCode } = await world();
  const exit = await run(
    Effect.gen(function* rollback() {
      yield* registerAll(byCode, "plex");
      yield* saveAccount(KEPT);
      yield* registerAll([OLD_SERVER, OLD_ACCOUNT], "plex");
      return {
        account: yield* findAccount("plex", "main"),
        registered: yield* services.list,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(ids(exit.value.registered), ["plex", "plex-tv"]);
  assert.equal(exit.value.account.status, "needs_sign_in");
});

test("a member another worker registered is not replaced: the registration is refused as before", async () => {
  const { run, byCode } = await world();
  const [, discover] = byCode;
  assert.ok(discover);
  const exit = await run(
    Effect.gen(function* stranger() {
      yield* registerServiceLive.handler(OLD_SERVER).pipe(asWorker("plex"));
      const refused = yield* Effect.exit(
        registerServiceLive.handler(discover).pipe(asWorker("plex-discover"))
      );
      return { kept: yield* services.get("plex"), refused };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Exit.isFailure(exit.value.refused));
  assert.match(String(exit.value.refused), /signs in differently/u);
  assert.ok(Option.isSome(exit.value.kept));
});

/** The old shape stored by its worker, with an account signed in that way. */
const keyServicesWithAccount = Effect.gen(function* keyServices() {
  yield* registerAll([OLD_SERVER, OLD_ACCOUNT], "plex");
  yield* saveAccount(KEPT);
});

/** What a refused registration must leave: the old server described, the account connected. */
const leftAsItWas = Effect.gen(function* asItWas() {
  return {
    account: yield* findAccount("plex", "main"),
    server: yield* services.get("plex"),
  };
});

test("a registration its claim refuses leaves the old members and the accounts as they were", async () => {
  const { run, byCode } = await world();
  const discover = byCode.find(({ id }) => id === "plex-discover");
  assert.ok(discover);
  const exit = await run(
    Effect.gen(function* claimRefused() {
      yield* keyServicesWithAccount;
      // Described before owners were kept: nobody owns it, and its suite has accounts, so only a
      // worker named exactly like it may take it.
      yield* services.set(discover.id, discover);
      const refused = yield* Effect.exit(
        registerServiceLive.handler(discover).pipe(asWorker("plex"))
      );
      return { refused, ...(yield* leftAsItWas) };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(String(exit.value.refused), /has accounts and no owner yet/u);
  assert.ok(Option.isSome(exit.value.server));
  assert.equal(
    exit.value.account.status,
    "connected",
    JSON.stringify(exit.value.account)
  );
});

test("a registration whose description cannot be written leaves the old members, and its accounts asking for a sign-in", async () => {
  let failing = false;
  const { run, byCode } = await world({}, ({ functionId, payload }, proceed) =>
    failing &&
    functionId === stateSet.id &&
    inScope("connect.services")(payload)
      ? Effect.fail(
          new CallFailed({
            code: "TIMEOUT",
            functionId,
            message: "timed out",
          })
        )
      : proceed
  );
  const [tv] = byCode;
  assert.ok(tv);
  const exit = await run(
    Effect.gen(function* writeFails() {
      yield* keyServicesWithAccount;
      failing = true;
      const refused = yield* Effect.exit(
        registerServiceLive.handler(tv).pipe(asWorker("plex"))
      );
      failing = false;
      return { refused, ...(yield* leftAsItWas) };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Exit.isFailure(exit.value.refused));
  assert.ok(Option.isSome(exit.value.server));
  // Marked before the write, which failed: asked to sign in again, never left connected under a
  // sign-in it was not made with.
  assert.equal(exit.value.account.status, "needs_sign_in");
});

/** A busy engine: every call lets the other registrations run first. */
const busy: Intercept = (_call, proceed) =>
  Effect.yieldNow.pipe(Effect.andThen(proceed));

test("four registrations of the new shape at once end with the four described and each account told once", async () => {
  const { run, byCode, made } = await world({}, busy);
  const exit = await run(
    Effect.gen(function* together() {
      yield* keyServicesWithAccount;
      yield* saveAccount({ ...KEPT, account: "second" });
      const each = yield* Effect.all(
        byCode.map((service) =>
          Effect.exit(
            registerServiceLive.handler(service).pipe(asWorker("plex"))
          )
        ),
        { concurrency: "unbounded" }
      );
      return {
        each,
        main: yield* findAccount("plex", "main"),
        registered: yield* services.list,
        second: yield* findAccount("plex", "second"),
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(exit.value.each.every(Exit.isSuccess), String(exit.value.each));
  assert.deepEqual(ids(exit.value.registered), [
    "plex-community",
    "plex-discover",
    "plex-metadata",
    "plex-tv",
  ]);
  assert.equal(exit.value.main.status, "needs_sign_in");
  assert.equal(exit.value.second.status, "needs_sign_in");
  assert.equal(marked(made, "main"), 1);
  assert.equal(marked(made, "second"), 1);
});

test("a rollback's key service registering while the server replaces the code services waits for it, and is kept", async () => {
  // The old server's registration is held at its description's write, the code services still in
  // hand, while the old account service registers: that one must write nothing until the server's
  // registration is done, and must not be forgotten as one of the code services.
  let armed = false;
  let accountWrites = 0;
  const serverHeld = Effect.runSync(Deferred.make<true>());
  const release = Effect.runSync(Deferred.make<true>());
  const intercept: Intercept = ({ functionId, payload }, proceed) =>
    Effect.gen(function* interleave() {
      const described =
        functionId === stateSet.id && inScope("connect.services")(payload);
      const text = JSON.stringify(payload);
      if (armed && described && text.includes('"key":"plex"')) {
        armed = false;
        yield* Deferred.succeed(serverHeld, true);
        yield* Deferred.await(release);
      }
      if (
        described &&
        text.includes('"type":"api_key"') &&
        text.includes('"key":"plex-tv"')
      ) {
        accountWrites += 1;
      }
      return yield* proceed;
    });
  const { run, byCode } = await world({}, intercept);
  const exit = await run(
    Effect.gen(function* rollback() {
      yield* registerAll(byCode, "plex");
      yield* saveAccount(KEPT);
      armed = true;
      const server = yield* Effect.forkChild(
        Effect.exit(
          registerServiceLive.handler(OLD_SERVER).pipe(asWorker("plex"))
        )
      );
      yield* Deferred.await(serverHeld);
      const account = yield* Effect.forkChild(
        Effect.exit(
          registerServiceLive.handler(OLD_ACCOUNT).pipe(asWorker("plex"))
        )
      );
      // The account's registration runs as far as it can while the server's is held.
      for (let turn = 0; turn < 20; turn += 1) {
        yield* Effect.yieldNow;
      }
      const whileHeld = accountWrites;
      yield* Deferred.succeed(release, true);
      const both = [yield* Fiber.join(server), yield* Fiber.join(account)];
      return { both, tv: yield* services.get("plex-tv"), whileHeld };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(
    exit.value.whileHeld,
    0,
    "it waited for the server's registration"
  );
  assert.ok(exit.value.both.every(Exit.isSuccess), String(exit.value.both));
  assert.ok(
    Option.isSome(exit.value.tv),
    "the old account service is described"
  );
  assert.equal(exit.value.tv.value.auth.type, "api_key");
});

/** Register the code services over an old server nobody is stored as owning, with an account. */
const overUnowned = async (pinned: Readonly<Record<string, string>>) => {
  const { run, byCode } = await world();
  const [tv] = byCode;
  assert.ok(tv);
  const server =
    Object.keys(pinned).length === 0
      ? services.set(OLD_SERVER.id, OLD_SERVER)
      : registerServiceLive.handler(OLD_SERVER).pipe(asWorker("plex"));
  const exit = await run(
    Effect.gen(function* unowned() {
      yield* server;
      yield* saveAccount(KEPT);
      const refused = yield* Effect.exit(
        registerServiceLive.handler(tv).pipe(asWorker("plex"))
      );
      return { refused, ...(yield* leftAsItWas) };
    }).pipe(Effect.provideService(PinnedOwners, pinned))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(String(exit.value.refused), /signs in differently/u);
  assert.ok(Option.isSome(exit.value.server));
  assert.equal(exit.value.account.status, "connected");
};

test("a member nobody owns is never replaced", async () => {
  await overUnowned({});
});

test("a member only pinned to the worker, with no owner stored, is never replaced", async () => {
  await overUnowned({ plex: "plex" });
});

test("an account replaced to sign in again is delivered to nobody until it has", async () => {
  // A key service that hands its key to a stock worker, replaced by a member of its suite that
  // takes the key in the query instead.
  const target = {
    account: "main",
    secret: "CHAT_WATCHER_KEY",
    suite: "chat",
    worker: "watcher",
  };
  const oldChat: Service = {
    api: { base_url: "https://chat.example.com" },
    auth: { in: "header", name: "X-Chat-Key", type: "api_key" },
    id: "chat",
    name: "Chat",
  };
  const feed: Service = {
    api: { base_url: "https://chat.example.com" },
    auth: { in: "query", name: "key", type: "api_key" },
    deliver: { secret: target.secret, worker: target.worker },
    id: "chat-feed",
    name: "Chat feed",
    suite: { id: "chat", name: "Chat" },
  };
  const { run } = await world(
    { deliver_to: { "chat-feed": [target.worker] } },
    ({ functionId }, proceed) =>
      functionId === "configuration::list"
        ? Effect.succeed({ configurations: [] })
        : proceed
  );
  const exit = await run(
    Effect.gen(function* deliver() {
      yield* registerServiceLive.handler(oldChat).pipe(asWorker("chat"));
      yield* saveAccount({ ...KEPT, service: "chat" });
      yield* registerServiceLive.handler(feed).pipe(asWorker("chat"));
      return {
        account: yield* findAccount("chat", "main"),
        refused: yield* confirmDelivery(feed, target, []),
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.account.status, "needs_sign_in");
  assert.deepEqual(exit.value.refused, Option.some("Connect Chat feed first."));
});

test("two registrations into one suite at once, signing in differently, leave it one sign-in", async () => {
  const { run, byCode } = await world({}, busy);
  const discover = byCode.find(({ id }) => id === "plex-discover");
  assert.ok(discover);
  // A member of the old shape the same worker adds while the new shape arrives.
  const extra: Service = {
    ...OLD_SERVER,
    id: "plex-extra",
    suite: { id: "plex", name: "Plex" },
  };
  const exit = await run(
    Effect.gen(function* together() {
      yield* registerServiceLive.handler(OLD_SERVER).pipe(asWorker("plex"));
      yield* Effect.all(
        [discover, extra].map((service) =>
          Effect.exit(
            registerServiceLive.handler(service).pipe(asWorker("plex"))
          )
        ),
        { concurrency: "unbounded" }
      );
      return yield* services.list;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const signIns = new Set(
    exit.value.map((service) => JSON.stringify(service.auth))
  );
  assert.equal(signIns.size, 1, ids(exit.value).join(", "));
});

test("a description is forgotten only while it is the one that was read", async () => {
  const { run } = await world();
  const exit = await run(
    Effect.gen(function* changed() {
      yield* services.set(OLD_ACCOUNT.id, OLD_ACCOUNT);
      const read = OLD_ACCOUNT;
      yield* services.set(OLD_ACCOUNT.id, {
        ...OLD_ACCOUNT,
        name: "Plex, again",
      });
      const taken = yield* services.takeIf(read);
      const kept = yield* services.get(OLD_ACCOUNT.id);
      const again = yield* services.takeIf(Option.getOrThrow(kept));
      return { again, kept, taken, after: yield* services.get(OLD_ACCOUNT.id) };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.taken, false);
  assert.equal(Option.getOrThrow(exit.value.kept).name, "Plex, again");
  assert.equal(exit.value.again, true);
  assert.ok(Option.isNone(exit.value.after));
});

test("a service registered again with another way its key is sent asks its accounts to sign in again, before it is written", async () => {
  const { run } = await world();
  const exit = await run(
    Effect.gen(function* keyMoved() {
      yield* keyServicesWithAccount;
      yield* registerServiceLive
        .handler(keySentIn("query"))
        .pipe(asWorker("plex"));
      return yield* leftAsItWas;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.account.status, "needs_sign_in");
  assert.ok(Option.isSome(exit.value.server));
  assert.ok(
    exit.value.server.value.auth.type === "api_key" &&
      exit.value.server.value.auth.in === "query"
  );
});

test("a service registered again with a change that does not decide its credential leaves its accounts connected", async () => {
  const { run } = await world();
  const exit = await run(
    Effect.gen(function* checkedElsewhere() {
      yield* keyServicesWithAccount;
      yield* registerServiceLive
        .handler({
          ...OLD_SERVER,
          auth: {
            checked_by: "worker",
            in: "header",
            name: "X-Plex-Token",
            type: "api_key",
          },
        })
        .pipe(asWorker("plex"));
      return yield* leftAsItWas;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(
    exit.value.account.status,
    "connected",
    JSON.stringify(exit.value.account)
  );
});

test("a mark that fails part way leaves the service described as it was, and the accounts marked so far asking for a sign-in", async () => {
  let failing = false;
  const { run } = await world({}, ({ functionId, payload }, proceed) =>
    failing &&
    functionId === stateSwap.id &&
    inScope("connect.accounts")(payload) &&
    JSON.stringify(payload).includes('"key":"plex:second"')
      ? Effect.fail(
          new CallFailed({
            code: "TIMEOUT",
            functionId,
            message: "timed out",
          })
        )
      : proceed
  );
  const exit = await run(
    Effect.gen(function* markFails() {
      yield* keyServicesWithAccount;
      yield* saveAccount({ ...KEPT, account: "second" });
      failing = true;
      const refused = yield* Effect.exit(
        registerServiceLive.handler(keySentIn("query")).pipe(asWorker("plex"))
      );
      failing = false;
      return {
        main: yield* findAccount("plex", "main"),
        refused,
        second: yield* findAccount("plex", "second"),
        server: yield* services.get("plex"),
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Exit.isFailure(exit.value.refused));
  assert.equal(exit.value.main.status, "needs_sign_in");
  assert.equal(exit.value.second.status, "connected");
  assert.ok(Option.isSome(exit.value.server));
  assert.ok(
    exit.value.server.value.auth.type === "api_key" &&
      exit.value.server.value.auth.in === "header",
    "the new description was not written"
  );
});

test("a service that moves into another suite asks none of that suite's accounts to sign in again", async () => {
  const { run } = await world();
  const exit = await run(
    Effect.gen(function* movedIn() {
      yield* keyServicesWithAccount;
      // Another worker's service, in a suite of its own and signed in another way.
      const mine: Service = {
        api: { base_url: "https://mine.example.com" },
        auth: { in: "header", name: "X-Mine-Key", type: "api_key" },
        id: "mine",
        name: "Mine",
      };
      yield* registerServiceLive.handler(mine).pipe(asWorker("mine"));
      // Registered again into plex's suite, signing in as plex does.
      yield* registerServiceLive
        .handler({
          ...mine,
          api: { base_url: "https://{site}" },
          auth: OLD_SERVER.auth,
          site: {
            example: "plex.example.com",
            kind: "host",
            name: "Server address",
          },
          suite: { id: "plex", name: "Plex" },
        })
        .pipe(asWorker("mine"));
      return yield* leftAsItWas;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.account.status, "connected");
});

test("a service registered again with only its site's wording changed leaves its accounts connected", async () => {
  const { run } = await world();
  const exit = await run(
    Effect.gen(function* reworded() {
      yield* keyServicesWithAccount;
      yield* registerServiceLive
        .handler({
          ...OLD_SERVER,
          site: {
            example: "my-server.example.com",
            kind: "host",
            name: "Your server's address",
          },
        })
        .pipe(asWorker("plex"));
      return yield* leftAsItWas;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.account.status, "connected");
});

test("a caller holding a key account as it was before it was marked gets no key", async () => {
  const { made, run } = await world();
  made.secrets.set("PLEX_KEY", "the-key");
  const exit = await run(
    Effect.gen(function* staleKey() {
      yield* registerAll([OLD_ACCOUNT], "plex");
      const linked: AccountRecord = {
        account: "main",
        connected_at: "2026-12-01T00:00:00.000Z",
        identity: { id: "someone", name: "someone" },
        on: { "plex-tv": "https://discover.example.com" },
        scopes: [],
        secret: "secret://PLEX_KEY",
        service: "plex-tv",
        status: "connected",
      };
      yield* saveAccount(linked);
      const credentials = yield* Credentials;
      const before = yield* credentials.token(OLD_ACCOUNT, linked);
      // Marked since the caller read it.
      yield* needsSignIn(linked, "Plex", say("sign-in.expired"));
      const after = yield* Effect.flip(credentials.token(OLD_ACCOUNT, linked));
      return { after, before: Redacted.value(before) };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.before, "the-key", "it worked before the mark");
  assert.equal(exit.value.after._tag, "SignInRequired");
});

test("a service moved to another suite and back with another way its key is sent asks its accounts to sign in again", async () => {
  const { run } = await world();
  const exit = await run(
    Effect.gen(function* roundTrip() {
      yield* keyServicesWithAccount;
      yield* registerServiceLive
        .handler({
          ...OLD_SERVER,
          suite: { id: "elsewhere", name: "Elsewhere" },
        })
        .pipe(asWorker("plex"));
      yield* registerServiceLive
        .handler(keySentIn("query"))
        .pipe(asWorker("plex"));
      return yield* leftAsItWas;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.account.status, "needs_sign_in");
});

test("a service removed and registered again with another way its key is sent asks its accounts to sign in again", async () => {
  const { run } = await world();
  const exit = await run(
    Effect.gen(function* removedAndBack() {
      yield* keyServicesWithAccount;
      yield* removeServiceLive
        .handler({ service: "plex" })
        .pipe(asWorker("plex"));
      yield* registerServiceLive
        .handler(keySentIn("query"))
        .pipe(asWorker("plex"));
      return yield* leftAsItWas;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.account.status, "needs_sign_in");
});
