import assert from "node:assert/strict";

import { Effect, Exit, Option, Struct } from "effect";
import { onTestFinished, test } from "vitest";

import { findAccount } from "../src/accounts.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { copies } from "../src/declared-copy-records.ts";
import { checkAccountLive } from "../src/functions.ts";
import { decodeGrant } from "../src/grant.ts";
import { importLive } from "../src/importer.ts";
import { addClientLive } from "../src/oauth-client-functions.ts";
import { LEGACY_REF } from "../src/oauth-clients.ts";
import { tokenName } from "../src/token-store.ts";
import {
  allow,
  answer,
  ask,
  PER_ACCOUNT,
  reviewFixture,
  reviewFor,
  rowOf,
  under,
} from "./declared-review-world.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const { allowedWorld, signInOnPage, slack } = reviewFixture(provider);

const COPY = "SLACK_WORK_USER_TOKEN";
const reviewed = async (service = slack) => {
  provider.grantExtra = ["extra:read", "extra:list"];
  onTestFinished(() => {
    provider.grantExtra = [];
    provider.omitsScope = false;
    provider.rotates = true;
  });
  return await allowedWorld(PER_ACCOUNT, "u-reader", service);
};

test("order and duplicates do not change a pending or completed Allow", async () => {
  const { made, run, entry } = await reviewed();
  const first = made.secrets.get(COPY);
  const result = await run(
    Effect.gen(function* reorder() {
      const page = yield* ask("work");
      provider.grantExtra = ["extra:list", "extra:read", "extra:list"];
      yield* signInOnPage("work");
      assert.notEqual(made.secrets.get(COPY), first);
      assert.equal(made.secrets.get(COPY), provider.accessToken);
      assert.equal((yield* rowOf)?.review_accounts, undefined);
      assert.equal((yield* answer(page.offer)).status_code, 200);
      assert.doesNotMatch(JSON.stringify(yield* copies.list), /extra:/u);
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

test.each([
  { change: "narrower", next: ["extra:read"] },
  { change: "broader", next: ["extra:read", "extra:list", "extra:write"] },
])(
  "a new sign-in with a $change scope set ends the previous Allow",
  async ({ next }) => {
    const { made, run, entry } = await reviewed();
    const result = await run(
      Effect.gen(function* changed() {
        provider.grantExtra = next;
        yield* signInOnPage("work");
        assert.equal(made.secrets.has(COPY), false);
        yield* syncDeclared();
        assert.deepEqual(yield* copies.list, []);
        assert.deepEqual((yield* rowOf)?.review_accounts, [reviewFor("work")]);
        assert.equal((yield* allow("work")).status_code, 200);
        assert.equal(made.secrets.get(COPY), provider.accessToken);
      }).pipe(under(entry))
    );
    assert.ok(Exit.isSuccess(result), String(result));
  }
);

test("a refresh inside the copy write must still match the approved scopes", async () => {
  const { made, run, entry } = await reviewed();
  const initial = provider.refreshes;
  made.changeAccount("slack", "work", (record) => ({
    ...record,
    renewed_at: new Date(Date.now() - 3_600_000).toISOString(),
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  }));
  provider.grantExtra = ["extra:write"];
  const result = await run(syncDeclared().pipe(under(entry)));
  assert.ok(Exit.isSuccess(result), String(result));
  assert.equal(provider.refreshes, initial + 1);
  assert.equal(made.secrets.has(COPY), false);
});

test("omitting scope on renewal keeps the approved set and updates the copy", async () => {
  const { made, run, entry } = await reviewed();
  const first = made.secrets.get(COPY);
  provider.omitsScope = true;
  provider.expireAccessToken();
  const result = await run(
    Effect.gen(function* unchanged() {
      yield* checkAccountLive.handler({ account: "work", service: "slack" });
      yield* syncDeclared();
      assert.match((yield* ask("work")).body, /extra:list/u);
      assert.equal((yield* rowOf)?.review_accounts, undefined);
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(result), String(result));
  assert.notEqual(made.secrets.get(COPY), first);
  assert.equal(made.secrets.get(COPY), provider.accessToken);
});

test("scope changes persist even when the refresh token stays the same", async () => {
  const { made, run, entry } = await reviewed({
    ...slack,
    auth: { ...slack.auth, rotating_refresh_tokens: false },
  });
  provider.rotates = false;
  provider.grantExtra = ["new:scope"];
  provider.expireAccessToken();
  const result = await run(
    Effect.gen(function* changed() {
      yield* checkAccountLive.handler({ account: "work", service: "slack" });
      yield* syncDeclared();
      assert.equal(made.secrets.has(COPY), false);
      assert.ok(
        made.secrets.get(tokenName("slack", "work"))?.includes("new:scope") ===
          true
      );
      assert.match((yield* ask("work")).body, /new:scope/u);
      assert.ok(
        made.secrets
          .get(tokenName("slack", "work"))
          ?.includes("refresh_token") === true
      );
      assert.equal((yield* allow("work")).status_code, 200);
      assert.equal(made.secrets.get(COPY), provider.accessToken);
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

test("an older Allow without scope evidence cannot renew a copy", async () => {
  const { made, run, entry } = await reviewed();
  const result = await run(
    Effect.gen(function* older() {
      const [copy] = yield* copies.list;
      assert.ok(copy?.reviewed);
      yield* copies.set(copy.key, {
        ...copy,
        reviewed: Struct.omit(copy.reviewed, ["scopes"]),
      });
      yield* syncDeclared();
      assert.equal(made.secrets.has(COPY), false);
      assert.deepEqual((yield* rowOf)?.review_accounts, [reviewFor("work")]);
      assert.equal((yield* allow("work")).status_code, 200);
      assert.equal(made.secrets.get(COPY), provider.accessToken);
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

test.each(["omitted", "broader", "unchanged"])(
  "an import with %s scopes checks the previous Allow before returning",
  async (change) => {
    const broader = {
      ...slack,
      auth: { ...slack.auth, scopes: [...slack.auth.scopes, "extra:read"] },
    };
    const other = await allowedWorld(
      PER_ACCOUNT,
      "u-reader",
      change === "unchanged" ? slack : broader
    );
    const grant = Option.getOrThrow(
      decodeGrant(other.made.secrets.get(tokenName("slack", "work")))
    );
    assert.ok(grant.refresh_token !== undefined);
    const { made, run, entry } = await allowedWorld(PER_ACCOUNT, "u-reader");
    made.secrets.set("IMPORT_SLACK_WORK", grant.refresh_token);
    provider.omitsScope = change === "omitted";
    onTestFinished(() => {
      provider.omitsScope = false;
    });
    const result = await run(
      Effect.gen(function* imported() {
        const pending = yield* ask("work");
        const otherClient = yield* addClientLive.handler({
          client_id: "other-app",
          make_default: true,
          name: "Other",
          suite: "slack",
        });
        assert.equal(otherClient.default, true);
        yield* importLive.handler({
          account: "work",
          client_id: "slack-app",
          refresh_token: "secret://IMPORT_SLACK_WORK",
          service: "slack",
        });
        const record = yield* findAccount("slack", "work");
        assert.equal(record.client_ref, LEGACY_REF);
        assert.equal(provider.clientIds.at(-1), "slack-app");
        if (change === "unchanged") {
          assert.equal(made.secrets.get(COPY), provider.accessToken);
          provider.expireAccessToken();
          const before = provider.refreshes;
          yield* checkAccountLive.handler({
            account: "work",
            service: "slack",
          });
          yield* syncDeclared();
          assert.equal(provider.refreshes, before + 1);
          assert.equal(provider.clientIds.at(-1), "slack-app");
          assert.equal(made.secrets.get(COPY), provider.accessToken);
          assert.equal((yield* rowOf)?.review_accounts, undefined);
          return;
        }
        assert.equal(made.secrets.has(COPY), false);
        yield* syncDeclared();
        assert.equal(made.secrets.has(COPY), false);
        assert.equal((yield* answer(pending.offer)).status_code, 400);
        const page = yield* ask("work");
        if (change === "omitted") {
          assert.equal(page.status_code, 400);
          assert.match(page.body, /Sign in again/u);
          assert.equal(page.offer, "");
          yield* signInOnPage("work");
        } else {
          assert.equal(page.status_code, 200);
          assert.match(page.body, /extra:read/u);
        }
        assert.equal(made.secrets.has(COPY), false);
        assert.equal((yield* allow("work")).status_code, 200);
        assert.equal(made.secrets.get(COPY), provider.accessToken);
      }).pipe(under(entry))
    );
    assert.ok(Exit.isSuccess(result), String(result));
  }
);
