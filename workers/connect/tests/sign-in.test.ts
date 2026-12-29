// A sign-in from the click to the saved account, against a real OAuth server on this machine.
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { test } from "vitest";

import {
  accountsOf,
  defaultOf,
  deleteAccount,
  findAccount,
  needsSignIn,
} from "../src/accounts.ts";
import { requestLive } from "../src/functions.ts";
import { KEY_NAME } from "../src/kept-sign-ins.ts";
import { say } from "../src/said.ts";
import { whyNot as whyNotSaid } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { tokenName } from "../src/token-store.ts";
import { connect, makeWorld, open, SCOPES } from "./harness.ts";
import { startProvider } from "./provider.ts";

/** Why connect refuses a description, as the words it says. */
const whyNot = (service: Parameters<typeof whyNotSaid>[0]) =>
  whyNotSaid(service)?.text;

// One stand-in service for the file; its server does not keep the process alive.
const provider = await startProvider();
const ADA = { email: "ada@example.com", id: "u-1" };
/** A person whose name at the service reads like a secret: it must never be said back. */
const DIFFERENT = { email: "approval code 739201", id: "different" };
const as = (person: { email: string; id: string }) => {
  provider.person = person;
};

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

test("connects an account: registers once, saves the sign-in, makes it the default", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const registered = provider.registrations;
  const exit = await run(
    Effect.gen(function* signInTwice() {
      const first = yield* connect(provider, "main");
      yield* connect(provider, "main");
      return {
        accounts: yield* accountsOf("tasks"),
        fallback: yield* defaultOf("tasks"),
        record: first.record,
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { accounts, fallback, record } = exit.value;
  assert.equal(
    provider.registrations - registered,
    1,
    "the client is registered once and reused"
  );
  assert.equal(accounts.length, 1);
  assert.deepEqual(record.identity, { id: "u-1", name: "ada@example.com" });
  assert.equal(record.status, "connected");
  assert.deepEqual(fallback, Option.some("main"));
  assert.ok(world.secrets.has(tokenName("tasks", "main")));
  assert.deepEqual(
    world.events.map((event) => [event.account, event.status]),
    [
      ["main", "connected"],
      ["main", "connected"],
    ]
  );
  // Neither what is stored about the account nor what is announced holds a token or an address.
  const outside = JSON.stringify([
    ...SCOPES.flatMap((scope) => world.records(scope)),
    ...world.events,
  ]);
  assert.doesNotMatch(outside, /access-|refresh-/u);
  assert.doesNotMatch(JSON.stringify(world.events), /@/u);
});

test("an account keeps only the granted scopes the sign-in asked for", async ({
  onTestFinished,
}) => {
  provider.grantExtra = ["admin", "sk_live_0123456789"];
  onTestFinished(() => {
    provider.grantExtra = [];
  });
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(connect(provider, "main"));
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.record.scopes, ["read", "write"]);
  const stored = world.secrets.get(tokenName("tasks", "main")) ?? "";
  for (const extra of provider.grantExtra) {
    assert.equal(stored.includes(extra), false, extra);
  }
});

test("reloading the page the service sent back shows the same result and signs in once", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* reload() {
      const signIns = yield* SignIns;
      const url = yield* signIns.begin(provider.service, "main");
      const params = provider.consent(url);
      const first = yield* signIns.finish(params);
      const refreshed = provider.refreshRequests;
      const again = yield* signIns.finish(params);
      return {
        asked: provider.refreshRequests - refreshed,
        same: again.record.account === first.record.account,
      };
    })
  );
  await close();
  assert.deepEqual(exit, Exit.succeed({ asked: 0, same: true }));
});

test("a link nobody started is refused", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* forged() {
      return yield* (yield* SignIns).finish({ code: "x", state: "forged" });
    })
  );
  await close();
  assert.equal(failure(exit).kind, "expired");
});

test("declining at the service says so and saves nothing", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* declined() {
      const signIns = yield* SignIns;
      const url = yield* signIns.begin(provider.service, "main");
      const { state } = provider.consent(url);
      return yield* signIns.finish({
        error: "access_denied",
        state: state ?? "",
      });
    })
  );
  await close();
  assert.equal(failure(exit).kind, "declined");
  assert.match(failure(exit).reason, /access was declined/u);
  assert.deepEqual([...world.secrets.keys()], [KEY_NAME]);
});

test("signing in as someone else does not take over an account", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* takeover() {
      yield* connect(provider, "main");
      const saved = world.secrets.get(tokenName("tasks", "main"));
      as({ email: "eve@example.com", id: "u-2" });
      const second = yield* connect(provider, "main").pipe(Effect.exit);
      return { saved, second };
    })
  );
  as(ADA);
  await close();
  assert.ok(Exit.isSuccess(exit));
  const refused = failure(exit.value.second);
  assert.equal(refused.kind, "wrong_person");
  assert.match(
    refused.reason,
    /This browser signed in to another account of Tasks than this one\. Sign out of Tasks/u
  );
  for (const named of ["ada@example.com", "eve@example.com", '"main"']) {
    assert.equal(refused.reason.includes(named), false, named);
  }
  assert.equal(world.secrets.get(tokenName("tasks", "main")), exit.value.saved);
});

test("a browser still signed in as the first account cannot connect it under a second name", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* twice() {
      yield* connect(provider, "main");
      return yield* connect(provider, "work").pipe(Effect.exit);
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const refused = failure(exit.value);
  assert.equal(refused.kind, "already_connected");
  assert.match(refused.reason, /already connected under another name/u);
  assert.equal(refused.reason.includes("main"), false, refused.reason);
  assert.equal(world.secrets.has(tokenName("tasks", "work")), false);
});

test("two accounts of one service are kept apart, and the first stays the default", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* two() {
      yield* connect(provider, "main");
      as({ email: "work@example.com", id: "u-3" });
      yield* connect(provider, "work");
      return {
        accounts: yield* accountsOf("tasks"),
        fallback: yield* defaultOf("tasks"),
      };
    })
  );
  as(ADA);
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(
    exit.value.accounts.map((record) => [record.account, record.identity.name]),
    [
      ["main", "ada@example.com"],
      ["work", "work@example.com"],
    ]
  );
  assert.deepEqual(exit.value.fallback, Option.some("main"));
  assert.notEqual(
    world.secrets.get(tokenName("tasks", "main")),
    world.secrets.get(tokenName("tasks", "work"))
  );
});

test("removing the default promotes nobody; a single account left is the obvious one", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* removeDefault() {
      const { record: main } = yield* connect(provider, "main");
      as({ email: "work@example.com", id: "u-3" });
      const { record: work } = yield* connect(provider, "work");
      as({ email: "home@example.com", id: "u-4" });
      yield* connect(provider, "home");
      yield* deleteAccount(main);
      const none = yield* findAccount("tasks", undefined).pipe(Effect.exit);
      yield* deleteAccount(work);
      const only = yield* findAccount("tasks", undefined);
      return { none, only: only.account };
    })
  );
  as(ADA);
  await close();
  assert.ok(Exit.isSuccess(exit));
  const missing = failure(exit.value.none);
  assert.equal(missing._tag, "AccountNotFound");
  assert.match(
    missing.message,
    /No tasks account is the default, so name one: home \(home@example\.com\), work \(work@example\.com\)\./u
  );
  assert.equal(exit.value.only, "home");
});

test("an account that was removed stays removed when a late update arrives", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* late() {
      const { record } = yield* connect(provider, "main");
      yield* deleteAccount(record);
      yield* needsSignIn(record, "Tasks", say("said.generic"));
      return yield* accountsOf("tasks");
    })
  );
  await close();
  assert.deepEqual(exit, Exit.succeed([]));
  assert.equal(
    world.events.filter((event) => event.status === "needs_sign_in").length,
    0
  );
});

test("a service is registered only with addresses a token may travel to", () => {
  const { service } = provider;
  const withAuth = (auth: Partial<typeof service.auth>) => ({
    ...service,
    auth: { ...service.auth, ...auth },
  });
  assert.equal(whyNot(service), undefined);
  assert.match(
    whyNot({ ...service, api: { base_url: "http://api.example.com" } }) ?? "",
    /not an HTTPS address/u
  );
  assert.match(
    whyNot(withAuth({ token_endpoint: "http://plain.example.com/token" })) ??
      "",
    /not an HTTPS address/u
  );
  assert.match(
    whyNot(
      withAuth({
        authorization_params: { redirect_uri: "https://x.example.com" },
      })
    ) ?? "",
    /authorization_params may not set a parameter connect sets/u
  );
  assert.equal(
    whyNot(withAuth({ authorization_params: { access_type: "offline" } })),
    undefined
  );
  // Fixed headers name a version; they never carry a credential.
  assert.equal(
    whyNot({
      ...service,
      api: { ...service.api, headers: { "Notion-Version": "2022-06-28" } },
    }),
    undefined
  );
  assert.match(
    whyNot({
      ...service,
      api: { ...service.api, headers: { Authorization: "x" } },
    }) ?? "",
    /api\.headers may not set a header that belongs to the request or carries the credential/u
  );
  // A service people sign in to has to say how to tell whose a sign-in is.
  const { identity: _identity, ...nameless } = service;
  assert.match(whyNot(nameless) ?? "", /needs identity/u);
});

test("a token answered with 201, as Zendesk does, signs in and renews", async () => {
  const { close, run } = open(makeWorld());
  provider.tokenStatus = 201;
  const exit = await run(
    Effect.gen(function* created() {
      const { record } = yield* connect(provider, "created");
      const { refreshes } = provider;
      provider.expireAccessToken();
      const answer = yield* requestLive.handler({
        account: "created",
        method: "GET",
        path: "/api/items",
        service: "tasks",
      });
      return { answer, record, renewed: provider.refreshes - refreshes };
    })
  );
  provider.tokenStatus = 200;
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.record.status, "connected");
  assert.equal(exit.value.renewed, 1);
  assert.equal(exit.value.answer.status, 200);
});

test("an identity never reaches a failure: not the one signing in, not the one kept", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* conflicts() {
      yield* connect(provider, "main");
      as(DIFFERENT);
      const wrongPerson = yield* connect(provider, "main").pipe(Effect.exit);
      yield* connect(provider, "work");
      const already = yield* connect(provider, "spare").pipe(Effect.exit);
      return { already, wrongPerson };
    })
  );
  as(ADA);
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const wrongPerson = failure(exit.value.wrongPerson);
  const already = failure(exit.value.already);
  assert.equal(wrongPerson.kind, "wrong_person");
  assert.equal(already.kind, "already_connected");
  for (const refused of [wrongPerson, already]) {
    for (const said of [refused.reason, refused.message]) {
      assert.equal(said.includes("739201"), false, said);
      assert.equal(said.includes(ADA.email), false, said);
      assert.equal(said.includes('"different"'), false, said);
      // Neither label is said: the account is "this account", the other one another account.
      assert.equal(said.includes('"main"'), false, said);
      assert.equal(said.includes('"work"'), false, said);
    }
  }
});
