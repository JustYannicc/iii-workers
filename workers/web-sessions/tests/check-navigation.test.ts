import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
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
import { harness, missing, until } from "./harness.ts";

const app = "https://app.example.com";
const login = "https://login.example.com";
const who = { account: "personal", site: "stand-in" };
const key = "stand-in/personal";
const rejected = "old-session";
const fresh = "new-session";
const site = {
  id: who.site,
  name: "Shop",
  contract: CONTRACT,
  origins: [app],
  apis: [
    { origin: login },
    {
      origin: app,
      auth: [{ header: "authorization", origin: app, storage: "token" }],
    },
  ],
  endpoints: [],
  pages: [],
  signed_in: { endpoint: "/member", signed_out: "button.login" },
};

type Timing =
  | "401"
  | "cut"
  | "no-reply"
  | "unchanged"
  | "emptied"
  | "ordinary"
  | "lost"
  | "slow";
/** The shape of a site that cannot tell a sign-out for certain. */
const plain = new Set<Timing>(["ordinary", "lost", "slow"]);
const exercise = async (timing: Timing, person: boolean) => {
  const checks: (string | null)[] = [];
  let reopens = 0;
  let waiting = 0;
  const slow = Promise.withResolvers<Response>();
  const browser = fakeBrowser({
    afterFetch: async (tab) => {
      if (checks.length !== 1 || timing === "slow") {
        return;
      }
      if (timing === "emptied") {
        // The app drops the refused token itself and stays where it is.
        await Effect.runPromise(tab.setStorage("local", { token: "" }, app));
        return;
      }
      await Effect.runPromise(tab.go(`${login}/return`));
      if (timing === "cut" || timing === "lost") {
        throw new Error("document replaced during fetch");
      }
    },
    beforeProbe: async (url) => {
      await Promise.resolve();
      if (url.origin !== login) {
        return;
      }
      waiting += 1;
      return waiting === 8 ? `${app}/callback` : undefined;
    },
    send: async (url, init) => {
      await Promise.resolve();
      if (url.pathname === "/member") {
        const header = new Headers(init.headers).get("authorization");
        checks.push(header);
        if (timing === "slow") {
          return await slow.promise;
        }
        if (checks.length === 1 && timing === "no-reply") {
          throw new Error("no response");
        }
        if (checks.length === 1 && timing === "ordinary") {
          return Response.json({}, { status: 503 });
        }
        return Response.json({}, { status: header === fresh ? 200 : 401 });
      }
      if (checks.length > 0 && url.href === `${app}/`) {
        reopens += 1;
      }
      const replace =
        timing === "unchanged" || timing === "emptied"
          ? reopens === 1
          : url.pathname === "/callback";
      return new Response(
        replace
          ? `<script>localStorage.setItem("token", "${fresh}")</script>`
          : "App"
      );
    },
  });
  browser.person = async (tab) => {
    await Effect.runPromise(tab.setStorage("local", { token: rejected }, app));
    return true;
  };
  const h = harness({ browser, testClock: true, settings: { pace_ms: 2000 } });
  const result = await h.run(
    Effect.gen(function* flow() {
      let outcome = "none";
      yield* call(
        register,
        plain.has(timing)
          ? { ...site, signed_in: { endpoint: "/member" } }
          : site
      );
      if (person) {
        yield* call(signIn, who);
        if (timing === "slow") {
          yield* until(
            "the request",
            TestClock.adjust(250).pipe(Effect.map(() => checks.length)),
            (n) => n > 0
          );
          yield* TestClock.adjust("21 seconds");
          slow.resolve(Response.json({}));
        }
        yield* until(
          "the sign-in",
          TestClock.adjust(250).pipe(
            Effect.map(() =>
              h.events.some((event) => event.action === `${signIn.id}#person`)
            )
          ),
          Boolean
        );
      } else {
        yield* saveAccount({ ...who, state: "connected" });
        h.kept.set(key, {
          cookies: [],
          hosts: [app, login],
          saved_at: "",
          storage: { [app]: { token: rejected } },
        });
        const task = yield* Effect.forkChild(Effect.result(call(check, who)));
        yield* until(
          "the renewal",
          TestClock.adjust(250).pipe(Effect.map(() => task.pollUnsafe())),
          (exit) => exit !== undefined
        );
        const ended = yield* Fiber.join(task);
        outcome =
          ended._tag === "Failure" ? ended.failure._tag : ended.success.state;
      }
      const { accounts } = yield* call(listAccounts, {});
      return { account: accounts[0], outcome };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return { ...result.success, checks, reopens, saved: h.kept.get(key) };
};

for (const person of [true, false]) {
  for (const timing of ["401", "cut", "no-reply", "unchanged"] as const) {
    test(`${person ? "a person's sign-in" : "a check"} follows the app back after the check leaves the page (${timing})`, async () => {
      const r = await exercise(timing, person);
      assert.equal(r.account?.state, "connected");
      assert.deepEqual(r.checks, [rejected, fresh]);
      assert.equal(r.saved?.storage[app]?.token, fresh);
      assert.equal(r.reopens, timing === "unchanged" ? 1 : 0);
    });
  }
}

test("a check opens the app again when it dropped the refused token but stayed", async () => {
  const r = await exercise("emptied", false);
  assert.equal(r.account?.state, "connected");
  assert.deepEqual(r.checks, [rejected, fresh]);
  assert.equal(r.reopens, 1);
  assert.equal(r.saved?.storage[app]?.token, fresh);
});

test("without a selector a routine check that loses its script leaves the account alone", async () => {
  const r = await exercise("lost", false);
  assert.equal(r.outcome, "SiteUnavailable");
  assert.deepEqual(missing(r.account), { ...who, state: "connected" });
  assert.equal(r.saved?.storage[app]?.token, rejected);
});

test("without a selector a person's retry still waits for the app to return", async () => {
  const r = await exercise("ordinary", true);
  assert.equal(r.account?.state, "connected");
  assert.deepEqual(r.checks, [rejected, fresh]);
  assert.equal(r.saved?.storage[app]?.token, fresh);
});

test("without a selector a person's check still consumes the return budget", async () => {
  const r = await exercise("slow", true);
  assert.equal(r.account?.why, "not_confirmed");
  assert.equal(r.saved, undefined);
  assert.deepEqual(r.checks, [rejected]);
});
