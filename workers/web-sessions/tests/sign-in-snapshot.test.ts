import assert from "node:assert/strict";

import { Effect, Fiber, Predicate } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { check, listAccounts, register, signIn } from "../src/contracts.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness, sweepNow, until } from "./harness.ts";

const origin = "https://app.example.com";
const other = "https://login.example.com";
const who = { account: "personal", site: "stand-in" };
const login = { username: "secret://SHOP_USER", password: "secret://SHOP_PW" };
const vault = { SHOP_USER: "user", SHOP_PW: "password" };
const form =
  '<form method="post" action="/submit"><input id="email" name="email"><input id="pw" name="pw" type="password"><button type="submit">Go</button></form>';
const site = {
  id: who.site,
  name: "Shop",
  origins: [origin, other],
  endpoints: [],
  pages: ["/"],
  sign_in: {
    path: "/login",
    username: "#email",
    password: "#pw",
    submit: "button[type=submit]",
  },
  signed_in: { path: "/", css: "main" },
  apis: [
    {
      auth: [{ header: "authorization", origin, storage: "access_token" }],
      origin,
    },
  ],
};

const token = (exp: number) => {
  const data = JSON.stringify({ exp, sub: "private-claim" });
  return `private-header.${Buffer.from(data).toString("base64url")}.private-tail`;
};
const expires = 1_950_000_000;
const expiry = new Date(expires * 1000).toISOString();

const sign = async (
  method: "person" | "vault",
  moves: number,
  /** The store fails this many writes, and as many reads once the person pressed Continue, and the app holds still for this many looks. */
  { broken = 0, still = 0 }: { broken?: number; still?: number } = {}
) => {
  let snapshots = 0;
  let issued = token(expires);
  const eventsOf = method === "person" ? `${signIn.id}#person` : signIn.id;
  const browser = fakeBrowser({
    beforeStorage: (area, url) => {
      if (area !== "session" || url.origin !== origin) {
        return;
      }
      snapshots += 1;
      return snapshots > still && snapshots <= still + moves
        ? `${other}/moving`
        : undefined;
    },
    send: async (url) => {
      await Promise.resolve();
      if (url.origin !== origin) {
        return new Response("Elsewhere");
      }
      return new Response(
        url.pathname === "/login"
          ? form
          : `<main>Member</main><script>localStorage.setItem("access_token", "${issued}")</script>`
      );
    },
  });
  // Presses Continue, and does nothing more when the tab asks a second time.
  let asked = 0;
  browser.person = async (tab) => {
    asked += 1;
    if (still > 0) {
      await Effect.runPromise(tab.go(`${origin}/`));
    }
    return await Promise.resolve(asked === 1);
  };
  let left = broken;
  let unread = broken;
  const h = harness({
    browser,
    settings: { pace_ms: 250 },
    testClock: true,
    vault,
    reads: {
      get failing() {
        const failing = asked > 0 && unread > 0;
        unread -= failing ? 1 : 0;
        return failing;
      },
    },
    writes: {
      get failing() {
        left -= 1;
        return left >= 0;
      },
    },
  });
  const result = await h.run(
    Effect.gen(function* signInAndCheck() {
      yield* call(register, site);
      const start = yield* Effect.forkChild(
        Effect.result(
          call(signIn, method === "person" ? who : { ...who, login })
        )
      );
      yield* until(
        "the sign-in event",
        TestClock.adjust(250).pipe(
          Effect.map(() => h.events.find((e) => e.action === eventsOf))
        ),
        (event) => event !== undefined
      );
      const attempt = yield* Fiber.join(start);
      const { accounts } = yield* call(listAccounts, {});
      const saved = h.kept.get("stand-in/personal");
      if (moves === 0) {
        issued = token(expires + 60);
        const checking = yield* Effect.forkChild(call(check, who));
        yield* until(
          "the check",
          TestClock.adjust(250).pipe(Effect.map(() => checking.pollUnsafe())),
          (exit) => exit !== undefined
        );
        yield* Fiber.join(checking);
        yield* TestClock.adjust("13 hours");
        const sweep = yield* Effect.forkChild(call(sweepNow, {}));
        yield* until(
          "the sweep",
          TestClock.adjust(250).pipe(Effect.map(() => sweep.pollUnsafe())),
          (exit) => exit !== undefined
        );
        yield* Fiber.join(sweep);
      }
      return { account: accounts[0], attempt, saved };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return {
    ...result.success,
    events: h.events,
    event: h.events.find((e) => e.action === eventsOf),
    asked,
    kept: h.unconfirmed.get("stand-in/personal"),
    snapshots,
  };
};

test("a confirmed sign-in whose page moved before it was saved is kept", async () => {
  const { account, kept, saved } = await sign("person", 100, { still: 1 });
  assert.equal(account?.why, "not_confirmed");
  assert.equal(saved, undefined);
  assert.equal(kept?.session.storage[origin]?.access_token, token(expires));
});

test("a confirmed sign-in is saved by a store that fails once", async () => {
  const { account, saved } = await sign("person", 0, { broken: 1 });
  assert.equal(account?.state, "connected");
  assert.equal(saved?.storage[origin]?.access_token, token(expires));
});

for (const method of ["person", "vault"] as const) {
  test(`${method} sign-in repeats a snapshot that moved once`, async () => {
    const { account, saved, snapshots } = await sign(method, 1);
    assert.equal(account?.state, "connected");
    assert.equal(saved?.storage[origin]?.access_token, token(expires));
    assert.equal(snapshots, 2);
  });

  test(`${method} sign-in cannot save a moving app as connected`, async () => {
    const { account, asked, kept, saved, snapshots } = await sign(method, 100);
    assert.equal(account?.state, "needs_person");
    assert.equal(account.why, "sign_in_unavailable");
    assert.equal(saved, undefined);
    assert.equal(kept, undefined);
    // Nothing was read whole: the person is asked for Continue once more.
    assert.equal(asked, method === "person" ? 2 : 0);
    assert.ok(snapshots > 1 && snapshots < (method === "person" ? 40 : 5));
  });

  test(`${method} sign-in and later checks report only the saved expiry`, async () => {
    const { event, events } = await sign(method, 0);
    assert.partialDeepStrictEqual(event, { web: { fresh_until: expiry } });
    const renewed = new Date((expires + 60) * 1000).toISOString();
    const checked = events.find((e) => e.action === check.id);
    assert.partialDeepStrictEqual(checked, { web: { fresh_until: renewed } });
    const swept = events.find((e) => e.action === sweepNow.id);
    assert.ok(Predicate.hasProperty(swept?.web, "fresh_until_by_account"));
    assert.deepEqual(swept.web.fresh_until_by_account, [
      { ...who, fresh_until: renewed },
    ]);
    const visible = JSON.stringify(events);
    assert.doesNotMatch(visible, /private-header|private-tail|private-claim/u);
    for (const value of [token(expires), token(expires + 60)]) {
      assert.ok(!visible.includes(value.split(".")[1] ?? ""));
    }
  });
}

test("a sign-in checked on www saves the stores under www after an apex redirect", async () => {
  const apex = "https://example.com";
  const www = "https://www.example.com";
  const browser = fakeBrowser({
    send: async (url) =>
      await Promise.resolve(
        url.origin === apex
          ? Response.redirect(`${www}/`)
          : new Response(
              '<main>Member</main><script>localStorage.setItem("page", "member");sessionStorage.setItem("tab", "here")</script>'
            )
      ),
  });
  browser.person = async () => await Promise.resolve(true);
  const h = harness({ browser, settings: { pace_ms: 250 }, testClock: true });
  const result = await h.run(
    Effect.gen(function* signInOnWww() {
      yield* call(register, {
        id: who.site,
        name: "Shop",
        origins: [apex, www],
        endpoints: [],
        pages: ["/"],
        signed_in: { path: "/", css: "main" },
      });
      const start = yield* Effect.forkChild(call(signIn, who));
      yield* until(
        "the sign-in event",
        TestClock.adjust(250).pipe(
          Effect.map(() =>
            h.events.find((e) => e.action === `${signIn.id}#person`)
          )
        ),
        (event) => event !== undefined
      );
      yield* Fiber.join(start);
      return yield* call(listAccounts, {});
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.accounts[0]?.state, "connected");
  const saved = h.kept.get("stand-in/personal");
  assert.deepEqual(saved?.storage, { [www]: { page: "member" } });
  assert.deepEqual(saved?.session_storage, { [www]: { tab: "here" } });
});
