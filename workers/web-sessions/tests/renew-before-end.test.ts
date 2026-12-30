// An app whose login at its provider ends together with its token: a check that comes shortly before
// that end lets the app fetch a new token, and one that fails leaves the session that still works.
// When the login does not go on with the new token, the account says when the sign-in ends.
import assert from "node:assert/strict";

import { Effect, Fiber, Option, Predicate, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { test } from "vitest";

import { BrowserFailed } from "../src/browser.ts";
import { check, CONTRACT, listAccounts, register } from "../src/contracts.ts";
import { saveAccount } from "../src/records.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness, sweepEndingNow, sweepNow, until } from "./harness.ts";

const app = "https://app.example.com";
const login = "https://login.example.com";
const who = { account: "personal", site: "stand-in" };
const key = "stand-in/personal";
const HOUR = 3_600_000;
const noted = Schema.decodeUnknownOption(Schema.Struct({ count: Schema.Int }));

const description = {
  apis: [
    {
      auth: [{ header: "authorization", origin: app, storage: "token" }],
      origin: app,
    },
    { cookie_path: "/status", login_field: "held", origin: login },
  ],
  contract: CONTRACT,
  endpoints: [],
  id: who.site,
  name: "Members",
  origins: [app],
  pages: [],
  signed_in: {
    endpoint: "/check",
    renew_before_end_minutes: 120,
    signed_out: "button.login",
  },
  trouble: { captcha: ["#puzzle"] },
} as const;

/** A token of the app's that says when it ends. */
const tokenUntil = (ms: number) =>
  [{ alg: "none" }, { exp: Math.floor(ms / 1000) }, "sign"]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");

/** What the provider does once the app has no token. */
type Provider =
  /** It still holds the login: the app comes back with a new token. */
  | "held"
  /** Its login is over: it shows the login choice. */
  | "over"
  /** It wants the person to solve a puzzle. */
  | "puzzle"
  /** The app comes back and never writes a token. */
  | "silent"
  /** The app writes back the very token it lost. */
  | "same"
  /** The app writes a token its own API refuses. */
  | "refused";

interface Scenario {
  /** How many times the browser has no tab to give. */
  readonly busy?: number;
  /** When the account's last check finished; just now when left out. */
  readonly checkedAgo?: number;
  /** Whether the provider's login goes on when the app gets a new token. */
  readonly extends?: boolean;
  /** The account was said to end with its token. */
  readonly endsSaid?: boolean;
  readonly hoursLeft: number;
  /** How long the login at the provider lasts; as long as the token when left out. */
  readonly loginLeft?: number;
  /** Four checks in a row could not finish, the last of them just now. */
  readonly missed?: boolean;
  /** `between` is the job between the hours, run three times. */
  readonly operation?: "between" | "check" | "sweep";
  readonly provider?: Provider;
  readonly site?: typeof register.input.Type;
}

const run = async ({
  busy = 0,
  checkedAgo = 0,
  endsSaid = false,
  extends: goesOn = false,
  hoursLeft,
  loginLeft = hoursLeft,
  missed = false,
  operation = "check",
  provider = "held",
  site = description,
}: Scenario) => {
  let old = "";
  let fresh = "";
  let freshUntil = 0;
  let asked = 0;
  const checks: string[] = [];
  let refusedTabs = 0;
  const browser = fakeBrowser({
    beforeOpen: () =>
      Effect.suspend(() => {
        if (refusedTabs >= busy) {
          return Effect.void;
        }
        refusedTabs += 1;
        return Effect.fail(new BrowserFailed({ reason: "every tab in use" }));
      }),
    beforeProbe: async (url, tab) => {
      if (url.origin !== app) {
        return;
      }
      const local = await Effect.runPromise(tab.storage("local", app));
      // Only the restored app: a blank page of its origin holds nothing yet.
      if (local?.theme !== "dark" || local.token !== undefined) {
        return;
      }
      asked += 1;
      if (["held", "refused", "same"].includes(provider)) {
        const token = provider === "same" ? old : fresh;
        await Effect.runPromise(tab.setStorage("local", { token }, app));
      }
      return provider === "over" || provider === "puzzle"
        ? `${login}/${provider}`
        : undefined;
    },
    send: async (url, init) => {
      await Promise.resolve();
      if (url.pathname === "/check") {
        const sent = new Headers(init.headers).get("authorization") ?? "";
        checks.push(sent === old ? "old" : "new");
        const works = sent === old || provider !== "refused";
        return Response.json({}, { status: works ? 200 : 401 });
      }
      if (url.pathname === "/status") {
        const later = new Date(freshUntil).toUTCString();
        return Response.json(
          { held: true },
          goesOn && (asked > 0 || endsSaid)
            ? { headers: { "set-cookie": `login=2; Path=/; Expires=${later}` } }
            : {}
        );
      }
      if (url.pathname === "/over") {
        return new Response('<button class="login">Sign in</button>');
      }
      if (url.pathname === "/puzzle") {
        return new Response('<div id="puzzle">Which are cats?</div>');
      }
      return new Response("App");
    },
  });
  const h = harness({ browser, settings: { pace_ms: 250 }, testClock: true });
  const result = await h.run(
    Effect.gen(function* exercise() {
      // Whole seconds, as tokens and cookies count them.
      const now = Math.floor(Date.now() / 1000) * 1000;
      yield* TestClock.setTime(now);
      const oldUntil = now + hoursLeft * HOUR;
      freshUntil = now + 12 * HOUR;
      old = tokenUntil(oldUntil);
      fresh = tokenUntil(freshUntil);
      yield* call(register, site);
      h.kept.set(key, {
        cookies: [
          {
            domain: "login.example.com",
            expires: (now + loginLeft * HOUR) / 1000,
            name: "login",
            path: "/",
            value: "1",
          },
        ],
        hosts: [app, login],
        saved_at: "",
        storage: { [app]: { theme: "dark", token: old } },
      });
      // Just looked at: only the token's end can make the hourly job look again.
      const checkedAt = new Date(now - checkedAgo * HOUR).toISOString();
      const works = {
        ...who,
        checked_at: checkedAt,
        state: "connected" as const,
      };
      yield* saveAccount(
        endsSaid
          ? { ...works, ends_at: new Date(oldUntil).toISOString() }
          : works
      );
      if (missed) {
        yield* call(stateSet, {
          key,
          scope: "web-sessions.missed",
          value: {
            ...who,
            at: checkedAt,
            count: 4,
            next_at: new Date(now + 6 * HOUR).toISOString(),
            of: checkedAt,
            since: checkedAt,
          },
        });
      }
      const action = {
        between: call(sweepEndingNow, {}).pipe(
          Effect.andThen(TestClock.adjust("10 minutes")),
          Effect.repeat({ times: 2 }),
          Effect.asVoid
        ),
        check: call(check, who).pipe(Effect.asVoid),
        sweep: call(sweepNow, {}).pipe(Effect.asVoid),
      }[operation];
      const task = yield* Effect.forkChild(Effect.result(action));
      yield* until(
        "the account check",
        TestClock.adjust(250).pipe(Effect.map(() => task.pollUnsafe())),
        (exit) => exit !== undefined
      );
      const outcome = yield* Fiber.join(task);
      if (operation === "between" && !missed) {
        const kept = yield* call(stateGet, {
          key,
          scope: "web-sessions.missed",
        });
        const { count } = Option.getOrElse(noted(kept), () => ({ count: 0 }));
        // However many could not finish: more would lengthen the hourly job's pause.
        assert.equal(count, busy > 2 ? 1 : 0, "the misses noted");
      }
      const { accounts } = yield* call(listAccounts, {});
      return { account: accounts[0], outcome };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.outcome._tag, "Success");
  const said = h.events.flatMap(({ web }) =>
    Predicate.hasProperty(web, "renewed_early") ? [web.renewed_early] : []
  );
  assert.ok(!JSON.stringify(h.events).includes(old));
  assert.ok(!JSON.stringify(h.events).includes(fresh));
  const token = h.kept.get(key)?.storage[app]?.token;
  const ends = result.success.account?.ends_at;
  return {
    asked,
    checks,
    // Said only for the token held last: whether it is that one's end.
    ends: ends === undefined ? "open" : Date.parse(ends) - freshUntil,
    said,
    state: result.success.account?.state,
    token: new Map([
      [old, "old"],
      [fresh, "new"],
    ]).get(token ?? ""),
  };
};

for (const operation of ["check", "sweep"] as const) {
  test(`${operation}: a token that ends within the site's time is renewed while the login lasts`, async () => {
    assert.deepEqual(await run({ hoursLeft: 1, operation }), {
      asked: 1,
      checks: ["old", "new"],
      ends: 0,
      said: [true],
      state: "connected",
      token: "new",
    });
  });
}

test("a check long before the end leaves the token, and the hourly job does not look", async () => {
  const kept = {
    asked: 0,
    ends: "open",
    said: [],
    state: "connected",
    token: "old",
  };
  assert.deepEqual(await run({ hoursLeft: 3 }), { ...kept, checks: ["old"] });
  assert.deepEqual(await run({ hoursLeft: 3, operation: "sweep" }), {
    ...kept,
    checks: [],
  });
});

test("a site that does not ask for it keeps its token to the end", async () => {
  const { endpoint, signed_out } = description.signed_in;
  const site = { ...description, signed_in: { endpoint, signed_out } };
  const kept = {
    asked: 0,
    ends: "open",
    said: [],
    state: "connected",
    token: "old",
  };
  assert.deepEqual(await run({ hoursLeft: 1, site }), {
    ...kept,
    checks: ["old"],
  });
  assert.deepEqual(await run({ hoursLeft: 1, operation: "sweep", site }), {
    ...kept,
    checks: [],
  });
});

for (const provider of [
  "over",
  "puzzle",
  "refused",
  "same",
  "silent",
] as const) {
  test(`a renewal that fails (${provider}) leaves the account connected on the token that still works`, async () => {
    const r = await run({ hoursLeft: 1, provider });
    assert.ok(r.asked > 0);
    assert.deepEqual(
      { ends: r.ends, said: r.said, state: r.state, token: r.token },
      { ends: "open", said: [false], state: "connected", token: "old" }
    );
  });
}

test("a login that goes on with the new token has no end to tell", async () => {
  const r = await run({ extends: true, hoursLeft: 1 });
  assert.deepEqual(
    { ends: r.ends, said: r.said, token: r.token },
    { ends: "open", said: [true], token: "new" }
  );
});

test("a pause after missed checks does not outlast the time left, and one past the end is kept", async () => {
  const sweep = { missed: true, operation: "sweep" } as const;
  const r = await run({ ...sweep, hoursLeft: 1 });
  assert.deepEqual([r.said, r.token], [[true], "new"]);
  const past = await run({ ...sweep, hoursLeft: -1 });
  assert.deepEqual(past.checks, []);
});

test("an end told from the login cookies stays until one is seen to go on", async () => {
  const said = { endsSaid: true, hoursLeft: 10, loginLeft: 1 };
  const stays = await run(said);
  const goesOn = await run({ ...said, extends: true });
  assert.deepEqual([stays.ends, goesOn.ends], [-2 * HOUR, "open"]);
});

test("an end the login page told stays, whatever its cookies do", async () => {
  const r = await run({ endsSaid: true, extends: true, hoursLeft: 3 });
  assert.equal(r.ends, -9 * HOUR);
});

for (const [why, owed] of [
  ["no check since its time began", { checkedAgo: 3 }],
  ["a browser without a free tab, twice", { busy: 2, checkedAgo: 3 }],
  ["several missed checks", { missed: true }],
] as const) {
  test(`an owed renewal is made between the hours, once, after ${why}`, async () => {
    const r = await run({ ...owed, hoursLeft: 1, operation: "between" });
    assert.deepEqual(
      { asked: r.asked, said: r.said, state: r.state, token: r.token },
      { asked: 1, said: [true], state: "connected", token: "new" }
    );
  });
}

for (const [why, settled] of [
  ["a check finished in that time", { hoursLeft: 1 }],
  ["its time has not begun", { checkedAgo: 3, hoursLeft: 3 }],
  ["the token has ended", { checkedAgo: 4, hoursLeft: -1 }],
  ["the token ended after missed checks", { hoursLeft: -1, missed: true }],
] as const) {
  test(`between the hours nothing is opened when ${why}`, async () => {
    const r = await run({ ...settled, operation: "between" });
    assert.deepEqual([r.checks, r.token], [[], "old"]);
  });
}

test("a renewal the site refused is not asked for again between the hours", async () => {
  const r = await run({
    checkedAgo: 3,
    hoursLeft: 1,
    operation: "between",
    provider: "over",
  });
  assert.deepEqual([r.said, r.state, r.token], [[false], "connected", "old"]);
});

test("a browser that stays busy leaves the account as it was", async () => {
  const r = await run({
    busy: 9,
    checkedAgo: 3,
    hoursLeft: 1,
    operation: "between",
  });
  assert.deepEqual([r.checks, r.state, r.token], [[], "connected", "old"]);
});

test("a site that asks for a day is tried between the hours only near the end", async () => {
  const signedIn = { ...description.signed_in, renew_before_end_minutes: 1440 };
  const site = { ...description, signed_in: signedIn };
  const early = { checkedAgo: 30, operation: "between", site } as const;
  const far = await run({ ...early, hoursLeft: 3 });
  const near = await run({ ...early, hoursLeft: 1 });
  assert.deepEqual([far.checks, far.token, near.token], [[], "old", "new"]);
});
