// Every account signs in through the same routes. Read the provider's answer for
// each one so a correct-looking list cannot hide a request sent as someone else.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import type { OAuthService } from "../src/contracts.ts";
import {
  getAccountLive,
  listAccountsLive,
  removeAccountLive,
  renameAccountLive,
  requestLive,
  setDefaultAccountLive,
  signInLive,
} from "../src/functions.ts";
import { keepClientSecretLive } from "../src/oauth-client-functions.ts";
import { callbackPageLive, startPageLive } from "../src/routes.ts";
import { listServicesLive } from "../src/services.ts";
import { nextStep, rowOffers } from "../ui/src/next-step.ts";
import { suitesOf } from "../ui/src/suites.ts";
import { landed } from "./attempt-checks.ts";
import { makeWorld, open, POSTED } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const service = provider.service.id;
const person = (index: number) => ({
  email: `viewer-${index}@example.com`,
  id: `viewer-${index}`,
});

const session = () => {
  const { run, close } = open(makeWorld());
  onTestFinished(close);
  return run;
};

const start = (account: string, again = false) =>
  Effect.gen(function* redirect() {
    const { url } = yield* signInLive.handler({ account, service, again });
    const response = yield* startPageLive.handler({
      ...POSTED,
      query_params: Object.fromEntries(new URL(url).searchParams),
    });
    assert.equal(response.status_code, 302);
    const { location } = response.headers;
    assert.ok(location !== undefined);
    return location;
  });

const signIn = (account: string, index: number, again = false) =>
  Effect.gen(function* consent() {
    provider.person = person(index);
    const location = yield* start(account, again);
    const response = yield* callbackPageLive
      .handler({
        headers: {},
        query_params: provider.consent(location),
      })
      .pipe(Effect.flatMap(landed));
    assert.equal(response.status_code, 200, account);
    const token = provider.accessToken;
    assert.ok(token !== undefined);
    return { client: new URL(location).searchParams.get("client_id"), token };
  });

const readAs = (index: number, account?: string) =>
  Effect.gen(function* readIdentity() {
    const request = { method: "GET", path: "/api/me", service } as const;
    const reply = yield* requestLive.handler(
      account === undefined ? request : { ...request, account }
    );
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.body, person(index));
  });

const checkRows = (expected: ReadonlyMap<string, number>, preferred: string) =>
  Effect.gen(function* listedAccounts() {
    const listed = yield* listAccountsLive.handler({ service });
    const offered = yield* listServicesLive.handler({});
    const rows = suitesOf(offered.services, listed.accounts);
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.equal(row?.id, service);
    assert.equal(rowOffers(row), "another");
    assert.equal(row.accounts[0]?.account, preferred);
    assert.deepEqual(
      row.accounts.map((entry) => entry.account).toSorted(),
      [...expected.keys()].toSorted()
    );
    assert.equal(listed.accounts.length, expected.size);
    for (const entry of listed.accounts) {
      const index = expected.get(entry.account);
      assert.ok(index !== undefined);
      assert.equal(entry.identity?.name, person(index).email);
      assert.equal(entry.default, entry.account === preferred);
      assert.equal(entry.status, "connected");
    }
  });

test("one service keeps a hundred accounts independent across rename, reconnect and removal", async () => {
  const run = session();
  const exit = await run(
    Effect.gen(function* lifecycle() {
      yield* services.set(service, provider.service);
      const expected = new Map<string, number>();
      for (let index = 1; index <= 100; index += 1) {
        const account = `desk-${index}`;
        yield* signIn(account, index);
        expected.set(account, index);
      }
      yield* checkRows(expected, "desk-1");
      yield* readAs(100, "desk-100");
      yield* readAs(1);
      const selected = { account: "desk-73", service };
      const before = yield* getAccountLive.handler(selected);
      assert.ok(before.account_id !== undefined);
      yield* setDefaultAccountLive.handler(selected);
      yield* readAs(73);
      yield* renameAccountLive.handler({ ...selected, to: "office" });
      expected.delete(selected.account);
      expected.set("office", 73);
      yield* readAs(73);
      const replacement = yield* signIn("office", 73, true);
      yield* readAs(73);
      assert.equal(
        provider.headers.at(-1)?.authorization,
        `Bearer ${replacement.token}`
      );
      const renewed = yield* getAccountLive.handler({
        account: "office",
        service,
      });
      assert.equal(renewed.account_id, before.account_id);
      yield* checkRows(expected, "office");
      // A round number in the fixture is not a maximum.
      yield* signIn("extra", 101);
      expected.set("extra", 101);
      yield* checkRows(expected, "office");
      yield* removeAccountLive.handler({ account: "desk-50", service });
      expected.delete("desk-50");
      const removed = yield* getAccountLive
        .handler({ account: "desk-50", service })
        .pipe(Effect.flip);
      assert.equal(removed._tag, "AccountNotFound");
      yield* checkRows(expected, "office");
      yield* readAs(73);
      for (const [account, index] of expected) {
        yield* readAs(index, account);
      }
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("one configured OAuth app serves distinct accounts, including independent renewals", async () => {
  const run = session();
  const app: OAuthService = {
    ...provider.service,
    auth: { ...provider.service.auth, client: { type: "operator" } },
  };
  const client = "shared-app";
  const secret = "synthetic-app-value";
  const first = provider.clientSecrets.length;
  const exit = await run(
    Effect.gen(function* sharedApp() {
      yield* services.set(service, app);
      yield* keepClientSecretLive.handler({
        client_id: client,
        secret,
        service,
      });
      const home = yield* signIn("home", 1);
      const work = yield* signIn("work", 2);
      assert.equal(home.client, client);
      assert.equal(work.client, client);
      assert.notEqual(home.token, work.token);
      provider.expire(work.token);
      yield* readAs(2, "work");
      yield* readAs(1, "home");
      provider.expire(home.token);
      yield* readAs(1, "home");
      yield* readAs(2, "work");
      assert.deepEqual(provider.clientSecrets.slice(first), [
        secret,
        secret,
        secret,
        secret,
      ]);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a provider declining another account explains the refusal and leaves the first usable", async () => {
  const run = session();
  const exit = await run(
    Effect.gen(function* declined() {
      yield* services.set(service, provider.service);
      yield* signIn("home", 1);
      const location = yield* start("work");
      const state = new URL(location).searchParams.get("state");
      assert.ok(state !== null);
      const response = yield* callbackPageLive
        .handler({
          headers: {},
          query_params: { error: "access_denied", state },
        })
        .pipe(Effect.flatMap(landed));
      assert.equal(response.status_code, 400);
      assert.match(
        response.body,
        /Tasks was not connected, because access was declined there/u
      );
      yield* checkRows(new Map([["home", 1]]), "home");
      yield* readAs(1);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a service that closes new sign-ins gives its reason beside the existing account", async () => {
  const run = session();
  const reason =
    "Tasks is not accepting new sign-ins while it reviews this app.";
  const exit = await run(
    Effect.gen(function* restricted() {
      yield* services.set(service, provider.service);
      yield* signIn("home", 1);
      yield* services.set(service, {
        ...provider.service,
        connecting: { not_yet: reason },
      });
      const offered = yield* listServicesLive.handler({});
      const listed = yield* listAccountsLive.handler({});
      const [row] = suitesOf(offered.services, listed.accounts);
      assert.equal(row?.id, service);
      assert.deepEqual(
        row.accounts.map((entry) => entry.account),
        ["home"]
      );
      assert.equal(rowOffers(row), "none");
      assert.equal(nextStep(row), reason);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});
