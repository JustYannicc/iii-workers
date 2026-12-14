// A key only its service's own worker can use (a 1Password service account's): plain fields asked
// beside it and kept on the account, read through auth::get_token by that worker alone and only
// for a service whoever runs the engine listed, and checked by that worker, whose report is the
// account's state.
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { storedAccount } from "../src/accounts.ts";
import { authGetTokenLive } from "../src/auth-token.ts";
import type { Service } from "../src/contracts.ts";
import { link } from "../src/keys.ts";
import { reportAccountLive } from "../src/report.ts";
import { registerServiceLive } from "../src/services.ts";
import { makeWorld, open } from "./harness.ts";

const KEY = "ops_the-service-account-token-0123456789";

/** A key service whose key only its own worker can use, asking for a vault beside it. */
const vault: Service = {
  api: { base_url: "https://vault.example.com" },
  auth: {
    checked_by: "worker",
    fields: [{ default: "iii secrets", label: "Vault", name: "vault" }],
    in: "header",
    name: "authorization",
    read_by: "owner",
    type: "api_key",
  },
  id: "vaultkeeper",
  name: "Vault keeper",
};

/** Runs `effect` as if `worker` called it. */
const as =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "test",
      invocationId: "test",
      within: undefined,
    });

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

/** A world that lists `owners` in CONNECT_OWNER_READS, with the key given to connect alone. */
const world = (owners: readonly string[]) => {
  const made = makeWorld({ owner_reads: owners });
  made.secrets.set("VAULTKEEPER_MAIN_KEY", KEY);
  const opened = open(made);
  onTestFinished(opened.close);
  return { made, run: opened.run };
};

test("a service may ask that its own worker read its key only when whoever runs the engine listed it", async () => {
  const { run } = world([]);
  const exit = await run(
    registerServiceLive.handler(vault).pipe(as("vaultkeeper"), Effect.exit)
  );
  assert.ok(Exit.isSuccess(exit));
  const refusal = failure(exit.value);
  assert.equal(refusal._tag, "ServiceRejected");
  assert.match(refusal.message, /CONNECT_OWNER_READS/u);
});

test("the fields beside a key take their default, refuse a name not asked for, and stay on the account", async () => {
  const { run } = world(["vaultkeeper"]);
  const exit = await run(
    Effect.gen(function* fields() {
      yield* registerServiceLive.handler(vault).pipe(as("vaultkeeper"));
      const unknown = yield* link({
        fields: { colour: "blue" },
        secret: "secret://VAULTKEEPER_MAIN_KEY",
        service: "vaultkeeper",
      }).pipe(Effect.exit);
      const linked = yield* link({
        secret: "secret://VAULTKEEPER_MAIN_KEY",
        service: "vaultkeeper",
      });
      return { linked, unknown };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(failure(exit.value.unknown).message, /no field colour/u);
  assert.deepEqual(exit.value.linked.fields, { vault: "iii secrets" });
  assert.equal(exit.value.linked.account, "main");
});

test("auth::get_token hands the key and its fields to the service's own worker, and to no other", async () => {
  const { run } = world(["vaultkeeper"]);
  const exit = await run(
    Effect.gen(function* read() {
      yield* registerServiceLive.handler(vault).pipe(as("vaultkeeper"));
      yield* link({
        fields: { vault: "work secrets" },
        secret: "secret://VAULTKEEPER_MAIN_KEY",
        service: "vaultkeeper",
      });
      const own = yield* authGetTokenLive
        .handler({ provider: "vaultkeeper" })
        .pipe(as("vaultkeeper"));
      const named = yield* authGetTokenLive
        .handler({ provider: "vaultkeeper::main" })
        .pipe(as("vaultkeeper"));
      const other = yield* authGetTokenLive
        .handler({ provider: "vaultkeeper" })
        .pipe(as("gateway"));
      return { named, other, own };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.own, {
    api_key: KEY,
    fields: { vault: "work secrets" },
    origin: "https://vault.example.com",
    password: KEY,
    type: "api_key",
    username: "main",
  });
  assert.deepEqual(exit.value.named, exit.value.own);
  assert.equal(exit.value.other, null);
});

test("the worker's report is the account's state, it still reads the key after a refusal, and nobody else may report", async () => {
  const { run } = world(["vaultkeeper"]);
  const exit = await run(
    Effect.gen(function* report() {
      yield* registerServiceLive.handler(vault).pipe(as("vaultkeeper"));
      yield* link({
        secret: "secret://VAULTKEEPER_MAIN_KEY",
        service: "vaultkeeper",
      });
      const stranger = yield* reportAccountLive
        .handler({ account: "main", ok: false, service: "vaultkeeper" })
        .pipe(as("gateway"), Effect.exit);
      const refused = yield* reportAccountLive
        .handler({
          account: "main",
          ok: false,
          reason: "The vault iii secrets was not found.",
          service: "vaultkeeper",
        })
        .pipe(as("vaultkeeper"));
      const stillRead = yield* authGetTokenLive
        .handler({ provider: "vaultkeeper" })
        .pipe(as("vaultkeeper"));
      const working = yield* reportAccountLive
        .handler({ account: "main", ok: true, service: "vaultkeeper" })
        .pipe(as("vaultkeeper"));
      const stored = yield* storedAccount({
        account: "main",
        service: "vaultkeeper",
      });
      return { refused, stillRead, stored, stranger, working };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(failure(exit.value.stranger)._tag, "NotOwner");
  assert.equal(exit.value.refused.status, "needs_sign_in");
  assert.equal(
    exit.value.refused.reason,
    "The vault iii secrets was not found."
  );
  assert.equal(exit.value.stillRead?.api_key, KEY);
  assert.equal(exit.value.working.status, "connected");
  assert.equal(exit.value.working.reason, undefined);
  assert.ok(Option.isSome(exit.value.stored));
  assert.equal(exit.value.stored.value.status, "connected");
});
