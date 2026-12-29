// An account is called by the person's email, wherever connect learned it, until somebody gives it a
// name; then an answer holds both, and leaving the name out of Rename goes back to the email.
import assert from "node:assert/strict";

import { Effect, Exit, Struct } from "effect";
import { onTestFinished, test } from "vitest";

import {
  accountAt,
  publicAccount,
  services,
  updateAccount,
} from "../src/accounts.ts";
import { checkAccount } from "../src/check.ts";
import type { Service } from "../src/contracts.ts";
import { emailOf } from "../src/display-name.ts";
import {
  listAccountsLive,
  renameAccountLive,
  requestLive,
} from "../src/functions.ts";
import { safeIdentity } from "../src/identity-filter.ts";
import { AccountNotFound } from "../src/service-contract.ts";
import { connect, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const { id: service } = provider.service;
const EMAIL = "ada@example.com";
provider.person = { email: EMAIL, id: "u-1" };

const LOGIN_ALONE = { id: "id", name: "id", path: "/api/me" };
/** The service with its id as the name it gives, and the email where the description says it is. */
const byLogin = (email?: string): Service => ({
  ...provider.service,
  identity: email === undefined ? LOGIN_ALONE : { ...LOGIN_ALONE, email },
});

/** Runs what a test does in a world of its own. */
const world = () => {
  const { close, run } = open(makeWorld());
  onTestFinished(close);
  return async <A, E>(effect: Parameters<typeof run<A, E>>[0]): Promise<A> => {
    const exit = await run(effect);
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
};

const stored = accountAt(service, "main");
/** As anyone may see it. */
const read = stored.pipe(Effect.flatMap(publicAccount));

test("a service that says a login beside the email: the account is called by the email", async () => {
  const account = await world()(
    Effect.gen(function* both() {
      yield* connect(provider, "main", byLogin("email"));
      return yield* read;
    })
  );
  assert.deepEqual(account.identity, { email: EMAIL, id: "u-1", name: "u-1" });
  assert.equal(account.display_name, EMAIL);
});

test("one connected before the description named the email learns it at its next check", async () => {
  const [before, after] = await world()(
    Effect.gen(function* later() {
      yield* connect(provider, "main", byLogin());
      const first = yield* read;
      const now = byLogin("email");
      yield* services.set(service, now);
      yield* checkAccount(now, yield* stored);
      return [first, yield* read] as const;
    })
  );
  assert.equal(before.identity.email, undefined);
  assert.equal(before.display_name, "u-1");
  assert.equal(after.identity.email, EMAIL);
  assert.equal(after.identity.name, "u-1");
  assert.equal(after.display_name, EMAIL);
});

test("a chosen name comes first with the email beside it, and leaving it out goes back to the email", async () => {
  const [named, chosen, back] = await world()(
    Effect.gen(function* renamed() {
      yield* connect(provider, "main", byLogin("email"));
      yield* renameAccountLive.handler({
        account: "main",
        service,
        to: "work",
      });
      const first = yield* read;
      // As an account is kept whose fixed name the person chose, or connect made from the email.
      yield* updateAccount(yield* stored, (record) => ({
        ...Struct.omit(record, ["title"]),
        named: true as const,
      }));
      yield* renameAccountLive.handler({ account: "main", service });
      const { accounts } = yield* listAccountsLive.handler({});
      return [first, yield* stored, accounts[0]] as const;
    })
  );
  assert.deepEqual(
    [named.display_name, named.title, named.identity.email],
    ["work", "work", EMAIL]
  );
  assert.deepEqual([chosen.named, chosen.title], [undefined, undefined]);
  assert.deepEqual(
    [back?.account, back?.display_name, back?.named],
    ["main", EMAIL, false]
  );
});

test("an answer that no account has the name says whose each one is", async () => {
  const failure = await world()(
    Effect.gen(function* unknownName() {
      yield* connect(provider, "main", byLogin("email"));
      yield* renameAccountLive.handler({
        account: "main",
        service,
        to: "work",
      });
      return yield* requestLive
        .handler({ account: "home", method: "GET", path: "/api/me", service })
        .pipe(Effect.flip);
    })
  );
  assert.ok(failure instanceof AccountNotFound, String(failure));
  assert.deepEqual(failure.available, ["work"]);
  assert.deepEqual(failure.emails, { work: EMAIL });
  assert.match(failure.message, /Connected: work \(ada@example\.com\)\./u);
});

test("the email given beside a key counts where the service says only a person's name", () => {
  const identity = { id: "u-1", name: "Ada Example" };
  assert.equal(emailOf({ identity, user: EMAIL }), EMAIL);
  assert.equal(emailOf({ identity, user: "client-7" }), undefined);
  assert.equal(emailOf({ identity: { id: "u-1", name: EMAIL } }), EMAIL);
});

test("an email that is none, or holds a piece of the key, is left out and the rest kept", () => {
  const who = { id: "u-1", name: "Ada" };
  const secrets = ["key-that-works"];
  assert.deepEqual(safeIdentity({ ...who, email: EMAIL }, secrets), {
    ...who,
    email: EMAIL,
  });
  for (const email of ["not an email", "key-that-works@example.com"]) {
    assert.deepEqual(safeIdentity({ ...who, email }, secrets), who, email);
  }
});
