import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { onTestFinished, test } from "vitest";

import { needsSignIn, saveAccount, services } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import type { Service } from "../src/contracts.ts";
import { getAccountLive, signInLive } from "../src/functions.ts";
import { startPageLive } from "../src/routes.ts";
import { nameOf, say } from "../src/said.ts";
import { listServicesLive } from "../src/services.ts";
import { expectEnded } from "./attempt-checks.ts";
import { makeWorld, open, POSTED, PUBLIC_URL } from "./harness.ts";

const member: Service = {
  api: { base_url: "https://notes.example.com" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "notes",
  name: "Notes",
  suite: { id: "desk", name: "Desk" },
};

const stored = (account: string): AccountRecord => ({
  account,
  connected_at: "2026-01-01T00:00:00.000Z",
  identity: { id: account, name: account },
  on: { [member.id]: member.api.base_url },
  scopes: [],
  service: "desk",
  status: "connected",
});

const cases = [
  { kind: "first", available: [], requested: undefined, linked: "main" },
  { kind: "named", available: ["home"], requested: "work", linked: "work" },
  {
    kind: "ambiguous",
    available: ["home", "work"],
    requested: undefined,
    linked: undefined,
  },
];

test.each(cases)(
  "a key suite member's $kind account lookup points to the suite in Connections",
  async ({ available, requested, linked }) => {
    const { close, run } = open(makeWorld());
    onTestFinished(close);
    const exit = await run(
      Effect.gen(function* followLink() {
        yield* services.set(member.id, member);
        for (const account of available) {
          yield* saveAccount(stored(account));
        }
        const input =
          requested === undefined
            ? { service: member.id }
            : { service: member.id, account: requested };
        const missing = yield* getAccountLive.handler(input).pipe(Effect.flip);
        assert.equal(missing._tag, "AccountNotFound");
        assert.equal(missing.service, "desk");
        assert.deepEqual(missing.available, available);
        // An ordinary key account's miss carries its sign-in link; a worker-driven miss would not.
        const signInUrl =
          "sign_in_url" in missing ? missing.sign_in_url : undefined;
        assert.ok(signInUrl !== undefined, "the miss carries a sign-in link");
        const url = new URL(signInUrl);
        assert.equal(url.origin, PUBLIC_URL);
        assert.equal(url.pathname, "/connect/start");
        assert.equal(url.hash, "");
        const query = Object.fromEntries(url.searchParams);
        assert.equal(query.service, member.id);
        assert.equal(query.account, linked);
        if (linked === undefined) {
          const listed = yield* listServicesLive.handler({});
          assert.equal(url.href, listed.services[0]?.sign_in_url);
        }
        const page = yield* startPageLive.handler({
          headers: { "sec-fetch-site": "cross-site" },
          query_params: query,
        });
        // A confirmation form opened before the change can still be submitted.
        const posted = yield* startPageLive.handler({
          ...POSTED,
          query_params: query,
        });
        return { page, posted };
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    for (const response of [exit.value.page, exit.value.posted]) {
      assert.equal(response.status_code, 200);
      assert.equal(response.headers.location, undefined);
      assert.match(response.body, /Connect Desk/u);
      assert.match(response.body, /Link the key on the Connections page/u);
      assert.doesNotMatch(response.body, /<form|All accounts/u);
    }
  }
);

test("a tracked key link ends the wait, but a renewal still needs an account", async () => {
  const { close, run } = open(makeWorld());
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* followTracked() {
      yield* services.set(member.id, member);
      const { attempt, url } = yield* signInLive.handler({
        service: member.id,
      });
      const page = yield* startPageLive.handler({
        headers: {},
        query_params: Object.fromEntries(new URL(url).searchParams),
      });
      assert.equal(page.status_code, 200);
      assert.doesNotMatch(page.body, /<form/u);
      yield* expectEnded(attempt, member.id, { key: "sign-in.takes-key" });
      const renew = { again: "1", service: member.id };
      for (const query of [renew, { ...renew, account: "missing" }]) {
        const renewal = yield* startPageLive.handler({
          headers: {},
          query_params: query,
        });
        assert.equal(renewal.status_code, 400);
      }
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a refused key's renewal link points to Sign in again on the existing account", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* followRenewal() {
      yield* services.set(member.id, member);
      const record = stored("work");
      yield* saveAccount(record);
      const url = yield* needsSignIn(
        record,
        member.name,
        say("credentials.key-refused", { service: nameOf(member) })
      );
      const query = Object.fromEntries(new URL(url).searchParams);
      assert.equal(query.again, "1");
      assert.equal(query.account, record.account);
      const before = world.records("connect.accounts");
      const page = yield* startPageLive.handler({
        headers: {},
        query_params: query,
      });
      const posted = yield* startPageLive.handler({
        ...POSTED,
        query_params: query,
      });
      assert.deepEqual(world.records("connect.accounts"), before);
      return [posted, page];
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  for (const page of exit.value) {
    assert.equal(page.status_code, 200);
    assert.equal(page.headers.location, undefined);
    assert.match(page.body, /Sign in again to work at Desk/u);
    assert.match(page.body, /Connections page/u);
    assert.match(page.body, /choose Sign in again in its menu/u);
    assert.doesNotMatch(page.body, /<form|Try again|Link the key/u);
  }
  assert.equal(world.reads, 0);
  assert.equal(world.writes, 0);
});

test("a stored key's renewal shows a changed address before pointing to Connections", async () => {
  const { close, run } = open(makeWorld());
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* movedKey() {
      yield* services.set(member.id, member);
      yield* saveAccount({
        ...stored("work"),
        on: { [member.id]: "https://old.example.com" },
      });
      const { attempt, url } = yield* signInLive.handler({
        service: member.id,
        account: "work",
        again: true,
      });
      const query = Object.fromEntries(new URL(url).searchParams);
      const warning = yield* startPageLive.handler({
        headers: {},
        query_params: query,
      });
      assert.match(
        warning.body,
        /Notes moved to https:\/\/notes\.example\.com/u
      );
      const confirm = /name="confirm" value="(?<value>[^"]+)"/u.exec(
        warning.body
      )?.groups?.value;
      assert.ok(confirm !== undefined);
      const page = yield* startPageLive.handler({
        ...POSTED,
        query_params: { ...query, confirm },
      });
      assert.equal(page.status_code, 200);
      assert.match(page.body, /Sign in again to work at Desk/u);
      assert.doesNotMatch(page.body, /<form/u);
      yield* expectEnded(attempt, member.id, { key: "sign-in.takes-key" });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a tracked client renewal ends on key guidance only after the renewal checks", async () => {
  const { close, run } = open(makeWorld());
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* trackedRenewal() {
      yield* services.set(member.id, {
        ...member,
        auth: {
          type: "client_credentials",
          token_endpoint: "https://notes.example.com/token",
        },
      });
      const record = stored("work");
      yield* saveAccount(record);
      const input = {
        service: member.id,
        account: record.account,
        again: true,
      };
      const blocked = yield* signInLive.handler(input);
      const refused = yield* startPageLive.handler({
        ...POSTED,
        query_params: {
          ...Object.fromEntries(new URL(blocked.url).searchParams),
          "on.extra": "1",
        },
      });
      assert.equal(refused.status_code, 400);
      yield* expectEnded(blocked.attempt, member.id, {
        key: "sign-in.renew-widens",
      });
      const { attempt, url } = yield* signInLive.handler(input);
      const page = yield* startPageLive.handler({
        headers: {},
        query_params: Object.fromEntries(new URL(url).searchParams),
      });
      assert.equal(page.status_code, 200);
      assert.match(page.body, /choose Sign in again in its menu/u);
      assert.doesNotMatch(page.body, /<form/u);
      yield* expectEnded(attempt, member.id, { key: "sign-in.takes-key" });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});
