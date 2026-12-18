// A worker that changes how its services sign in registers the new shape over its old one, and
// the old over the new after a rollback: the members of the suite it owns that sign in
// differently are forgotten, and the suite's accounts are marked to sign in again. A member
// another worker owns is not touched. Plex's two key services and its four sign-in-by-code
// services are the two shapes.
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { findAccount, saveAccount, services } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import type { Service } from "../src/contracts.ts";
import { registerServiceLive } from "../src/services.ts";
import { makeWorld, open } from "./harness.ts";
import { describePin, startPinStandIn } from "./pin-stand-in.ts";

/** Call as this worker, as the engine names a caller. */
const asWorker =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::services::register",
      invocationId: "test",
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

const world = async () => {
  const stand = await startPinStandIn();
  const opened = open(makeWorld());
  onTestFinished(async () => {
    await opened.close();
    await stand.close();
  });
  return { ...opened, byCode: byCodeServices(stand.url) };
};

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
