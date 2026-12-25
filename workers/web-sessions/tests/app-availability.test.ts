import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  check,
  CONTRACT,
  json,
  listAccounts,
  register,
  signIn,
} from "../src/contracts.ts";
import { saveAccount } from "../src/records.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness, missing, until } from "./harness.ts";

const app = "https://app.example.com";
const login = "https://login.example.com";
const who = { account: "personal", site: "stand-in" };
const connected = { ...who, state: "connected" as const };
const key = "stand-in/personal";
const site = {
  contract: CONTRACT,
  id: who.site,
  name: "Shop",
  origins: [app],
  apis: [{ origin: login, cookie_path: "/api/config" }],
  endpoints: [{ method: "GET", path: "/orders" }],
  pages: [],
  transport: "page",
  signed_in: { endpoint: "/check" },
} as const;
const marked = { ...site.signed_in, signed_out: "button.login" };
const saved = {
  cookies: [],
  storage: { [app]: {} },
  session_storage: { [app]: {} },
  saved_at: "",
};

const revisit = async (
  operation: "check" | "orders",
  scenario: "silent" | "lost" | "opaque" | "marked" | "ordinary"
) => {
  let orders = 0;
  let checks = 0;
  let looks = 0;
  const browser = fakeBrowser({
    beforeProbe: async (url) => {
      await Promise.resolve();
      if (operation === "orders" && browser.opened.count === 1) {
        return;
      }
      if (scenario === "ordinary" || scenario === "marked") {
        return;
      }
      looks += 1;
      if (scenario === "opaque") {
        return "about:blank";
      }
      if (scenario === "lost" && looks === 1 && url.origin === app) {
        return `${login}/waiting`;
      }
      throw new Error("tab stopped answering");
    },
    send: async (url) => {
      await Promise.resolve();
      if (url.pathname === "/orders") {
        orders += 1;
        return Response.json({}, { status: 401 });
      }
      if (url.pathname === "/check") {
        checks += 1;
        return Response.json({});
      }
      return new Response("App");
    },
  });
  const h = harness({ browser, testClock: true });
  const result = await h.run(
    Effect.gen(function* exercise() {
      yield* call(
        register,
        scenario === "marked" ? { ...site, signed_in: marked } : site
      );
      h.kept.set(key, saved);
      yield* saveAccount(connected);
      const action =
        operation === "check"
          ? call(check, who).pipe(Effect.asVoid)
          : call(json, { ...who, method: "GET", path: "/orders" }).pipe(
              Effect.asVoid
            );
      const task = yield* Effect.forkChild(Effect.result(action));
      yield* until(
        "the check",
        TestClock.adjust(250).pipe(Effect.map(() => task.pollUnsafe())),
        (exit) => exit !== undefined
      );
      const outcome = yield* Fiber.join(task);
      const { accounts } = yield* call(listAccounts, {});
      return { account: accounts[0], outcome };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return { ...result.success, orders, checks, looks, stored: h.kept.get(key) };
};

for (const operation of ["check", "orders"] as const) {
  for (const scenario of ["silent", "lost", "opaque"] as const) {
    test(`${operation} cannot infer sign-out from the browser (${scenario})`, async () => {
      const r = await revisit(operation, scenario);
      assert.deepEqual(
        operation === "check" ? missing(r.account) : r.account,
        connected
      );
      assert.ok(r.looks > 2);
      assert.equal(r.stored, saved);
      assert.equal(r.checks, 0);
      assert.equal(r.orders, operation === "orders" ? 1 : 0);
      assert.ok(r.outcome._tag === "Failure");
      assert.equal(r.outcome.failure._tag, "SiteUnavailable");
    });
  }
}

for (const scenario of ["marked", "ordinary"] as const) {
  test(`a repeated GET refused just after a successful check on the ${scenario} site`, async () => {
    const r = await revisit("orders", scenario);
    assert.equal(r.orders, 2);
    assert.equal(r.checks, 1);
    assert.ok(r.outcome._tag === "Failure");
    if (scenario === "marked") {
      assert.equal(r.outcome.failure._tag, "SiteUnavailable");
      assert.equal(r.account?.state, "connected");
    } else {
      assert.equal(r.outcome.failure._tag, "NeedsPerson");
      assert.equal(r.account?.why, "signed_out");
    }
  });
}

const expires = 1_950_000_000;
const token = `header.${Buffer.from(JSON.stringify({ exp: expires })).toString("base64url")}.signature`;
const byPerson = async (answers: readonly number[], delay = 0) => {
  let looks = 0;
  const checks: (string | null)[] = [];
  const browser = fakeBrowser({
    beforeProbe: async (url, tab): Promise<undefined> => {
      if (url.origin === app) {
        looks += 1;
        if (looks === delay) {
          await Effect.runPromise(tab.setStorage("local", { token }, app));
        }
      }
    },
    send: async (url, init) => {
      await Promise.resolve();
      if (url.pathname === "/check") {
        const header = new Headers(init.headers).get("authorization");
        const status = header === token ? (answers[checks.length] ?? 200) : 401;
        checks.push(header);
        if (status === 0) {
          throw new Error("no reply");
        }
        return Response.json({}, { status });
      }
      if (url.origin === login) {
        return new Response("Login", {
          headers: { "set-cookie": "login=remembered; Path=/api" },
        });
      }
      return new Response("App");
    },
  });
  browser.person = async (tab) => {
    await Effect.runPromise(tab.go(`${login}/api/login`));
    await Effect.runPromise(tab.go(`${app}/callback`));
    if (delay === 0) {
      await Effect.runPromise(tab.setStorage("local", { token }, app));
    }
    return true;
  };
  const h = harness({ browser, testClock: true });
  const result = await h.run(
    Effect.gen(function* sign() {
      yield* call(register, {
        ...site,
        signed_in: marked,
        apis: [
          ...site.apis,
          {
            origin: app,
            auth: [{ origin: app, header: "authorization", storage: "token" }],
          },
        ],
      });
      yield* call(signIn, who);
      const event = yield* until(
        "the person's sign-in",
        TestClock.adjust(250).pipe(
          Effect.map(() =>
            h.events.find((e) => e.action === `${signIn.id}#person`)
          )
        ),
        (e) => e !== undefined
      );
      const { accounts } = yield* call(listAccounts, {});
      return { account: accounts[0], event };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return {
    ...result.success,
    checks,
    kept: h.unconfirmed.get(key),
    stored: h.kept.get(key),
  };
};

for (const delay of [0, 14]) {
  test(`a person's first sign-in saves the login cookie and token after ${delay} probes`, async () => {
    const r = await byPerson([200], delay);
    assert.equal(r.account?.state, "connected");
    assert.equal(r.stored?.storage[app]?.token, token);
    assert.equal(
      r.stored?.cookies.find((c) => c.name === "login")?.value,
      "remembered"
    );
    assert.deepEqual(r.checks, [token]);
    assert.partialDeepStrictEqual(r.event, {
      web: {
        cookie_counts: [{ host: "login.example.com", count: 1 }],
        fresh_until: new Date(expires * 1000).toISOString(),
      },
    });
  });
}

for (const status of [503, 429, 0]) {
  test(`a person's sign-in retries a temporary ${status} once with the same token`, async () => {
    const r = await byPerson([status, 200]);
    assert.deepEqual(r.checks, [token, token]);
    assert.equal(r.account?.state, "connected");
    assert.equal(r.stored?.storage[app]?.token, token);
  });
}

test("a person's sign-in is kept as not confirmed after two 503s", async () => {
  const r = await byPerson([503, 503]);
  assert.deepEqual(r.checks, [token, token]);
  assert.equal(r.account?.why, "not_confirmed");
  assert.equal(r.stored, undefined);
  assert.equal(r.kept?.session.storage[app]?.token, token);
  assert.equal(
    r.kept.session.cookies.find((c) => c.name === "login")?.value,
    "remembered"
  );
});
