import assert from "node:assert/strict";

import { Clock, Effect, Fiber, Predicate } from "effect";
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
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness, until } from "./harness.ts";

const app = "https://members.example.com";
const provider = "https://provider.example.com";
const login = "https://login.example.com";
const api = "https://api.login.example.com";
const member = "/member";
const who = { account: "personal", site: "stand-in" };
const key = `${who.site}/${who.account}`;
const description = {
  apis: [
    {
      auth: [
        {
          header: "authorization",
          origin: app,
          prefix: "Bearer ",
          storage: "access_token",
        },
      ],
      origin: app,
    },
    { origin: login },
    { cookie_path: "/api/config", origin: api },
  ],
  contract: CONTRACT,
  endpoints: [{ method: "GET", path: member }],
  id: who.site,
  name: "Members",
  origins: [app, provider],
  pages: [],
  signed_in: { endpoint: member },
  transport: "page",
  trouble: { confirm_identity: ["#identity"] },
} as const;

interface Scenario {
  readonly cookie?: string;
  readonly delayed?: boolean;
  readonly expired?: boolean;
  readonly away?: string;
  readonly form?: string;
  readonly returnAfter?: number;
  readonly redirectConfig?: boolean;
  readonly unavailable?: boolean;
}

const site = (scenario: Scenario) => {
  const requests: string[] = [];
  const headers: (string | null)[] = [];
  let people = 0;
  let probes = 0;
  let visits = 0;
  let checked = false;
  let old = false;
  const cookie = scenario.cookie ?? "Path=/api";
  const form = scenario.form ?? "<form>Sign in</form>";
  const authorize = () =>
    Response.redirect(
      old && scenario.away !== undefined
        ? scenario.away
        : `${login}/login?request=1`
    );
  const browser = fakeBrowser({
    beforeProbe: async (url, tab) => {
      if (url.href === `${app}/` && old) {
        const local = await Effect.runPromise(tab.storage("local", app));
        if (local?.access_token === "original") {
          visits += 1;
          if (scenario.delayed !== true || visits > 1) {
            return `${provider}/authorize`;
          }
        }
      }
      if (url.origin !== login || url.pathname !== "/login" || !old) {
        return;
      }
      probes += 1;
      if (probes === 1) {
        const response = await Effect.runPromise(
          tab.fetch("POST", `${api}/api/sso/check`, {}, { allowed: [api] })
        );
        checked = response.status === 200;
      }
      return checked && probes > (scenario.returnAfter ?? 1)
        ? `${app}/renewed`
        : undefined;
    },
    send: async (url, init) => {
      await Promise.resolve();
      requests.push(url.href);
      const sent = new Headers(init.headers);
      switch (url.href) {
        case `${app}/`: {
          return people === 0
            ? Response.redirect(`${provider}/authorize`)
            : new Response("Members");
        }
        case `${provider}/authorize`: {
          return authorize();
        }
        case `${login}/login?request=1`: {
          return new Response(form);
        }
        case `${api}/api/sso/store`: {
          return new Response("{}", {
            headers: {
              "set-cookie": `session=remembered; HttpOnly; Secure; ${cookie}`,
            },
          });
        }
        case `${api}/api/sso/check`: {
          const valid = sent.get("cookie") === "session=remembered";
          return new Response("{}", {
            status: valid && scenario.expired !== true ? 200 : 401,
          });
        }
        case `${app}/original`:
        case `${app}/renewed`: {
          return new Response(
            `<script>localStorage.setItem("access_token", "${url.pathname.slice(1)}")</script>`
          );
        }
        case `${app}${member}`: {
          const auth = sent.get("authorization");
          headers.push(auth);
          const expected = old ? "Bearer renewed" : "Bearer original";
          return Response.json(
            { member: 42 },
            { status: auth === expected ? 200 : 401 }
          );
        }
        case `${provider}/`: {
          if (scenario.unavailable === true) {
            throw new Error("private browser failure");
          }
          return new Response("Provider");
        }
        case `${api}/api/config`: {
          if (scenario.redirectConfig === true) {
            return Response.redirect(`${login}/unexpected`);
          }
          return new Response(
            '<script>localStorage.setItem("private", "other")</script>'
          );
        }
        case `${login}/unexpected`: {
          return new Response("Moved", {
            headers: { "set-cookie": "wrong=other; Path=/" },
          });
        }
        default: {
          return new Response(null, { status: 404 });
        }
      }
    },
  });
  browser.person = async (tab) => {
    people += 1;
    await Effect.runPromise(
      tab.fetch("POST", `${api}/api/sso/store`, {}, { allowed: [api] })
    );
    await Effect.runPromise(tab.go(`${app}/original`));
    return true;
  };
  const h = harness({ browser, settings: { pace_ms: 0 }, testClock: true });
  const flow = Effect.gen(function* flow() {
    yield* call(register, description);
    yield* call(signIn, who);
    const first = yield* until(
      "the person's sign-in",
      TestClock.adjust(50).pipe(Effect.andThen(call(listAccounts, {}))),
      (r) => r.accounts[0]?.state !== "signing_in"
    );
    const saved = h.kept.get(key);
    old = true;
    const start = yield* Clock.currentTimeMillis;
    const checking = yield* call(check, who).pipe(Effect.forkChild);
    yield* until(
      "the check to finish",
      TestClock.adjust(50).pipe(Effect.map(() => checking.pollUnsafe())),
      (result) => result !== undefined
    );
    const current = yield* Fiber.join(checking);
    const elapsed = (yield* Clock.currentTimeMillis) - start;
    const after = h.kept.get(key);
    const read =
      current.state === "connected"
        ? yield* call(json, { ...who, method: "GET", path: member })
        : undefined;
    return { after, current, elapsed, first: first.accounts[0], read, saved };
  });
  return { flow, h, headers, people: () => people, requests };
};

const run = async (scenario: Scenario) => {
  const { flow, h, headers, people, requests } = site(scenario);
  const result = await h.run(flow);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.first?.state, "connected");
  assert.equal(people(), 1);
  assert.ok(!requests.includes(`${login}/`));
  assert.ok(!requests.includes(`${api}/`));
  assert.ok(!requests.includes(`${api}/robots.txt`));
  return { ...result.success, events: h.events, headers, requests };
};

for (const cookie of [
  "Path=/; Max-Age=3600",
  "Domain=example.com; Path=/",
  "Path=/api",
]) {
  test(`a hand sign-in saves the login API cookie (${cookie}) and renews the app in a fresh tab`, async () => {
    const { after, current, events, headers, read, saved } = await run({
      cookie,
    });
    assert.equal(saved?.cookies[0]?.value, "remembered");
    assert.equal(saved?.storage[app]?.access_token, "original");
    assert.ok(!saved?.storage[api]);
    assert.ok(!saved?.session_storage?.[api]);
    assert.equal(current.state, "connected");
    assert.equal(after?.storage[app]?.access_token, "renewed");
    assert.equal(after?.cookies[0]?.value, "remembered");
    assert.deepEqual(read?.body, { member: 42 });
    assert.deepEqual(headers, [
      "Bearer original",
      "Bearer renewed",
      "Bearer renewed",
    ]);
    const sign = events.find((e) => e.action === `${signIn.id}#person`);
    assert.ok(Predicate.hasProperty(sign?.web, "cookie_counts"));
    assert.deepEqual(sign.web.cookie_counts, [
      { count: 1, host: "api.login.example.com" },
    ]);
    assert.ok(!("fresh_until" in sign.web));
    assert.doesNotMatch(JSON.stringify(events), /remembered|api\/config/u);
  });
}

test("a login cookie scoped below the cookie page is invisible and the login form stays", async () => {
  const { current, elapsed, events, saved } = await run({
    cookie: "Path=/api/sso",
  });
  assert.deepEqual(saved?.cookies, []);
  assert.equal(current.why, "signed_out");
  assert.ok(elapsed >= 20_000);
  const sign = events.find((e) => e.action === `${signIn.id}#person`);
  assert.partialDeepStrictEqual(sign, {
    web: { cookie_counts: [{ count: 0, host: "api.login.example.com" }] },
  });
});

test("a cookie page redirected to a different declared host supplies nothing", async () => {
  const { current, saved, requests } = await run({ redirectConfig: true });
  assert.ok(requests.includes(`${login}/unexpected`));
  assert.deepEqual(saved?.cookies, []);
  assert.equal(current.why, "signed_out");
});

test("an unreadable provider leaves the completed sign-in connected and reports only its origin", async () => {
  const { current, events, saved } = await run({ unavailable: true });
  assert.equal(current.state, "connected");
  assert.equal(saved?.cookies[0]?.value, "remembered");
  const sign = events.find((e) => e.action === `${signIn.id}#person`);
  assert.partialDeepStrictEqual(sign, {
    web: { unread_origins: [provider] },
  });
  assert.ok(!JSON.stringify(events).includes("private browser failure"));
});

test("a redirect started after the first home probe still renews the token", async () => {
  const { current, headers } = await run({ delayed: true });
  assert.equal(current.state, "connected");
  assert.ok(!headers.slice(1).includes("Bearer original"));
});

test("a late return within twenty seconds still connects", async () => {
  const { current, elapsed } = await run({ returnAfter: 73 });
  assert.equal(current.state, "connected");
  assert.ok(elapsed >= 17_500 && elapsed < 20_000);
});

for (const scenario of [{ expired: true }, { returnAfter: 84 }]) {
  test(`the login form still there after twenty seconds means signed out (${JSON.stringify(scenario)})`, async () => {
    const { current, elapsed, headers } = await run(scenario);
    assert.equal(current.why, "signed_out");
    assert.ok(elapsed >= 20_000 && elapsed < 21_000);
    assert.deepEqual(headers, ["Bearer original"]);
  });
}

for (const [form, why] of [
  ['<div class="g-recaptcha"></div>', "captcha"],
  ['<input autocomplete="one-time-code">', "second_factor"],
  ['<div id="identity"></div>', "confirm_identity"],
] as const) {
  test(`a ${why} on the login page stops the check`, async () => {
    const { current, elapsed } = await run({ form });
    assert.equal(current.why, why);
    assert.ok(elapsed < 5000);
  });
}

test("the tab cannot prove sign-in on an unrelated host", async () => {
  const { current, elapsed, headers } = await run({
    away: "https://other.example.org/",
  });
  assert.equal(current.why, "signed_out");
  assert.deepEqual(headers, ["Bearer original"]);
  assert.ok(elapsed < 5000);
});
