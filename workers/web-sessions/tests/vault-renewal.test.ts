import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  check,
  listAccounts,
  register,
  run,
  signIn,
} from "../src/contracts.ts";
import { Pace } from "../src/pace.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness } from "./harness.ts";
import { describeStandIn } from "./stand-in/site.ts";

const who = { site: "stand-in", account: "personal" };
const site = describeStandIn("https://shop.example.com");
const login = { username: "secret://SHOP_USER", password: "secret://SHOP_PW" };
const vault = { SHOP_USER: "user", SHOP_PW: "password" };
const form =
  '<form method="post" action="/submit"><input id="email" name="email"><input id="pw" name="pw" type="password"><button type="submit">Go</button></form>';
const success = '<main data-user="personal">Account</main>';

for (const problem of ["BrowserFailed", "TooFast"]) {
  test(`a vault sign-in ends with a reason after ${problem}`, async () => {
    const browser = fakeBrowser({
      send: async () => await Promise.reject(new Error("browser offline")),
    });
    const h = harness({ browser, vault });
    const result = await h.run(
      Effect.gen(function* failure() {
        yield* call(register, site);
        if (problem === "TooFast") {
          yield* (yield* Pace).turn(who.site, who.account, 60_000, 0);
        }
        const attempt = yield* Effect.result(call(signIn, { ...who, login }));
        return { attempt, after: yield* call(listAccounts, {}) };
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    const { attempt, after } = result.success;
    assert.ok(attempt._tag === "Failure");
    assert.equal(
      attempt.failure._tag,
      problem === "TooFast" ? "TooFast" : "SiteUnavailable"
    );
    assert.equal(after.accounts[0]?.state, "needs_person");
    assert.equal(after.accounts[0]?.why, "sign_in_unavailable");
    assert.doesNotMatch(JSON.stringify(after), /browser offline/u);
  });
}

test("a background vault renewal cannot replace a later sign-in", async () => {
  const checking = Promise.withResolvers<true>();
  const release = Promise.withResolvers<true>();
  let checks = 0;
  const browser = fakeBrowser({
    send: async (url) => {
      if (url.pathname === "/login") {
        return new Response(form);
      }
      if (url.pathname === "/account") {
        checks += 1;
        if (checks === 2) {
          return new Response("Signed out");
        }
        if (checks === 3) {
          checking.resolve(true);
          await release.promise;
          return new Response(
            `${success}<script>localStorage.setItem("source", "old");</script>`
          );
        }
      }
      return new Response(success);
    },
  });
  const h = harness({ browser, vault });
  const result = await h.run(
    Effect.gen(function* renew() {
      yield* call(register, site);
      yield* call(signIn, { ...who, login });
      const old = yield* Effect.forkChild(Effect.result(call(check, who)));
      yield* Effect.promise(async () => await checking.promise);
      yield* call(signIn, { ...who, again: true });
      const before = yield* call(listAccounts, {});
      const saved = h.kept.get("stand-in/personal");
      release.resolve(true);
      yield* Fiber.join(old);
      return { before, saved, after: yield* call(listAccounts, {}) };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(checks, 4);
  assert.ok(result.success.saved);
  assert.deepEqual(h.kept.get("stand-in/personal"), result.success.saved);
  assert.deepEqual(result.success.after, result.success.before);
});

for (const anotherRenewal of [false, true]) {
  const expected = anotherRenewal
    ? "a check that signs in again supersedes a call's renewal"
    : "a routine check during a call's renewal leaves it able to finish";
  test(expected, async () => {
    const renewing = Promise.withResolvers<true>();
    const resume = Promise.withResolvers<true>();
    let carts = 0;
    let checks = 0;
    const browser = fakeBrowser({
      send: async (url) => {
        if (url.pathname === "/login") {
          return new Response(form);
        }
        if (url.pathname === "/cart") {
          carts += 1;
          return new Response(carts === 1 ? form : success);
        }
        if (url.pathname === "/account") {
          checks += 1;
          if (checks === 2) {
            renewing.resolve(true);
            await resume.promise;
            return new Response(
              `${success}<script>localStorage.setItem("source", "renewed");</script>`
            );
          }
          if (checks === 3 && anotherRenewal) {
            return new Response("Signed out");
          }
        }
        return new Response(success);
      },
    });
    const h = harness({ browser, vault });
    const result = await h.run(
      Effect.gen(function* overlap() {
        yield* call(register, site);
        yield* call(signIn, { ...who, login });
        const before = yield* call(listAccounts, {});
        const cart = yield* Effect.forkChild(
          Effect.result(
            call(run, {
              ...who,
              intent: "read",
              steps: [{ do: "go" as const, path: "/cart" }],
            })
          )
        );
        yield* Effect.promise(async () => await renewing.promise);
        const checked = yield* call(check, who);
        const saved = h.kept.get("stand-in/personal");
        resume.resolve(true);
        const outcome = yield* Fiber.join(cart);
        return {
          before,
          checked,
          saved,
          cart: outcome,
          after: yield* call(listAccounts, {}),
        };
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    const { before, checked, cart } = result.success;
    assert.equal(checked.state, "connected");
    assert.notEqual(checked.checked_at, before.accounts[0]?.checked_at);
    if (anotherRenewal) {
      assert.ok(cart._tag === "Failure");
      assert.equal(cart.failure._tag, "SiteUnavailable");
      assert.equal(carts, 1);
      assert.deepEqual(h.kept.get("stand-in/personal"), result.success.saved);
      return;
    }
    assert.ok(cart._tag === "Success", JSON.stringify(cart));
    assert.equal(carts, 2);
    const [current] = result.success.after.accounts;
    assert.equal(current?.state, "connected");
    assert.ok(
      current.checked_at !== undefined && checked.checked_at !== undefined
    );
    assert.ok(current.checked_at >= checked.checked_at);
    assert.equal(
      h.kept.get("stand-in/personal")?.storage["https://shop.example.com"]
        ?.source,
      "renewed"
    );
  });
}

test("a call signed out again after its own renewal leaves the account needing its person", async () => {
  let carts = 0;
  const browser = fakeBrowser({
    send: async (url) => {
      await Promise.resolve();
      if (url.pathname === "/login") {
        return new Response(form);
      }
      if (url.pathname === "/cart") {
        carts += 1;
        return new Response(form);
      }
      return new Response(success);
    },
  });
  const h = harness({ browser, vault });
  const result = await h.run(
    Effect.gen(function* renewThenRefused() {
      yield* call(register, site);
      yield* call(signIn, { ...who, login });
      const cart = yield* Effect.result(
        call(run, {
          ...who,
          intent: "read",
          steps: [{ do: "go" as const, path: "/cart" }],
        })
      );
      return { cart, after: yield* call(listAccounts, {}) };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(carts, 2, "tried once, renewed, tried again");
  assert.ok(result.success.cart._tag === "Failure");
  assert.equal(result.success.cart.failure._tag, "NeedsPerson");
  assert.equal(result.success.after.accounts[0]?.state, "needs_person");
  assert.equal(result.success.after.accounts[0]?.why, "signed_out");
});

test("a vault outage during Reconnect leaves the successful account check and session intact", async () => {
  let offline = false;
  const browser = fakeBrowser({
    send: async (url) => {
      if (offline) {
        throw new Error("browser offline");
      }
      return await Promise.resolve(
        new Response(url.pathname === "/login" ? form : success)
      );
    },
  });
  const h = harness({ browser, vault });
  const result = await h.run(
    Effect.gen(function* retry() {
      yield* call(register, site);
      yield* call(signIn, { ...who, login });
      const before = yield* call(listAccounts, {});
      const saved = structuredClone(h.kept.get("stand-in/personal"));
      offline = true;
      const failure = yield* Effect.flip(call(signIn, { ...who, again: true }));
      return {
        before,
        saved,
        failure: failure._tag,
        after: yield* call(listAccounts, {}),
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.before.accounts[0]?.state, "connected");
  assert.ok(result.success.saved);
  assert.equal(result.success.failure, "SiteUnavailable");
  assert.deepEqual(result.success.after, result.success.before);
  assert.deepEqual(h.kept.get("stand-in/personal"), result.success.saved);
});
