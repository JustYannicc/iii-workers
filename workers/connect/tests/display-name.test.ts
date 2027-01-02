// Account reads share a display name. The stored label and identity still serve their own callers.
import assert from "node:assert/strict";

import { Effect, Exit, Schema } from "effect";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { airQuality, geocoding } from "../../google-maps/src/service.ts";
import {
  deleteAccount,
  findAccount,
  keepingGiven,
  namedBy,
  saveAccount,
  services,
  unnamedId,
} from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import { Account, listAccounts } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import {
  getAccountLive,
  listAccountsLive,
  renameAccountLive,
} from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { registerServiceLive } from "../src/services.ts";
import { asAccount, makeWorld, open } from "./harness.ts";
import { caller, PAGE } from "./refusal-fixture.ts";

const exa: Service = {
  api: { base_url: "https://api.example.com" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "exa",
  name: "Exa",
};

const key = (
  account: string,
  day: number,
  service = exa.id
): AccountRecord => ({
  account,
  connected_at: `2026-01-0${day}T00:00:00.000Z`,
  identity: { id: unnamedId(account), name: account },
  on: { [service]: exa.api.base_url },
  scopes: [],
  service,
  status: "connected",
});

const opened = () => {
  const { close, run } = open(makeWorld());
  onTestFinished(close);
  return run;
};

test("the name from the service stays beside the name a person chooses", async () => {
  const run = opened();
  const identity = { id: "u7", name: "ada@example.com" };
  const exit = await run(
    Effect.gen(function* rename() {
      yield* services.set(exa.id, exa);
      yield* saveAccount({ ...key("ada", 1), identity });
      const before = yield* getAccountLive.handler({ service: exa.id });
      yield* renameAccountLive.handler({
        account: "ada",
        service: exa.id,
        to: "work",
      });
      const after = yield* getAccountLive.handler({
        account: "work",
        service: exa.id,
      });
      const listed = yield* listAccountsLive.handler({});
      return { before, after, listed };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { before, after, listed } = exit.value;
  assert.ok(before.services !== undefined);
  const { display_name: display, ...older } =
    Schema.encodeSync(Account)(before);
  assert.equal(display, identity.name);
  assert.equal(
    Schema.decodeUnknownSync(Account)(older).display_name,
    undefined
  );
  for (const row of [after, listed.accounts[0]]) {
    assert.equal(row?.account, "ada");
    assert.equal(row.display_name, "work");
    // The email stands beside it whichever name is shown.
    assert.deepEqual(row.identity, { ...identity, email: identity.name });
  }
});

test("only unnamed accounts count, by suite, connection time and label, until removed", async () => {
  const run = opened();
  const first = key("new-1a2b3c4d", 2);
  const exit = await run(
    Effect.gen(function* numbered() {
      yield* services.set(exa.id, exa);
      yield* services.set("notes", { ...exa, id: "notes", name: "Notes" });
      yield* saveAccount(key("exa-3", 3));
      yield* saveAccount({ ...key("exa-2", 3), status: "needs_sign_in" });
      yield* saveAccount(first);
      yield* saveAccount({ ...key("personal", 1), named: true });
      yield* saveAccount({
        ...key("ada", 1),
        identity: { id: "u1", name: "Ada" },
      });
      yield* saveAccount(key("main", 4, "notes"));
      const all = yield* listAccountsLive.handler({});
      const single = yield* getAccountLive.handler({
        service: exa.id,
        account: "exa-2",
      });
      const filtered = yield* listAccountsLive.handler({ needs_person: true });
      yield* deleteAccount(first);
      const remaining = yield* listAccountsLive.handler({ service: exa.id });
      return { all, single, filtered, remaining };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { all, single, filtered, remaining } = exit.value;
  assert.deepEqual(
    all.accounts.map((row) => [row.account, row.display_name]),
    [
      ["ada", "Ada"],
      ["exa-2", "Exa 2"],
      ["exa-3", "Exa 3"],
      [first.account, "Exa"],
      ["personal", "personal"],
      ["main", "Notes"],
    ]
  );
  assert.equal(single.identity_unknown, true);
  assert.notEqual(single.display_name, "exa-2");
  assert.equal(single.display_name, "Exa 2");
  assert.equal(filtered.accounts[0]?.display_name, single.display_name);
  assert.deepEqual(
    remaining.accounts.map((row) => row.display_name),
    ["Ada", "Exa", "Exa 2", "personal"]
  );
});

test("an email declared as both id and name is a service name", async () => {
  const run = opened();
  const email = "ada@example.com";
  const exit = await run(
    Effect.gen(function* emailName() {
      yield* services.set(exa.id, {
        ...exa,
        identity: { id: "email", name: "email", path: "/me" },
      });
      yield* saveAccount({
        ...key("ada", 1),
        identity: { id: email, name: email },
      });
      return yield* getAccountLive.handler({ service: exa.id });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.display_name, email);
});

test("a missing name, provisional name or old key reference never supplies a display name", async () => {
  const run = opened();
  const exit = await run(
    Effect.gen(function* unnamed() {
      yield* services.set(exa.id, exa);
      yield* saveAccount({
        ...key("a", 1),
        identity: { id: "u1", name: "u1" },
      });
      yield* saveAccount({
        ...key("b", 2),
        identity: { id: "u2", name: "new-abcdef12" },
      });
      yield* saveAccount({
        ...key("c", 3),
        identity: { id: "secret://OLD_KEY", name: "old" },
      });
      return yield* listAccountsLive.handler({});
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    exit.value.accounts.map((row) => row.display_name),
    ["Exa", "Exa 2", "Exa 3"]
  );
});

test("a key turning on several Google Maps services takes the suite name", async () => {
  const run = opened();
  const exit = await run(
    Effect.gen(function* maps() {
      for (const service of [airQuality.service, geocoding.service]) {
        yield* registerServiceLive.handler(service).pipe(
          Effect.provideService(CurrentInvocation, {
            caller: {
              function: undefined,
              invocation: undefined,
              worker: "google-maps",
            },
            functionId: "connect::services::register",
            invocationId: "test",
            recognised: Effect.succeed("recognised" as const),
            within: undefined,
          })
        );
      }
      const linked = yield* linkNewKeyLive
        .handler({ key: "synthetic-maps-key", service: airQuality.service.id })
        .pipe(Effect.flatMap(asAccount));
      const other = yield* getAccountLive.handler({
        service: geocoding.service.id,
      });
      return { linked, other };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { linked, other } = exit.value;
  assert.deepEqual(linked.services, [
    airQuality.service.id,
    geocoding.service.id,
  ]);
  assert.equal(linked.display_name, "Google Maps");
  assert.equal(other.display_name, linked.display_name);
  assert.equal(other.account, linked.account);
});

test("a sign-in named by its portal's address falls back to the suite's name", async () => {
  const run = opened();
  const host = "d-1234567890.example.com";
  const exit = await run(
    Effect.gen(function* portal() {
      yield* services.set(exa.id, { ...exa, name: "AWS" });
      yield* saveAccount({
        ...key("work", 1),
        identity: { id: `https://${host}/start`, name: host },
        site: host,
      });
      return yield* getAccountLive.handler({ service: exa.id });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.display_name, "AWS");
  assert.equal(
    exit.value.identity?.name,
    host,
    "the identity is kept as it is"
  );
});

test("connect's own name is never the person's, even where its form sent it as one", async () => {
  const run = opened();
  const exit = await run(
    Effect.gen(function* listed() {
      yield* services.set(exa.id, exa);
      yield* saveAccount({ ...key("main", 1), named: true });
      yield* saveAccount({ ...key("main-2", 2), named: true });
      yield* saveAccount({ ...key("work", 3), named: true });
      return yield* listAccountsLive.handler({ service: exa.id });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    exit.value.accounts.map((row) => [
      row.account,
      row.display_name,
      row.named,
    ]),
    [
      ["main", "Exa", false],
      ["main-2", "Exa 2", false],
      ["work", "work", true],
    ]
  );
});

test("only the page learns that a title came from an email, until it changes", async () => {
  const run = opened();
  const exit = await run(
    Effect.gen(function* typedEmail() {
      yield* services.set(exa.id, exa);
      yield* saveAccount(key("main", 1));
      const account = { account: "main", service: exa.id };
      const page = listAccountsLive
        .handler({})
        .pipe(caller(listAccounts.id, PAGE));
      yield* renameAccountLive.handler({
        ...account,
        to: "typed-example-com",
        from_email: true,
      });
      const stored = yield* findAccount(exa.id, "main");
      const marked = yield* page;
      const other = yield* listAccountsLive
        .handler({})
        .pipe(caller(listAccounts.id, "notes"));
      const publicRow = yield* getAccountLive.handler(account);
      yield* renameAccountLive.handler({ ...account, to: "work-example-com" });
      const changed = yield* page;
      yield* renameAccountLive.handler({
        ...account,
        to: "other-example-com",
        from_email: true,
      });
      yield* renameAccountLive.handler(account);
      return {
        stored,
        marked,
        other,
        publicRow,
        changed,
        removed: yield* page,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { stored, marked, other, publicRow, changed, removed } = exit.value;
  assert.equal(stored.from_email, true);
  assert.equal(namedBy(stored, false).from_email, true);
  assert.equal(marked.accounts[0]?.from_email, true);
  for (const row of [
    other.accounts[0],
    publicRow,
    changed.accounts[0],
    removed.accounts[0],
  ]) {
    assert.ok(row);
    assert.equal("from_email" in row, false);
  }
});

test("a new record takes the name as stored now, and whether it came from an email with it", () => {
  const made = key("ada", 1);
  const title = "ada-example-com";
  assert.equal(
    keepingGiven(made, { title, from_email: true }).from_email,
    true
  );
  const renamed = keepingGiven(
    { ...made, title, from_email: true },
    { title: "work" }
  );
  assert.equal(renamed.title, "work");
  assert.equal("from_email" in renamed, false);
});
