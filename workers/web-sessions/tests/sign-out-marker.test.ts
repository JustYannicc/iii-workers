import assert from "node:assert/strict";

import { Clock, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  check,
  CONTRACT,
  listAccounts,
  register,
  signIn,
} from "../src/contracts.ts";
import { saveAccount } from "../src/records.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness, missing, sweepNow, until } from "./harness.ts";

const home = "https://app.example.com";
const login = "https://login.example.com";
const api = "https://api.login.example.com";
const who = { account: "personal", site: "stand-in" };
const key = "stand-in/personal";
const description = {
  contract: CONTRACT,
  id: who.site,
  name: "App",
  origins: [home],
  apis: [{ origin: login }, { origin: api }],
  pages: [],
  endpoints: [],
  signed_in: { endpoint: "/member", signed_out: "button.login" },
};
const saved = {
  cookies: [],
  hosts: [home, login, api],
  storage: {},
  saved_at: "",
};
const connected = { ...who, state: "connected" as const };
type Reply = 200 | 401 | 500 | "waiting" | "outside" | "brief" | "interrupted";

const trip = async (
  replies: readonly Reply[],
  operation: "check" | "person" | "sweep" = "check",
  pace = 250
) => {
  let homes = 0;
  let checks = 0;
  let cutOff = false;
  const browser = fakeBrowser({
    beforeProbe: async (url, tab) => {
      if (replies[homes - 1] === "interrupted" && !cutOff) {
        cutOff = true;
        throw new Error("page moved");
      }
      if (replies[homes - 1] === "brief" && url.href === `${login}/choice`) {
        return `${home}/renewed`;
      }
      if (url.href !== `${login}/login` || replies[homes - 1] === "waiting") {
        return;
      }
      const reply = await Effect.runPromise(
        tab.fetch("POST", `${api}/check`, {}, { allowed: [api] })
      );
      return reply.status === 200 ? `${home}/renewed` : `${login}/choice`;
    },
    send: async (url) => {
      await Promise.resolve();
      if (url.href === `${home}/`) {
        homes += 1;
        if (replies[homes - 1] === "outside") {
          return Response.redirect("https://elsewhere.example.org/");
        }
        return Response.redirect(`${login}/login`);
      }
      if (url.origin === api) {
        const answer = replies[homes - 1];
        return Response.json(
          {},
          {
            status: answer === "interrupted" ? 200 : Number(answer) || 500,
          }
        );
      }
      if (url.origin === login) {
        return new Response(
          url.pathname === "/choice"
            ? '<button class="login">Sign in</button>'
            : "Still checking"
        );
      }
      if (url.pathname === "/renewed") {
        return new Response(
          '<script>localStorage.setItem("token", "new")</script>'
        );
      }
      checks += 1;
      return Response.json({});
    },
  });
  let presses = 0;
  // Pressed once. Asked again, the person gives up.
  browser.person = async () => {
    presses += 1;
    return await Promise.resolve(presses === 1);
  };
  const h = harness({ browser, settings: { pace_ms: pace }, testClock: true });
  const result = await h.run(
    Effect.gen(function* verify() {
      yield* call(register, description);
      if (operation === "person") {
        yield* call(signIn, who);
        return yield* until(
          "the person to finish",
          TestClock.adjust(250).pipe(Effect.andThen(call(listAccounts, {}))),
          (out) => out.accounts[0]?.state !== "signing_in"
        ).pipe(Effect.map((out) => ({ account: out.accounts[0] })));
      }
      h.kept.set(key, saved);
      yield* saveAccount(connected);
      const action =
        operation === "check"
          ? call(check, who).pipe(Effect.asVoid)
          : call(sweepNow, {}).pipe(Effect.asVoid);
      const start = yield* Clock.currentTimeMillis;
      const task = yield* Effect.forkChild(Effect.result(action));
      yield* until(
        "the check",
        TestClock.adjust(250).pipe(Effect.map(() => task.pollUnsafe())),
        (exit) => exit !== undefined
      );
      const elapsed = (yield* Clock.currentTimeMillis) - start;
      const outcome = yield* Fiber.join(task);
      const { accounts } = yield* call(listAccounts, {});
      return { account: accounts[0], elapsed, outcome };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return {
    ...result.success,
    checks,
    homes,
    events: h.events,
    stored: h.kept.get(key),
  };
};

test("a failed login check followed by a good one saves the new token", async () => {
  const result = await trip([500, 200]);
  assert.equal(result.account?.state, "connected");
  assert.equal(result.homes, 2);
  assert.equal(result.checks, 1);
  assert.equal(result.stored?.storage[home]?.token, "new");
});

for (const reply of [401, 500] as const) {
  test(`two login choices after ${reply} prove sign-out before the deadline`, async () => {
    const result = await trip([reply, reply]);
    assert.equal(result.account?.why, "signed_out");
    assert.equal(result.homes, 2);
    assert.equal(result.checks, 0);
    assert.ok("elapsed" in result && result.elapsed < 5000);
  });
}

for (const replies of [["waiting"], [500, "waiting"], ["outside"]] as const) {
  test(`an inconclusive trip (${replies.join(", ")}) leaves the session alone`, async () => {
    const result = await trip(replies);
    assert.ok("outcome" in result && result.outcome._tag === "Failure");
    assert.equal(result.outcome.failure._tag, "SiteUnavailable");
    assert.deepEqual(missing(result.account), connected);
    assert.equal(result.stored, saved);
    assert.equal(result.homes, replies.length);
    if (replies[0] !== "outside") {
      assert.ok(result.elapsed >= 20_000 && result.elapsed < 22_000);
    }
  });
}

test("an inconclusive keep-alive counts as unavailable", async () => {
  const result = await trip(["waiting"], "sweep");
  assert.deepEqual(missing(result.account), connected);
  assert.equal(result.stored, saved);
  const event = result.events.find((e) => e.action === sweepNow.id);
  assert.partialDeepStrictEqual(event, {
    web: { unavailable: 1, needs_person: 0 },
  });
});

test("a timeout finishing a person's sign-in connects nothing", async () => {
  const result = await trip(["waiting", "waiting"], "person");
  assert.equal(result.account?.why, "sign_in_incomplete");
  assert.equal(result.stored, undefined);
});

test("an older contract cannot name the signed-out selector", async () => {
  const result = await harness().run(
    call(register, { ...description, contract: 3 })
  );
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "NotAllowed");
});

test("a probe cut off by navigation waits for the new document", async () => {
  const r = await trip(["interrupted"]);
  assert.equal(r.account?.state, "connected");
  assert.equal(r.checks, 1);
});

for (const replies of [
  ["brief", 401],
  [401, "brief"],
] as const) {
  test(`a brief login choice on visit ${replies.indexOf("brief") + 1} is inconclusive`, async () => {
    const r = await trip(replies);
    assert.equal(r.account?.state, "connected");
    assert.equal(r.homes, replies.indexOf("brief") + 1);
  });
}

test("a 25 second pace does not use up the return deadline", async () => {
  const r = await trip([500, 200], "check", 25_000);
  assert.equal(r.account?.state, "connected");
  assert.equal(r.checks, 1);
  assert.equal(r.homes, 2);
  assert.ok("elapsed" in r && r.elapsed >= 50_000);
});
