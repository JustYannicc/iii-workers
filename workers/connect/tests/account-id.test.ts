// An account's own id (`account_id`): made when its record is first written, given to a record from
// before ids the first time it is read and written back, kept through a rename and a sign-in again,
// answered by connect::accounts::get and the kit's find, and on no listing or page.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Fiber, Option, Schema, Struct } from "effect";
import { call, serve } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { test } from "vitest";

import {
  AccountRecord,
  saveAccount,
  services,
  storedAccount,
} from "../src/accounts.ts";
import {
  getAccountLive,
  listAccountsLive,
  renameAccountLive,
  requestLive,
} from "../src/functions.ts";
import { decodeGrant, encodeGrant } from "../src/grant.ts";
import { defineService } from "../src/kit.ts";
import { withConnect } from "../src/testing.ts";
import { tokenName } from "../src/token-store.ts";
import { connect, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const SERVICE = provider.service.id;
const UUID =
  /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u;

const stored = (account: string) =>
  storedAccount({ account, service: SERVICE }).pipe(
    Effect.map((found) => Option.getOrUndefined(found)?.account_id)
  );

/** Writes the account as a connect from before ids kept it, and answers that record. */
const withoutId = (account: string) =>
  Effect.gen(function* writtenWithoutId() {
    const kept = yield* storedAccount({ account, service: SERVICE });
    assert.ok(Option.isSome(kept));
    const { account_id: _id, ...older } = kept.value;
    yield* call(stateSet, {
      key: `${SERVICE}:${account}`,
      scope: "connect.accounts",
      value: Schema.encodeSync(AccountRecord)(older),
    });
    return older;
  });

test("an account gets its id when it is first kept, and keeps it through a sign-in again and a rename", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* lifetime() {
      yield* connect(provider, "main");
      const created = yield* stored("main");
      // The same person signs in again under the same name: the record is rebuilt, its id kept.
      yield* connect(provider, "main");
      const signedInAgain = yield* stored("main");
      yield* services.set(SERVICE, provider.service);
      yield* renameAccountLive.handler({
        account: "main",
        service: SERVICE,
        to: "personal",
      });
      const renamed = yield* stored("main");
      const got = yield* getAccountLive.handler({
        account: "personal",
        service: SERVICE,
      });
      const kit = yield* defineService(provider.service)
        .find("personal")
        .pipe(Effect.provide(serve(getAccountLive)));
      const listed = yield* listAccountsLive.handler({});
      return { created, got, kit, listed, renamed, signedInAgain };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { created, got, kit, listed, renamed, signedInAgain } = exit.value;
  assert.match(created ?? "", UUID);
  assert.equal(signedInAgain, created);
  assert.equal(renamed, created);
  assert.equal(got.account_id, created);
  assert.equal(kit.account_id, created);
  // No listing carries it.
  const shown = JSON.stringify(listed);
  assert.ok(!shown.includes(created ?? "?"), "a listing carries the id");
  assert.ok(listed.accounts.every((account) => !("account_id" in account)));
});

test("a record from before ids gets one the first time it is read, written back and kept", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* backfill() {
      yield* connect(provider, "main");
      yield* withoutId("main");
      const old = yield* stored("main");
      const first = yield* getAccountLive.handler({ service: SERVICE });
      const written = yield* stored("main");
      const second = yield* getAccountLive.handler({ service: SERVICE });
      return { first, old, second, written };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { first, old, second, written } = exit.value;
  assert.equal(old, undefined);
  assert.match(first.account_id ?? "", UUID);
  assert.equal(written, first.account_id);
  assert.equal(second.account_id, first.account_id);
});

test("a request gives a record from before ids its id too", async () => {
  const world = makeWorld();
  const signedIn = open(world);
  const planted = await signedIn.run(
    Effect.gen(function* older() {
      yield* connect(provider, "main");
      return yield* withoutId("main");
    })
  );
  await signedIn.close();
  assert.ok(Exit.isSuccess(planted), String(planted));
  assert.equal("account_id" in planted.value, false);
  // Its sign-in in the token store is from before ids as well.
  const name = tokenName(SERVICE, "main");
  const grant = decodeGrant(world.secrets.get(name) ?? "");
  assert.ok(Option.isSome(grant));
  world.secrets.set(
    name,
    encodeGrant(Struct.omit(grant.value, ["account_id"]))
  );
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* requested() {
      yield* requestLive.handler({
        account: "main",
        method: "GET",
        path: "/api/me",
        service: SERVICE,
      });
      return yield* stored("main");
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(exit.value ?? "", UUID);
});

test("an id a first read gives while a save is under way is the one kept", async () => {
  // The save's first read of the record is held until a get has given the record its id.
  let armed = false;
  const saveRead = Deferred.makeUnsafe<true>();
  const gotIt = Deferred.makeUnsafe<true>();
  const world = makeWorld({}, (asked, proceed) => {
    if (!armed || asked.functionId !== stateGet.id) {
      return proceed;
    }
    armed = false;
    return proceed.pipe(
      Effect.tap(() => Deferred.succeed(saveRead, true)),
      Effect.tap(() => Deferred.await(gotIt))
    );
  });
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* race() {
      yield* connect(provider, "main");
      const older = yield* withoutId("main");
      const reader = yield* Effect.forkChild(
        Deferred.await(saveRead).pipe(
          Effect.andThen(getAccountLive.handler({ service: SERVICE })),
          Effect.tap(() => Deferred.succeed(gotIt, true))
        )
      );
      armed = true;
      // A renewal rebuilding the record from the copy it read before the id was given.
      yield* saveAccount({ ...older, checked_at: "2026-12-18T12:00:00.000Z" });
      const during = yield* Fiber.join(reader);
      const after = yield* getAccountLive.handler({ service: SERVICE });
      const kept = yield* storedAccount({ account: "main", service: SERVICE });
      return { after, during, kept };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, during, kept } = exit.value;
  assert.match(during.account_id ?? "", UUID);
  assert.equal(after.account_id, during.account_id);
  // The save itself landed, on top of the id.
  assert.ok(Option.isSome(kept));
  assert.equal(kept.value.checked_at, "2026-12-18T12:00:00.000Z");
  assert.equal(kept.value.account_id, during.account_id);
});

test("connect/testing's accounts::get answers an id per account name, or the one a test gives", async () => {
  const kit = defineService(provider.service);
  const { run } = withConnect(serve(), { body: {}, status: 200 });
  const work = await run(kit.find());
  const home = await run(kit.find("home"));
  assert.ok(work._tag === "Success" && home._tag === "Success");
  assert.match(work.success.account_id ?? "", UUID);
  assert.notEqual(work.success.account_id, home.success.account_id);
  const given = withConnect(
    serve(),
    { body: {}, status: 200 },
    {
      account: { account_id: "given-id" },
    }
  );
  const named = await given.run(kit.find());
  assert.ok(named._tag === "Success");
  assert.equal(named.success.account_id, "given-id");
});
