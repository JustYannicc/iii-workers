import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { test } from "vitest";

import { findAccount } from "../src/accounts.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { copies } from "../src/declared-copy-records.ts";
import { registerDeclared } from "../src/declared.ts";
import { listAccountsLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { keyName } from "../src/token-store.ts";
import {
  allow,
  answer,
  ask,
  FIXED,
  readOf,
  reviewFixture,
  reviewFor,
  rowOf,
  under,
  world,
} from "./declared-review-world.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const { onAllow } = reviewFixture(provider);
const entry = {
  ...onAllow(FIXED),
  description: {
    api: { base_url: provider.service.api.base_url },
    auth: { in: "header", name: "x-api-key", type: "api_key" },
    connecting: { key_from: { url: "https://example.com/keys" } },
    id: "slack",
    name: "Slack",
  },
};

const basic = {
  ...entry,
  description: {
    ...entry.description,
    auth: { in: "basic", type: "api_key" },
  },
};

test.each(
  ["replace", "relink", "rotate"].flatMap((change) => [
    { change, mode: "header", declared: entry, user: {}, prefix: "" },
    {
      change,
      mode: "basic",
      declared: basic,
      user: { user: "ada" },
      prefix: "ada:",
    },
  ])
)(
  "a $mode key without a service identity needs another Allow after $change",
  async ({ change, declared, user, prefix }) => {
    const { made, run } = world();
    const service = "slack";
    const account = "slack";
    const first = "example-first";
    const second = change === "relink" ? first : "example-second";
    const result = await run(
      Effect.gen(function* replace() {
        yield* registerDeclared;
        yield* linkNewKeyLive.handler({ service, ...user, key: first });
        assert.equal((yield* allow(account)).status_code, 200);
        assert.equal(made.secrets.get(FIXED), prefix + first);
        assert.equal(
          (yield* listAccountsLive.handler({})).accounts[0]?.delivers,
          true
        );
        const pending = yield* ask(account);
        assert.equal(pending.status_code, 200);
        const before = yield* findAccount(service, account);
        if (change === "rotate") {
          const name = keyName(before.secret);
          assert.ok(name !== undefined);
          made.secrets.set(name, second);
        } else {
          yield* linkNewKeyLive.handler({
            account,
            service,
            ...user,
            key: second,
          });
        }
        const after = yield* findAccount(service, account);
        assert.equal(before.account_id, after.account_id);
        assert.equal(before.identity.id, after.identity.id);
        const [changed] = (yield* listAccountsLive.handler({})).accounts;
        assert.equal(changed?.delivery_pending, true);
        assert.equal(changed.delivers, undefined);
        yield* syncDeclared();
        assert.equal(made.secrets.has(FIXED), false);
        assert.equal((yield* answer(pending.offer)).status_code, 400);
        assert.deepEqual((yield* rowOf)?.review_accounts, [reviewFor(account)]);
        assert.equal((yield* allow(account)).status_code, 200);
        yield* syncDeclared();
        assert.equal(made.secrets.get(FIXED), prefix + second);
        assert.doesNotMatch(
          JSON.stringify(yield* copies.list),
          /example-first|example-second/u
        );
      }).pipe(under(readOf(declared)))
    );
    assert.ok(Exit.isSuccess(result), String(result));
  }
);

test("a temporary read failure leaves the decision and copy intact without asking again", async () => {
  const { made, run } = world();
  const result = await run(
    Effect.gen(function* outage() {
      yield* registerDeclared;
      yield* linkNewKeyLive.handler({ service: "slack", key: "example" });
      made.failNextWrite = true;
      const unavailable = yield* ask("slack");
      assert.equal(unavailable.status_code, 503);
      assert.equal(unavailable.offer, "");
      assert.equal((yield* allow("slack")).status_code, 200);
      const name = keyName((yield* findAccount("slack", "slack")).secret);
      assert.ok(name !== undefined);
      made.refuseReads.add(name);
      yield* syncDeclared();
      const [unchecked] = (yield* listAccountsLive.handler({})).accounts;
      assert.equal(unchecked?.delivers, undefined);
      assert.equal(unchecked?.delivery_pending, true);
      const row = yield* rowOf;
      assert.deepEqual(row?.review_unknown_accounts, ["slack"]);
      assert.equal(row?.review_accounts, undefined);
      assert.equal(made.secrets.get(FIXED), "example");
      made.refuseReads.delete(name);
      yield* syncDeclared();
      assert.equal((yield* rowOf)?.review_unknown_accounts, undefined);
      assert.equal((yield* rowOf)?.review_accounts, undefined);
      assert.equal(made.secrets.get(FIXED), "example");
    }).pipe(under(readOf(entry)))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

test("a missing source key withdraws the copy and requires fresh approval after restoration", async () => {
  const { made, run } = world();
  const result = await run(
    Effect.gen(function* missing() {
      yield* registerDeclared;
      yield* linkNewKeyLive.handler({ service: "slack", key: "example" });
      assert.equal((yield* allow("slack")).status_code, 200);
      const pending = yield* ask("slack");
      const name = keyName((yield* findAccount("slack", "slack")).secret);
      assert.ok(name !== undefined);
      assert.equal(made.secrets.delete(name), true);
      const [gone] = (yield* listAccountsLive.handler({})).accounts;
      assert.equal(gone?.delivery_pending, true);
      assert.equal(gone.delivers, undefined);
      yield* syncDeclared();
      assert.equal(made.secrets.has(FIXED), false);
      assert.equal((yield* rowOf)?.review_unknown_accounts, undefined);
      assert.equal((yield* answer(pending.offer)).status_code, 400);
      const missingPage = yield* ask("slack");
      assert.equal(missingPage.status_code, 400);
      assert.match(missingPage.body, /Sign in again/u);
      made.secrets.set(name, "example");
      yield* syncDeclared();
      assert.equal(made.secrets.has(FIXED), false);
      assert.equal(
        (yield* listAccountsLive.handler({})).accounts[0]?.delivery_pending,
        true
      );
      assert.equal((yield* allow("slack")).status_code, 200);
      assert.equal(
        (yield* listAccountsLive.handler({})).accounts[0]?.delivers,
        true
      );
      assert.equal(made.secrets.get(FIXED), "example");
    }).pipe(under(readOf(entry)))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

test("Review hides the source reference of a key linked before placeholder identities", async () => {
  const { made, run } = world();
  const result = await run(
    Effect.gen(function* olderKey() {
      yield* registerDeclared;
      yield* linkNewKeyLive.handler({ service: "slack", key: "example" });
      made.changeAccount("slack", "slack", (record) => {
        assert.ok(record.secret !== undefined);
        return {
          ...record,
          identity: { id: record.secret, name: record.secret },
        };
      });
      const page = yield* ask("slack");
      assert.equal(page.status_code, 200);
      assert.ok(!page.body.includes("secret://"));
      assert.equal((yield* answer(page.offer)).status_code, 200);
      yield* syncDeclared();
      assert.equal(made.secrets.get(FIXED), "example");
    }).pipe(under(readOf(entry)))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});
