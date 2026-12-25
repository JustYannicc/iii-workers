import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import {
  check,
  continueSignIn,
  listAccounts,
  register,
  signIn,
} from "../src/contracts.ts";
import { findAccount, saveAccount } from "../src/records.ts";
import { hostsOf } from "../src/rules.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness, missing, until } from "./harness.ts";
import { describeStandIn } from "./stand-in/site.ts";

const who = { site: "stand-in", account: "personal" };
const site = describeStandIn("https://shop.example.com");
const member = '<main data-user="personal">Account</main>';
const visitor = 'Visitor <form><input id="pw" type="password"></form>';
const list = call(listAccounts, {});
const connected = {
  ...who,
  state: "connected" as const,
  checked_at: "2026-01-01T00:00:00Z",
  // A sign-in that cannot renew itself still ends when another one is given up.
  ends_at: "2033-05-18T03:33:20.000Z",
};

for (const confirmed of [true, false]) {
  test(`a retry ending with Continue=${confirmed} reports its own failure and keeps the last check`, async () => {
    let response = member;
    const browser = fakeBrowser({
      send: async () => await Promise.resolve(new Response(response)),
    });
    const finish = Promise.withResolvers<boolean>();
    // Nobody is signed in when Continue is pressed: the tab asks again, and they give up.
    let asked = 0;
    browser.person = async () => {
      asked += 1;
      return asked === 1 ? await finish.promise : false;
    };
    const h = harness({ browser });
    const saved = {
      cookies: [],
      hosts: [...hostsOf(site)],
      saved_at: connected.checked_at,
      storage: {},
    };
    h.kept.set("stand-in/personal", saved);
    const result = await h.run(
      Effect.gen(function* retry() {
        yield* call(register, site);
        yield* saveAccount(connected);
        const started = yield* call(signIn, { ...who, again: true });
        const during = yield* call(check, who);
        const live = yield* call(listAccounts, { include_active: true });
        assert.equal(live.accounts[0]?.active_sign_in, started.sign_in_id);
        const row = yield* findAccount(who.site, who.account);
        assert.ok(row._tag === "Some");
        assert.equal(row.value.attempt, started.sign_in_id);
        response = visitor;
        finish.resolve(confirmed);
        const after = yield* until(
          "the retry result",
          list,
          (out) => out.accounts[0]?.sign_ins?.length === 1
        );
        const idle = yield* call(listAccounts, { include_active: true });
        assert.equal(idle.accounts[0]?.active_sign_in, null);
        const kept = structuredClone(h.kept.get("stand-in/personal"));
        const checked = yield* call(check, who);
        return { after, during, checked, started, kept };
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    const { after, during, checked, started } = result.success;
    assert.equal(during.state, "signing_in");
    assert.deepEqual(after.accounts, [
      {
        ...connected,
        sign_ins: [
          {
            id: started.sign_in_id,
            state: "needs_person",
            why: "sign_in_incomplete",
          },
        ],
      },
    ]);
    assert.equal(checked.state, "needs_person");
    assert.equal(checked.why, "signed_out");
    assert.deepEqual(result.success.kept, saved);
  });
}

test("after restart a pending reconnect has no Continue and a real check can still sign it out", async () => {
  const h = harness({
    browser: fakeBrowser({
      send: async () => await Promise.resolve(new Response(visitor)),
    }),
  });
  h.kept.set("stand-in/personal", {
    cookies: [],
    hosts: [...hostsOf(site)],
    saved_at: connected.checked_at,
    storage: {},
  });
  const result = await h.run(
    Effect.gen(function* restart() {
      yield* call(register, site);
      yield* saveAccount({ ...connected, attempt: "old-worker" });
      const before = yield* list;
      const continued = yield* call(continueSignIn, who);
      const checked = yield* call(check, who);
      return { before, continued, checked };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before.accounts, [
    {
      ...connected,
      sign_ins: [
        { id: "old-worker", state: "needs_person", why: "sign_in_incomplete" },
      ],
    },
  ]);
  assert.equal(result.success.continued.continued, false);
  assert.equal(result.success.checked.state, "needs_person");
  assert.equal(result.success.checked.why, "signed_out");
});

test("a failed second reconnect cannot replace the first tab's result", async () => {
  const browser = fakeBrowser({
    send: async () => await Promise.resolve(new Response(visitor)),
  });
  const first = Promise.withResolvers<boolean>();
  const waiting = Promise.withResolvers<true>();
  browser.person = async () => {
    if (browser.opened.count === 1) {
      waiting.resolve(true);
      return await first.promise;
    }
    return false;
  };
  const result = await harness({ browser }).run(
    Effect.gen(function* overlap() {
      yield* call(register, site);
      yield* saveAccount(connected);
      const a = yield* call(signIn, { ...who, again: true });
      yield* Effect.promise(async () => await waiting.promise);
      const b = yield* call(signIn, { ...who, again: true });
      first.resolve(false);
      const end = yield* until(
        "both retry results",
        list,
        (out) => out.accounts[0]?.sign_ins?.length === 2
      );
      return { a, b, end };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { a, b, end } = result.success;
  assert.deepEqual(end.accounts, [
    {
      ...connected,
      sign_ins: [
        { id: a.sign_in_id, state: "needs_person", why: "sign_in_incomplete" },
        { id: b.sign_in_id, state: "needs_person", why: "sign_in_incomplete" },
      ],
    },
  ]);
});

test("an unavailable check after a failed retry leaves the last verified status alone", async () => {
  const reads = { failing: false };
  const browser = fakeBrowser({
    send: async () => await Promise.resolve(new Response(visitor)),
  });
  browser.person = async () => await Promise.resolve(false);
  const h = harness({ browser, reads });
  const result = await h.run(
    Effect.gen(function* unavailable() {
      yield* call(register, site);
      yield* saveAccount(connected);
      yield* call(signIn, { ...who, again: true });
      const after = yield* until(
        "a failed retry",
        list,
        (out) => out.accounts[0]?.sign_ins?.length === 1
      );
      reads.failing = true;
      const failure = yield* Effect.flip(call(check, who));
      return { after, failure: failure._tag, listed: yield* list };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.failure, "SiteUnavailable");
  assert.equal(result.success.after.accounts[0]?.state, "connected");
  assert.deepEqual(
    result.success.listed.accounts.map(missing),
    result.success.after.accounts
  );
});

test("the previous keeper's interrupted tab stays unavailable until a check verifies the saved session", async () => {
  const h = harness({
    browser: fakeBrowser({
      send: async () => await Promise.resolve(new Response(member)),
    }),
  });
  h.kept.set("stand-in/personal", {
    cookies: [],
    hosts: [...hostsOf(site)],
    saved_at: connected.checked_at,
    storage: {},
  });
  const result = await h.run(
    Effect.gen(function* upgrade() {
      yield* call(register, site);
      yield* call(stateSet, {
        key: "stand-in/personal",
        scope: "web-sessions.accounts",
        value: {
          ...who,
          checked_at: connected.checked_at,
          state: "signing_in",
          fix: "Sign-in in progress. Reference old-tab",
        },
      });
      const before = yield* call(listAccounts, { include_active: true });
      const checked = yield* call(check, who);
      return { before, checked };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before.accounts, [
    {
      ...who,
      active_sign_in: null,
      checked_at: connected.checked_at,
      state: "signing_in",
    },
  ]);
  assert.equal(result.success.checked.state, "connected");
});
