import assert from "node:assert/strict";

import { Clock, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  check,
  CONTRACT,
  json,
  listAccounts,
  register,
} from "../src/contracts.ts";
import { saveAccount } from "../src/records.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness, missing, sweepNow, until } from "./harness.ts";

const app = "https://app.example.com";
const login = "https://login.example.com";
const who = { account: "personal", site: "stand-in" };
const connected = { ...who, state: "connected" as const };
const key = "stand-in/personal";
const old = "refused-credential";
const fresh = "renewed-credential";
const description = {
  contract: CONTRACT,
  id: who.site,
  name: "Members",
  origins: [app],
  apis: [
    {
      origin: app,
      auth: [{ origin: app, header: "authorization", storage: "token" }],
    },
    { origin: login },
  ],
  pages: [],
  endpoints: [{ method: "GET", path: "/profile" }],
  transport: "page",
  signed_in: { endpoint: "/check", signed_out: "button.login" },
} as const;
const saved = {
  cookies: [],
  hosts: [app, login],
  storage: { [app]: { token: old, theme: "dark" } },
  session_storage: { [app]: { token: "unrelated" } },
  saved_at: "",
};

type Operation = "check" | "member" | "sweep";
type Scenario =
  | "grace"
  | "exchange"
  | "refused"
  | "closed"
  | "waiting"
  | "moving"
  | "once"
  | "choices"
  | "legacy"
  | "no-reply"
  | "outage"
  | "busy"
  | "second-outage"
  | "slow-check"
  | "four";

const run = async (scenario: Scenario, operation: Operation, pace = 250) => {
  let homes = 0;
  let restoring = true;
  let written = false;
  let removed = false;
  let polls = 0;
  let moves = 0;
  let checked = false;
  const checks: (string | null)[] = [];
  const reads: (string | null)[] = [];
  const slow = Promise.withResolvers<Response>();
  // A member GET first uses its own tab. Only the next tab checks the account.
  const checking = () =>
    browser.opened.count === (operation === "member" ? 2 : 1);
  const showChoice = (url: URL) =>
    scenario === "four" && (homes === 1 || homes === 3) && url.pathname === "/";
  const browser = fakeBrowser({
    beforeStorage: (area, url) => {
      if (!checking() || !checked || area !== "session" || url.origin !== app) {
        return;
      }
      moves += 1;
      if (scenario === "four") {
        return `${login}/moving`;
      }
      return scenario === "moving" || (scenario === "once" && moves === 1)
        ? `${login}/moving`
        : undefined;
    },
    beforeProbe: async (url, tab) => {
      if (
        !checking() ||
        url.origin !== app ||
        url.pathname === "/robots.txt" ||
        checked
      ) {
        return;
      }
      const local = await Effect.runPromise(tab.storage("local", app));
      if (local?.theme !== "dark") {
        return;
      }
      if (showChoice(url)) {
        return `${login}/choice`;
      }
      if (local.token === old) {
        if (scenario === "moving" || scenario === "once") {
          await Effect.runPromise(
            tab.setStorage("local", { token: fresh }, app)
          );
          return;
        }
        // The app still considers this token usable for ten minutes. Or it has
        // returned to its callback and the exchange has not finished yet.
        if (scenario === "exchange" && url.pathname === "/") {
          return `${app}/callback`;
        }
        return;
      }
      if (local.token !== undefined) {
        return;
      }
      removed = true;
      if (scenario === "closed") {
        browser.tabs.delete(tab.id);
        return;
      }
      if (scenario === "waiting") {
        return;
      }
      if (scenario === "choices") {
        return `${login}/choice`;
      }
      polls += 1;
      if (polls === 15) {
        written = await Effect.runPromise(
          tab.setStorage("local", { token: fresh }, app)
        );
      }
      return url.pathname === "/" ? `${login}/return` : undefined;
    },
    send: async (url, init) => {
      await Promise.resolve();
      const header = new Headers(init.headers).get("authorization");
      if (url.pathname === "/profile") {
        reads.push(header);
        return Response.json(
          { member: 42 },
          { status: header === fresh ? 200 : 401 }
        );
      }
      if (url.pathname === "/check") {
        checks.push(header);
        if (scenario === "no-reply") {
          throw new Error("the request timed out");
        }
        if (scenario === "outage" || scenario === "busy") {
          return Response.json({}, { status: scenario === "busy" ? 429 : 503 });
        }
        if (scenario === "second-outage" && header === fresh) {
          return Response.json({}, { status: 503 });
        }
        if (scenario === "slow-check" && header === fresh) {
          return await slow.promise;
        }
        checked = header === fresh && scenario !== "refused";
        return Response.json({}, { status: checked ? 200 : 401 });
      }
      if (url.pathname === "/return") {
        return Response.redirect(`${app}/callback`);
      }
      if (url.pathname === "/choice") {
        return new Response('<button class="login">Sign in</button>');
      }
      if (checking() && restoring) {
        restoring = false;
      } else if (url.pathname === "/" && checking()) {
        homes += 1;
      }
      return new Response("App");
    },
  });
  const h = harness({ browser, settings: { pace_ms: pace }, testClock: true });
  const result = await h.run(
    Effect.gen(function* exercise() {
      yield* call(
        register,
        scenario === "legacy"
          ? { ...description, signed_in: { endpoint: "/check" } }
          : description
      );
      h.kept.set(key, saved);
      yield* saveAccount(connected);
      const action = Effect.gen(function* request() {
        if (operation === "member") {
          return (yield* call(json, {
            ...who,
            method: "GET",
            path: "/profile",
          })).body;
        }
        yield* operation === "sweep" ? call(sweepNow, {}) : call(check, who);
        return null;
      });
      const start = yield* Clock.currentTimeMillis;
      const task = yield* Effect.forkChild(Effect.result(action));
      yield* until(
        "the account check",
        TestClock.adjust(250).pipe(Effect.map(() => task.pollUnsafe())),
        (exit) => exit !== undefined
      );
      const outcome = yield* Fiber.join(task);
      const elapsed = (yield* Clock.currentTimeMillis) - start;
      const { accounts } = yield* call(listAccounts, {});
      return { account: accounts[0], elapsed, outcome };
    })
  );
  slow.resolve(Response.json({}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.doesNotMatch(
    JSON.stringify(h.events),
    /refused-credential|renewed-credential/u
  );
  return {
    ...result.success,
    stored: h.kept.get(key),
    checks,
    reads,
    removed,
    written,
    homes,
    moves,
    events: h.events,
  };
};

for (const operation of ["check", "member", "sweep"] as const) {
  for (const scenario of ["grace", "exchange"] as const) {
    test(`${operation} waits for a new credential after an API refusal during ${scenario}`, async () => {
      const r = await run(scenario, operation);
      assert.equal(r.account?.state, "connected");
      assert.ok(r.outcome._tag === "Success");
      assert.deepEqual(r.checks, [old, fresh]);
      assert.ok(r.removed && r.written);
      assert.deepEqual(r.stored?.storage[app], { token: fresh, theme: "dark" });
      assert.deepEqual(r.stored?.session_storage, saved.session_storage);
      if (operation === "member") {
        assert.deepEqual(r.reads, [old, fresh]);
        assert.deepEqual(r.outcome.success, { member: 42 });
      }
    });
  }
}

for (const scenario of [
  "refused",
  "waiting",
  "closed",
  "slow-check",
] as const) {
  test(`${scenario} after clearing the tab leaves the account and session intact`, async () => {
    const r = await run(scenario, "check");
    assert.ok(r.outcome._tag === "Failure");
    assert.equal(r.outcome.failure._tag, "SiteUnavailable");
    assert.deepEqual(missing(r.account), connected);
    assert.equal(r.stored, saved);
    assert.ok(r.removed);
    assert.deepEqual(
      r.checks,
      scenario === "refused" || scenario === "slow-check" ? [old, fresh] : [old]
    );
    if (scenario === "waiting" || scenario === "slow-check") {
      assert.ok(r.elapsed >= 30_000 && r.elapsed < 32_000);
    }
  });
}

test("only two login choices confirm sign-out after a refused token", async () => {
  const r = await run("choices", "check");
  assert.equal(r.account?.why, "signed_out");
  assert.ok(r.removed);
  assert.deepEqual(r.checks, [old]);
  assert.equal(r.stored, saved);
});

test("without a login selector a refusal keeps its original meaning", async () => {
  const r = await run("legacy", "check");
  assert.equal(r.account?.why, "signed_out");
  assert.equal(r.removed, false);
  assert.deepEqual(r.checks, [old]);
});

for (const operation of ["member", "check", "sweep"] as const) {
  test(`${operation} leaves the account alone if the checked app never stays still`, async () => {
    const r = await run("moving", operation);
    assert.deepEqual(r.checks, [fresh]);
    assert.deepEqual(r.reads, operation === "member" ? [old] : []);
    assert.deepEqual(
      operation === "member" ? r.account : missing(r.account),
      connected
    );
    assert.equal(r.stored, saved);
    if (operation === "sweep") {
      assert.partialDeepStrictEqual(
        r.events.find((e) => e.action === sweepNow.id),
        { web: { unavailable: 1 } }
      );
    } else {
      assert.ok(r.outcome._tag === "Failure");
      assert.equal(r.outcome.failure._tag, "SiteUnavailable");
    }
  });
}

test("a member read retries the snapshot before using the checked credential", async () => {
  const r = await run("once", "member");
  assert.ok(r.outcome._tag === "Success");
  assert.deepEqual(r.checks, [fresh]);
  assert.deepEqual(r.reads, [old, fresh]);
  assert.equal(r.moves, 2);
  assert.equal(r.stored?.storage[app]?.token, fresh);
});

test("two tentative login choices and the snapshot share the four home visits", async () => {
  const r = await run("four", "check");
  assert.deepEqual(r.checks, [old, fresh]);
  assert.equal(r.homes, 4);
  assert.equal(r.moves, 1);
  assert.ok(r.outcome._tag === "Failure");
  assert.equal(r.outcome.failure._tag, "SiteUnavailable");
  assert.deepEqual(missing(r.account), connected);
  assert.equal(r.stored, saved);
});

test("a check that got no API reply cannot mark the account signed out", async () => {
  const r = await run("no-reply", "check");
  assert.ok(r.outcome._tag === "Failure");
  assert.equal(r.outcome.failure._tag, "SiteUnavailable");
  assert.equal(r.removed, false);
  assert.deepEqual(missing(r.account), connected);
  assert.equal(r.stored, saved);
});

for (const operation of ["member", "check", "sweep"] as const) {
  for (const scenario of ["outage", "busy"] as const) {
    test(`${operation} leaves the account alone when the site answers its check with ${scenario === "busy" ? 429 : 503}`, async () => {
      const r = await run(scenario, operation);
      assert.deepEqual(r.checks, [old]);
      assert.equal(r.removed, false);
      assert.deepEqual(
        operation === "member" ? r.account : missing(r.account),
        connected
      );
      assert.equal(r.stored, saved);
      if (operation !== "sweep") {
        assert.ok(r.outcome._tag === "Failure");
        assert.equal(r.outcome.failure._tag, "SiteUnavailable");
      }
    });
  }
}

test("both credential checks get their turn even at a 25 second pace", async () => {
  const r = await run("grace", "check", 25_000);
  assert.equal(r.account?.state, "connected");
  assert.deepEqual(r.checks, [old, fresh]);
  assert.ok(r.elapsed >= 100_000);
});

test("a 503 on the replacement credential reports the outage", async () => {
  const r = await run("second-outage", "check");
  assert.deepEqual(r.checks, [old, fresh]);
  assert.ok(
    r.outcome._tag === "Failure" && r.outcome.failure._tag === "SiteUnavailable"
  );
  assert.equal(
    r.outcome.failure.reason,
    "the site answered 503 to the sign-in check; nothing was changed"
  );
  assert.deepEqual(missing(r.account), connected);
  assert.equal(r.stored, saved);
});
