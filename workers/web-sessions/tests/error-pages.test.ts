// A site that answers with an error page after a login from the vault: the login is typed once, and
// the account needs its person, instead of staying connected while every check types it again.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { check, listAccounts, register, signIn } from "../src/contracts.ts";
import { loginAllowed } from "../src/logins.ts";
import { saveAccount } from "../src/records.ts";
import { hostsOf } from "../src/rules.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness } from "./harness.ts";
import { describeStandIn } from "./stand-in/site.ts";

const who = { account: "personal", site: "stand-in" };
const described = describeStandIn("https://shop.example.com");
// This shop asks for everything on one page.
const { next: _next, ...form } = described.sign_in;
const site = { ...described, sign_in: form };
const login = { password: "secret://SHOP_PW", username: "secret://SHOP_USER" };
const FORM = `<form method="post" action="/login">
  <input id="email" name="email"><input id="pw" name="pw" type="password">
  <button type="submit">Log in</button></form>`;

/** A shop that signed the account out, and answers its page with 503 once somebody logged in. */
const shop = () => {
  let logins = 0;
  const browser = fakeBrowser({
    send: async (url, init) => {
      await Promise.resolve();
      if (url.pathname === "/login" && init.method === "POST") {
        logins += 1;
        return new Response("<main>Welcome</main>");
      }
      if (url.pathname === "/login") {
        return new Response(FORM);
      }
      return url.pathname === "/account" && logins > 0
        ? new Response("<main>Later</main>", { status: 503 })
        : new Response("<main>Shop</main>");
    },
  });
  const h = harness({
    browser,
    vault: { SHOP_PW: "pw", SHOP_USER: "ada@example.com" },
  });
  return { h, logins: () => logins };
};

test("an error page after a login from the vault needs the person, and the login is typed once", async () => {
  const { h, logins } = shop();
  h.kept.set("stand-in/personal", {
    cookies: [{ name: "sid", value: "s-1" }],
    hosts: [...hostsOf(site)],
    saved_at: "2026-01-01T00:00:00.000Z",
    storage: {},
  });
  const result = await h.run(
    Effect.gen(function* checking() {
      yield* call(register, site);
      yield* loginAllowed(site, who.account, login, true);
      yield* saveAccount({
        ...who,
        checked_at: "2026-01-01T00:00:00.000Z",
        login,
        state: "connected",
      });
      yield* Effect.result(call(check, who));
      const { accounts } = yield* call(listAccounts, {});
      return accounts[0];
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(logins(), 1);
  assert.equal(result.success?.state, "needs_person");
  assert.equal(result.success.why, "sign_in_failed");
  assert.equal(result.success.check_missed, undefined);
});

test("a sign-in with a login that ends on an error page goes on in the person's tab", async () => {
  const { h, logins } = shop();
  const result = await h.run(
    Effect.gen(function* signing() {
      yield* call(register, site);
      return yield* call(signIn, { ...who, login });
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(logins(), 1);
  assert.equal(result.success.state, "signing_in");
});
