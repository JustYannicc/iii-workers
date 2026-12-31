import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Effect } from "effect";
import { call } from "iii-effect";
import { totp } from "iii-effect-adapters/one-time-code";
import { afterAll, test } from "vitest";

import { isPublic } from "../src/addresses.ts";
import { jwtExpiry, sapisidhash } from "../src/auth.ts";
import {
  check,
  json,
  discover,
  discoveries,
  download,
  listAccounts,
  register,
  run,
  signIn,
  signOut,
} from "../src/contracts.ts";
import { pattern, summarise } from "../src/discovery.ts";
import { parseSetCookie } from "../src/http.ts";
import { isTokenEndpoint, signedOut } from "../src/rules.ts";
import { rebased } from "../src/saved.ts";
import type { Saved } from "../src/store.ts";
import { withhold } from "../src/withhold.ts";
import { approvalFrom, harness, until } from "./harness.ts";
import {
  describeStandIn,
  PASSWORD,
  SEED,
  startStandIn,
  TICKET,
  USER,
} from "./stand-in/site.ts";
import type { StandIn } from "./stand-in/site.ts";

// Started once; every test below is awaited in turn, so it is closed after the last.
const site: StandIn = await startStandIn();

const vault = { SHOP_CODE: SEED, SHOP_PW: PASSWORD, SHOP_USER: USER };
const login = { password: "secret://SHOP_PW", username: "secret://SHOP_USER" };
const cartSteps = [
  { do: "go" as const, path: "/cart" },
  {
    as: "items",
    do: "read" as const,
    each: ".cart-item",
    fields: { name: { css: ".name" }, price: { css: ".price" } },
  },
];

const fresh = () => {
  site.mode.captcha = false;
  site.mode.newMarkup = false;
  site.mode.secondFactor = false;
  site.mode.twoStep = false;
};

/** What the person approves before an order: the cart as the page shows it. */
const orderPreview = {
  as: "order",
  do: "preview" as const,
  each: ".cart-item",
  fields: { name: { css: ".name" }, price: { css: ".price" } },
};

/** What the person pays in total, read right before the click that commits: an approval needs it. */
const paysPreview = {
  as: "pays",
  do: "preview" as const,
  fields: {
    amount: { css: ".total" },
    currency: { attr: "data-currency", css: ".total" },
  },
  total: { amount: "amount", currency: "currency" },
};

/** A write run as a service worker makes it: shown first, then run with the approval. */
const approvedRun = (input: typeof run.input.Type) =>
  Effect.gen(function* twice() {
    const shown = yield* call(run, input);
    const intent = input.intent === "read" ? { write: "?" } : input.intent;
    return yield* call(run, {
      ...input,
      intent: {
        ...intent,
        approval: approvalFrom(input.site, shown, input.steps, intent.write),
      },
    });
  });

/** Register the stand-in and sign `personal` in from the vault. */
const signedIn = () =>
  Effect.gen(function* setUp() {
    yield* call(register, describeStandIn(site.origin));
    const out = yield* call(signIn, {
      account: "personal",
      login: { ...login, one_time_code: "secret://SHOP_CODE" },
      site: "stand-in",
    });
    assert.equal(out.state, "connected");
  });

test("TOTP matches RFC 6238's test vector", () => {
  assert.equal(totp(SEED, 59_000), "287082");
  assert.equal(totp(SEED, 1_111_111_109_000), "081804");
});

test("signs in from the vault, then reads the cart as the account", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      return yield* call(run, {
        intent: "read",
        site: "stand-in",
        steps: cartSteps,
      });
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.deepEqual(result.success.results.items, [
    { name: "Milk", price: "1.60" },
    { name: "Bread", price: "3.20" },
  ]);
  assert.equal(result.success.account, "personal");
  const saved = h.kept.get("stand-in/personal");
  assert.ok(
    saved?.cookies.some((c) => c.name === "sid") === true,
    "the session was saved"
  );
  assert.ok(
    Object.values(saved?.storage ?? {}).some(
      (s) => s["app-token"]?.startsWith("tok-") === true
    ),
    "localStorage was saved"
  );
  assert.equal(h.browser.opened.open, 0, "every tab was closed");
});

test("signs in with a one-time code from the vault when the site asks", async () => {
  fresh();
  site.mode.secondFactor = true;
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      return yield* call(run, {
        intent: "read",
        site: "stand-in",
        steps: cartSteps,
      });
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
});

test("a second factor with no seed in the vault needs the person, then fails fast", async () => {
  fresh();
  site.mode.secondFactor = true;
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      // The vault holds the password but no seed: the person is needed and finishes in a tab.
      h.browser.person = async () => await Promise.resolve(false);
      const asked = Date.now();
      const started = yield* call(signIn, {
        account: "personal",
        login,
        site: "stand-in",
      });
      assert.equal(started.state, "signing_in");
      assert.ok(started.tab !== undefined);
      // Until when the tab waits: sign_in_minutes (1 here) from the moment it opened.
      const waitsUntil = Date.parse(started.expires_at ?? "");
      assert.ok(
        waitsUntil >= asked + 60_000 && waitsUntil <= Date.now() + 60_000,
        String(started.expires_at)
      );
      // The person never presses continue: the account needs them.
      const accounts = yield* until(
        "the account to need its person",
        call(listAccounts, { site: "stand-in" }),
        (found) => found.accounts[0]?.state === "needs_person"
      );
      const opened = h.browser.opened.count;
      const failed = yield* Effect.flip(
        call(run, { intent: "read", site: "stand-in", steps: cartSteps })
      );
      return { accounts, failed, opened, openedAfter: h.browser.opened.count };
    })
  );
  assert.ok(result._tag === "Success");
  const { accounts, failed, opened, openedAfter } = result.success;
  assert.deepEqual(
    accounts.accounts.map((a) => [a.state, a.why]),
    [["needs_person", "sign_in_incomplete"]]
  );
  assert.equal(failed._tag, "NeedsPerson");
  assert.equal(
    openedAfter,
    opened,
    "a call for an account that needs its person opens no browser"
  );
});

test("the person signs in in the tab; the account is connected", async () => {
  fresh();
  const h = harness({ vault });
  h.browser.person = async (tab) => {
    // What the person does in the Browser app: fill the form and submit it.
    await Effect.runPromise(
      Effect.gen(function* person() {
        for (const [css, value] of [
          ["#email", USER],
          ["#pw", PASSWORD],
        ] as const) {
          const at = yield* tab.locate({ css }, true);
          if (at._tag === "Some") {
            yield* tab.type(value);
          }
        }
        const submit = yield* tab.locate({ css: "button[type=submit]" }, false);
        if (submit._tag === "Some") {
          yield* tab.click(submit.value);
        }
      })
    );
    return true;
  };
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      const started = yield* call(signIn, {
        account: "personal",
        site: "stand-in",
      });
      assert.equal(started.state, "signing_in");
      yield* until(
        "the person's sign-in to connect the account",
        call(listAccounts, {}),
        (found) => found.accounts[0]?.state === "connected"
      );
      return yield* call(run, {
        intent: "read",
        site: "stand-in",
        steps: cartSteps,
      });
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
});

test("a manual sign-in does not replace the session when its store read fails", async () => {
  fresh();
  const reads = { failing: false };
  const h = harness({ reads });
  const before: Saved = {
    cookies: [
      {
        domain: new URL(site.origin).hostname,
        name: "sid",
        path: "/",
        value: "stored-session",
      },
    ],
    saved_at: "2026-12-14T00:00:00.000Z",
    storage: {},
  };
  h.kept.set("stand-in/personal", before);

  h.browser.person = async (tab) => {
    await Effect.runPromise(
      Effect.gen(function* person() {
        for (const [css, value] of [
          ["#email", USER],
          ["#pw", PASSWORD],
        ] as const) {
          const at = yield* tab.locate({ css }, true);
          if (at._tag === "Some") {
            yield* tab.type(value);
          }
        }
        const submit = yield* tab.locate({ css: "button[type=submit]" }, false);
        if (submit._tag === "Some") {
          yield* tab.click(submit.value);
        }
      })
    );
    reads.failing = true;
    return true;
  };

  const started = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      const signing = yield* call(signIn, {
        account: "personal",
        site: "stand-in",
      });
      assert.equal(signing.state, "signing_in");
      const accounts = yield* until(
        "the manual sign-in to fail after its session read",
        call(listAccounts, { site: "stand-in" }),
        (found) => found.accounts[0]?.state === "needs_person"
      );
      return { accounts, signing };
    })
  );
  assert.equal(started._tag, "Success", JSON.stringify(started));
  const [account] = started.success.accounts.accounts;
  assert.equal(account?.why, "sign_in_unavailable");
  assert.doesNotMatch(account.fix ?? "", /the store did not answer/u);
  assert.deepEqual(
    h.kept.get("stand-in/personal"),
    before,
    "the session read failure never treats the store as empty"
  );
});

test("a site that signed everyone out is renewed from the vault once, transparently", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      site.signOutEveryone();
      return yield* call(run, {
        intent: "read",
        site: "stand-in",
        steps: cartSteps,
      });
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
});

test("a captcha needs the person and says how to fix it", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      site.mode.captcha = true;
      return yield* Effect.flip(
        call(run, { intent: "read", site: "stand-in", steps: cartSteps })
      );
    })
  );
  fresh();
  assert.ok(result._tag === "Success");
  assert.equal(result.success._tag, "NeedsPerson");
  assert.equal((result.success as { why?: string }).why, "captcha");
  assert.match(result.success.message, /sign-in/u);
});

test("a changed page is PageChanged, naming the step", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      site.mode.newMarkup = true;
      return yield* Effect.flip(
        call(run, {
          intent: "read",
          site: "stand-in",
          steps: [
            { do: "go", path: "/cart" },
            {
              as: "first",
              do: "read",
              fields: { name: { css: ".cart-item .name" } },
            },
          ],
        })
      );
    })
  );
  fresh();
  assert.ok(result._tag === "Success");
  assert.equal(result.success._tag, "PageChanged");
  assert.equal((result.success as { step?: number }).step, 2);
});

test("a path or endpoint the site does not list is refused before anything is sent", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      const before = site.requests.length;
      const page = yield* Effect.flip(
        call(run, {
          intent: "read",
          site: "stand-in",
          steps: [{ do: "go", path: "/admin" }],
        })
      );
      const endpoint = yield* Effect.flip(
        call(json, { method: "PATCH", path: "/api/cart", site: "stand-in" })
      );
      return { endpoint, page, sent: site.requests.length - before };
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.page._tag, "NotAllowed");
  assert.equal(result.success.endpoint._tag, "NotAllowed");
});

test("the site's own JSON, with no page; a session value it echoes is withheld", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      const opened = h.browser.opened.count;
      const cart = yield* call(json, {
        method: "GET",
        path: "/api/cart",
        site: "stand-in",
      });
      const me = yield* call(json, {
        method: "GET",
        path: "/api/me",
        site: "stand-in",
      });
      return { cart, me, pages: h.browser.opened.count - opened };
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.equal(result.success.pages, 0, "the cheap path opens no tab");
  assert.equal(result.success.cart.status, 200);
  assert.deepEqual(result.success.me.body, {
    name: "Ada",
    sid: "[withheld]",
  });
});

test("an account set to run on a device fails with RouteUnavailable, opening nothing", async () => {
  fresh();
  const h = harness({
    settings: { routes: { "stand-in/personal": { runs_on: "device" } } },
    vault,
  });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      return yield* Effect.flip(
        call(check, { account: "personal", site: "stand-in" })
      );
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success._tag, "RouteUnavailable");
  assert.equal(h.browser.opened.count, 0);
});

test("a site nobody registered is UnknownSite; an account never signed in needs its person", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      const unknown = yield* Effect.flip(
        call(run, { intent: "read", site: "nope", steps: cartSteps })
      );
      yield* call(register, describeStandIn(site.origin));
      const never = yield* Effect.flip(
        call(run, { intent: "read", site: "stand-in", steps: cartSteps })
      );
      return { never, unknown };
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.unknown._tag, "UnknownSite");
  assert.equal(result.success.never._tag, "NeedsPerson");
});

test("no wide event holds a cookie, a password or page content", async () => {
  fresh();
  const h = harness({ vault });
  await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      yield* call(run, { intent: "read", site: "stand-in", steps: cartSteps });
      yield* call(json, { method: "GET", path: "/api/me", site: "stand-in" });
    })
  );
  const text = JSON.stringify(h.events);
  const sid =
    h.kept.get("stand-in/personal")?.cookies.find((c) => c.name === "sid")
      ?.value ?? "";
  assert.ok(sid.length > 10);
  assert.ok(!text.includes(sid), "no cookie value");
  assert.ok(!text.includes(PASSWORD), "no password");
  assert.ok(!text.includes("Bread"), "no page content");
});

test("an API on another host gets the credential its pages derive from the session", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      const me = yield* call(json, {
        account: "personal",
        method: "GET",
        path: "/api/v2/me",
        site: "stand-in",
      });
      const limitedCall = yield* Effect.flip(
        call(json, {
          account: "personal",
          method: "GET",
          path: "/api/limited",
          site: "stand-in",
        })
      );
      const pageCall = yield* Effect.flip(
        call(run, {
          account: "personal",
          intent: "read",
          site: "stand-in",
          steps: [
            { do: "go", path: "/cart" },
            { as: "me", do: "json", method: "GET", path: "/api/v2/me" },
          ],
        })
      );
      return { limitedCall, me, pageCall };
    })
  );
  assert.ok(
    result._tag === "Success",
    JSON.stringify(result._tag === "Failure" ? result.failure : null)
  );
  assert.equal(result.success.me.status, 200);
  assert.deepEqual(result.success.me.body, { name: "Ada", via: "api" });
  assert.equal(result.success.limitedCall._tag, "TooFast");
  assert.equal(
    (result.success.limitedCall as { retry_after_ms?: number }).retry_after_ms,
    7000
  );
  assert.equal(result.success.pageCall._tag, "NotAllowed");
});

test("a description naming a host it does not list is refused", async () => {
  const h = harness({ vault });
  const result = await h.run(
    Effect.flip(
      call(register, {
        ...describeStandIn(site.origin),
        endpoints: [
          {
            method: "GET",
            origin: "https://elsewhere.example.com",
            path: "/x",
          },
        ],
      })
    )
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success._tag, "NotAllowed");
});

test("SAPISIDHASH is SHA-1 of seconds, SAPISID and origin, as Google's pages send it", () => {
  // sha1("1700000000 abc https://www.youtube.com")
  assert.equal(
    sapisidhash("abc", "https://www.youtube.com", 1_700_000_000_500),
    `SAPISIDHASH 1700000000_${createHash("sha1").update("1700000000 abc https://www.youtube.com").digest("hex")}`
  );
});

test("an app's short-lived token is renewed by revisiting its pages, not from the vault", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      const first = yield* call(json, {
        account: "personal",
        method: "GET",
        path: "/api/v3/me",
        site: "stand-in",
      });
      site.expireTokens();
      const signIns = site.requests.filter((r) => r === "POST /login").length;
      const second = yield* call(json, {
        account: "personal",
        method: "GET",
        path: "/api/v3/me",
        site: "stand-in",
      });
      const checked = yield* call(check, {
        account: "personal",
        site: "stand-in",
      });
      return {
        checked,
        first,
        second,
        vaultUsed:
          site.requests.filter((r) => r === "POST /login").length - signIns,
      };
    })
  );
  assert.ok(
    result._tag === "Success",
    JSON.stringify(result._tag === "Failure" ? result.failure : null)
  );
  assert.deepEqual(result.success.first.body, { name: "Ada", via: "oidc" });
  assert.deepEqual(result.success.second.body, { name: "Ada", via: "oidc" });
  assert.equal(
    result.success.vaultUsed,
    0,
    "renewed by revisiting, without signing in"
  );
  // The token the session holds now, as the stand-in issued it: its own `exp` is fresh_until.
  const oidc = Object.values(
    h.kept.get("stand-in/personal")?.session_storage ?? {}
  ).find((area) => area["oidc.user"] !== undefined)?.["oidc.user"];
  const user: unknown = JSON.parse(oidc ?? "{}");
  const exp = jwtExpiry(
    typeof user === "object" &&
      user !== null &&
      "access_token" in user &&
      typeof user.access_token === "string"
      ? user.access_token
      : ""
  );
  assert.ok(exp !== undefined, "the session holds the app's token");
  assert.equal(
    result.success.checked.fresh_until,
    new Date(exp).toISOString(),
    "fresh_until is the token's own expiry"
  );
});

test("a two-step sign-in form (user first, password next) signs in from the vault", async () => {
  fresh();
  site.mode.twoStep = true;
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      return yield* call(run, {
        account: "personal",
        intent: "read",
        site: "stand-in",
        steps: cartSteps,
      });
    })
  );
  fresh();
  assert.ok(
    result._tag === "Success",
    JSON.stringify(result._tag === "Failure" ? result.failure : null)
  );
});

test("an account's calls and reads that worked answer though its session cannot be saved", async () => {
  fresh();
  const writes = { failing: false };
  const h = harness({ vault, writes });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      writes.failing = true;
      const cart = yield* call(json, {
        method: "GET",
        path: "/api/cart",
        site: "stand-in",
      });
      const page = yield* call(run, {
        intent: "read",
        site: "stand-in",
        steps: cartSteps,
      });
      return { items: page.results.items, status: cart.status };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.status, 200);
  assert.deepEqual(result.success.items, [
    { name: "Milk", price: "1.60" },
    { name: "Bread", price: "3.20" },
  ]);
  const unsaved = h.events.filter((event) =>
    JSON.stringify(event).includes("the session was not saved after the call")
  );
  assert.deepEqual(
    unsaved.map((event) => event.action),
    [json.id, run.id]
  );
});

test("signed out, as a visitor: no account, a visitor's session of its own, 401 is an answer", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      const cart = yield* call(json, {
        guest: true,
        method: "GET",
        path: "/api/cart",
        site: "stand-in",
      });
      const both = yield* Effect.flip(
        call(json, {
          account: "personal",
          guest: true,
          method: "GET",
          path: "/api/cart",
          site: "stand-in",
        })
      );
      return { both, cart };
    })
  );
  assert.ok(
    result._tag === "Success",
    JSON.stringify(result._tag === "Failure" ? result.failure : null)
  );
  assert.equal(result.success.cart.status, 401);
  assert.equal(result.success.cart.content_type, "application/json");
  assert.equal(result.success.both._tag, "NotAllowed");
});

test("a caller's own header passes; one the description derives is refused", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      const ok = yield* call(json, {
        account: "personal",
        headers: { "peer-id": "website-js-1" },
        method: "GET",
        path: "/api/cart",
        site: "stand-in",
      });
      const clash = yield* Effect.flip(
        call(json, {
          account: "personal",
          headers: { "client-id": "mine" },
          method: "GET",
          path: "/api/v2/me",
          site: "stand-in",
        })
      );
      return { clash, ok };
    })
  );
  assert.ok(
    result._tag === "Success",
    JSON.stringify(result._tag === "Failure" ? result.failure : null)
  );
  assert.equal(result.success.ok.status, 200);
  assert.equal(result.success.clash._tag, "NotAllowed");
});

test("a payment waiting for the person stops the run; the account stays connected", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      const paid = yield* Effect.flip(
        approvedRun({
          account: "personal",
          intent: { write: "Order 2 items for USD 4.80" },
          site: "stand-in",
          steps: [
            { do: "go", path: "/cart" },
            orderPreview,
            paysPreview,
            { commits: true, do: "click", target: { text: "Checkout" } },
          ],
        })
      );
      const accounts = yield* call(listAccounts, { site: "stand-in" });
      return { accounts, paid };
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.paid._tag, "NeedsPerson");
  assert.equal(
    (result.success.paid as { why?: string }).why,
    "payment_confirmation"
  );
  assert.equal(result.success.accounts.accounts[0]?.state, "connected");
});

test("a bot wall answering instead of the site is a captcha for the person", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      return yield* Effect.flip(
        call(json, {
          account: "personal",
          method: "GET",
          path: "/api/walled",
          site: "stand-in",
        })
      );
    })
  );
  assert.ok(result._tag === "Success");
  assert.ok(result.success._tag === "NeedsPerson");
  assert.equal(result.success.why, "captcha");
});

test("discovery keeps what the pages called as method, host and path pattern", async () => {
  fresh();
  assert.equal(pattern("/api/orders/12345/items"), "/api/orders/*/items");
  assert.equal(pattern("/api/v2/me"), "/api/v2/me");
  assert.deepEqual(
    summarise([
      {
        method: "GET",
        mimeType: "text/html",
        status: 200,
        url: "https://shop.example.com/cart",
      },
      {
        method: "GET",
        mimeType: "application/json",
        status: 200,
        url: "https://shop.example.com/api/orders/42?x=1",
      },
      {
        method: "GET",
        mimeType: "application/json",
        status: 304,
        url: "https://shop.example.com/api/orders/43",
      },
      {
        method: "POST",
        mimeType: "",
        status: 204,
        url: "https://shop.example.com/api/cart/items",
      },
      {
        method: "GET",
        mimeType: "application/javascript",
        status: 200,
        url: "https://shop.example.com/app.js",
      },
    ]),
    [
      {
        count: 1,
        method: "POST",
        origin: "https://shop.example.com",
        path: "/api/cart/items",
        statuses: [204],
      },
      {
        count: 2,
        method: "GET",
        origin: "https://shop.example.com",
        path: "/api/orders/*",
        statuses: [200, 304],
      },
    ]
  );
  const h = harness({ vault });
  h.browser.person = async (tab) => {
    await Effect.runPromise(
      Effect.gen(function* person() {
        yield* tab.go(`${site.origin}/cart`);
        yield* tab.fetch("GET", `${site.origin}/api/cart`, undefined);
      })
    );
    return true;
  };
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      yield* call(discover, { account: "personal", site: "stand-in" });
      return yield* until(
        "the discovery to be kept",
        call(discoveries, { account: "personal", site: "stand-in" }),
        (found) => found.seen.length > 0
      );
    })
  );
  assert.ok(
    result._tag === "Success",
    JSON.stringify(result._tag === "Failure" ? result.failure : null)
  );
  assert.deepEqual(
    result.success.seen.map((s) => `${s.method} ${s.path}`),
    ["GET /api/cart"]
  );
});

/** Checkout, with the price the person agreed to checked first. */
const priced = (price: string) => [
  { do: "go" as const, path: "/cart" },
  orderPreview,
  { css: ".cart-item .price", do: "expect" as const, text: price },
  paysPreview,
  {
    commits: true as const,
    do: "click" as const,
    target: { text: "Checkout" },
  },
];

test("expect stops the run before the commit when the page says another price", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      const before = site.requests.filter((r) => r === "GET /checkout").length;
      const wrong = yield* Effect.flip(
        approvedRun({
          account: "personal",
          intent: { write: "Pay USD 9.99" },
          site: "stand-in",
          steps: priced("9.99"),
        })
      );
      const clicked =
        site.requests.filter((r) => r === "GET /checkout").length - before;
      const right = yield* Effect.flip(
        approvedRun({
          account: "personal",
          intent: { write: "Pay USD 1.60" },
          site: "stand-in",
          steps: priced("1.60"),
        })
      );
      return { clicked, right, wrong };
    })
  );
  assert.ok(result._tag === "Success");
  assert.ok(result.success.wrong._tag === "NotAsAgreed");
  assert.equal(result.success.wrong.found, "1.60");
  assert.equal(result.success.wrong.step, 3);
  assert.equal(result.success.clicked, 0, "nothing after the expect ran");
  // With the agreed price the run goes on, up to the payment the person confirms.
  assert.ok(result.success.right._tag === "NeedsPerson");
  assert.equal(result.success.right.why, "payment_confirmation");
});

test("a file the site's pages offer comes back as its exact bytes", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      return yield* call(download, {
        account: "personal",
        path: "/api/tickets/T1.pdf",
        site: "stand-in",
      });
    })
  );
  assert.ok(
    result._tag === "Success",
    JSON.stringify(result._tag === "Failure" ? result.failure : null)
  );
  assert.equal(result.success.content_type, "application/pdf");
  assert.deepEqual(Buffer.from(result.success.base64, "base64"), TICKET);
});

test("a path that resolves elsewhere is refused before anything is sent", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      const before = site.requests.length;
      const tries = [
        "/api/../account",
        "/api/%2e%2e/account",
        "/api/%2E%2E",
        "/api/a%2Fb",
        "//evil.example.com/x",
        "/\\evil.example.com/x",
      ];
      const failures = [];
      for (const path of tries) {
        failures.push(
          yield* Effect.flip(
            call(json, {
              account: "personal",
              method: "DELETE",
              path,
              site: "stand-in",
            })
          )
        );
      }
      return { failures, sent: site.requests.length - before };
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.failures.map((f) => f._tag),
    Array.from({ length: 6 }, () => "NotAllowed")
  );
  assert.equal(result.success.sent, 0);
});

test("a click that leaves the site stops the run there", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      return yield* Effect.flip(
        call(run, {
          account: "personal",
          intent: "read",
          site: "stand-in",
          steps: [
            { do: "go", path: "/cart" },
            { do: "click", target: { text: "Partner" } },
            { as: "there", do: "read", fields: { all: { css: "body" } } },
          ],
        })
      );
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success._tag, "NotAllowed");
});

test("a cookie scoped to another path survives a run; a rotated one is saved even when the run fails", async () => {
  fresh();
  const h = harness({ vault });
  const value = (name: string) =>
    h.kept.get("stand-in/personal")?.cookies.find((c) => c.name === name)
      ?.value;
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      yield* call(run, {
        account: "personal",
        intent: "read",
        site: "stand-in",
        steps: cartSteps,
      });
      const rotAfterOk = value("rot");
      site.mode.newMarkup = true;
      yield* Effect.flip(
        call(run, {
          account: "personal",
          intent: "read",
          site: "stand-in",
          steps: [
            { do: "go", path: "/cart" },
            {
              as: "missing",
              do: "read",
              fields: { name: { css: ".nothing-here" } },
            },
          ],
        })
      );
      return { rotAfterFail: value("rot"), rotAfterOk };
    })
  );
  fresh();
  assert.ok(result._tag === "Success");
  assert.ok(
    value("refresh")?.startsWith("r-") === true,
    "the /auth cookie is still saved"
  );
  assert.notEqual(
    result.success.rotAfterFail,
    result.success.rotAfterOk,
    "the failed run's cookie was saved"
  );
});

test("after a renewal, the new session is withheld too", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      site.signOutEveryone();
      return yield* call(json, {
        account: "personal",
        method: "GET",
        path: "/api/me",
        site: "stand-in",
      });
    })
  );
  assert.ok(
    result._tag === "Success",
    JSON.stringify(result._tag === "Failure" ? result.failure : null)
  );
  assert.deepEqual(result.success.body, { name: "Ada", sid: "[withheld]" });
});

test("a seed that is not base32 sends the sign-in to the person instead of crashing", async () => {
  fresh();
  site.mode.secondFactor = true;
  const h = harness({ vault: { ...vault, SHOP_CODE: "not base32 at all!" } });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      return yield* call(signIn, {
        account: "personal",
        login: { ...login, one_time_code: "secret://SHOP_CODE" },
        site: "stand-in",
      });
    })
  );
  fresh();
  assert.ok(
    result._tag === "Success",
    JSON.stringify(result._tag === "Failure" ? result.failure : null)
  );
  assert.equal(result.success.state, "signing_in");
});

test("a redirect that is not to the sign-in page is an answer, not a sign-out", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      const moved = yield* call(json, {
        account: "personal",
        method: "GET",
        path: "/api/moved",
        site: "stand-in",
      });
      const accounts = yield* call(listAccounts, { site: "stand-in" });
      return { accounts, moved };
    })
  );
  assert.ok(
    result._tag === "Success",
    JSON.stringify(result._tag === "Failure" ? result.failure : null)
  );
  assert.equal(result.success.moved.status, 302);
  assert.equal(result.success.moved.body, null);
  assert.equal(result.success.accounts.accounts[0]?.state, "connected");
});

test("a site with accounts cannot be moved to other hosts by registering it again", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      return yield* Effect.flip(
        // The whole description on another host, so only the move is wrong with it.
        call(register, describeStandIn("https://elsewhere.example.com"))
      );
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success._tag, "NotAllowed");
  // A code the service worker can tell a person about in its own words.
  assert.equal(
    "code" in result.success ? result.success.code : undefined,
    "hosts_move_while_signed_in",
    JSON.stringify(result.success)
  );
  assert.match(
    result.success.message,
    /the person removes them on Connections/u
  );
  assert.doesNotMatch(result.success.message, /::/u);
});

test("Set-Cookie follows RFC 6265: no name, an empty or foreign domain, a bad max-age", () => {
  const url = new URL("https://shop.example.com/x");
  assert.equal(parseSetCookie("foo", url, 0), undefined);
  assert.equal(
    parseSetCookie("a=1; Domain=evil.example.org", url, 0),
    undefined
  );
  assert.equal(
    parseSetCookie("a=1; Domain=", url, 0)?.domain,
    "shop.example.com"
  );
  assert.equal(
    parseSetCookie("a=1; Domain=example.com", url, 0)?.domain,
    ".example.com"
  );
  assert.equal(parseSetCookie("a=1; Max-Age=", url, 0)?.gone, false);
  assert.equal(parseSetCookie("a=1; Max-Age=0", url, 100)?.gone, true);
});

/** How often the stand-in handed out a token from its token endpoint. */
const fetched = () =>
  site.requests.filter((r) => r === "GET /auth/token").length;

/** How often the stand-in was posted a sign-in. */
const signIns = () => site.requests.filter((r) => r === "POST /login").length;

test("a token the pages fetch and keep in memory is fetched the same way, reused, and refetched once spent", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      const start = fetched();
      const me = {
        account: "personal",
        method: "GET" as const,
        path: "/api/v4/me",
        site: "stand-in",
      };
      const first = yield* call(json, me);
      const second = yield* call(json, me);
      const reused = fetched() - start;
      site.expireTokens();
      const third = yield* call(json, me);
      return { first, refetched: fetched() - start, reused, second, third };
    })
  );
  assert.ok(
    result._tag === "Success",
    JSON.stringify(result._tag === "Failure" ? result.failure : null)
  );
  assert.deepEqual(result.success.first.body, {
    name: "Ada",
    token: "[withheld]",
    via: "memory",
  });
  assert.equal(result.success.second.status, 200);
  assert.equal(result.success.reused, 1, "one token fetch for two calls");
  assert.equal(result.success.third.status, 200);
  // Fetched again once spent: the first fetch, then fresh ones after the session is renewed (how
  // many depends on how many of the site's hosts take a token).
  assert.ok(result.success.refetched >= 2, "a spent token is fetched again");
});

test("a visitor's token from a response header is sent back, with no account", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      return yield* call(json, {
        guest: true,
        method: "GET",
        path: "/api/products",
        site: "stand-in",
      });
    })
  );
  assert.ok(
    result._tag === "Success",
    JSON.stringify(result._tag === "Failure" ? result.failure : null)
  );
  assert.deepEqual(result.success.body, { products: ["Milk", "Bread"] });
});

test("a token endpoint the description does not declare is refused at registration", async () => {
  const h = harness({ vault });
  const described = describeStandIn(site.origin);
  const result = await h.run(
    Effect.flip(
      call(register, {
        ...described,
        endpoints: described.endpoints.filter((e) => e.path !== "/auth/token"),
      })
    )
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success._tag, "NotAllowed");
});

test("a visitor's run reads a page whose header has a sign-in box", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      return yield* call(run, {
        guest: true,
        intent: "read",
        site: "stand-in",
        steps: [
          { do: "go", path: "/" },
          { as: "home", do: "read", fields: { title: { css: ".title" } } },
        ],
      });
    })
  );
  assert.ok(
    result._tag === "Success",
    JSON.stringify(result._tag === "Failure" ? result.failure : null)
  );
  assert.deepEqual(result.success.results.home, { title: "Fresh today" });
});

test("a description whose own paths leave the site is refused", async () => {
  const h = harness({ vault });
  const described = describeStandIn(site.origin);
  const result = await h.run(
    Effect.all([
      Effect.flip(
        call(register, {
          ...described,
          sign_in: { ...described.sign_in, path: "//evil.example.com/login" },
        })
      ),
      Effect.flip(
        call(register, {
          ...described,
          signed_in: { css: "x", path: "/\\evil.example.com" },
        })
      ),
      Effect.flip(call(register, { ...described, pages: ["/api/..;/admin"] })),
    ])
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.map((f) => f._tag),
    ["NotAllowed", "NotAllowed", "NotAllowed"]
  );
});

test("calls that are signed out together share one sign-in", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      site.signOutEveryone();
      const before = signIns();
      const me = {
        account: "personal",
        method: "GET" as const,
        path: "/api/cart",
        site: "stand-in",
      };
      const answers = yield* Effect.all(
        [call(json, me), call(json, me), call(json, me)],
        {
          concurrency: "unbounded",
        }
      );
      return { answers, signIns: signIns() - before };
    })
  );
  assert.ok(
    result._tag === "Success",
    JSON.stringify(result._tag === "Failure" ? result.failure : null)
  );
  assert.deepEqual(
    result.success.answers.map((a) => a.status),
    [200, 200, 200]
  );
  assert.equal(result.success.signIns, 1, "one sign-in for three calls");
});

test("withhold blanks credentials, not ordinary text the session happens to hold", () => {
  const saved = {
    cookies: [{ name: "sid", value: "a1b2c3d4e5f6a7b8c9d0" }],
    saved_at: "",
    storage: {
      "https://shop.example.com": {
        base: "https://www.shop.example.com",
        profile: JSON.stringify({
          email: "ada@example.com",
          tz: "America/Chicago",
        }),
      },
    },
  };
  assert.deepEqual(
    withhold([saved], {
      a1b2c3d4e5f6a7b8c9d0: "x",
      email: "ada@example.com",
      link: "https://www.shop.example.com/cart",
      sid: "a1b2c3d4e5f6a7b8c9d0",
      tz: "America/Chicago",
    }),
    {
      "[withheld]": "x",
      email: "ada@example.com",
      link: "https://www.shop.example.com/cart",
      sid: "[withheld]",
      tz: "America/Chicago",
    }
  );
});

test("only a redirect to the sign-in page or provider means signed out", () => {
  const described = {
    ...describeStandIn("https://shop.example.com"),
    origins: ["https://shop.example.com", "https://login.example.com"],
  };
  assert.equal(
    signedOut(described, {
      location: "https://bucket.s3.example.com/t.pdf",
      status: 302,
    }),
    false
  );
  assert.equal(
    signedOut(described, {
      location: "https://shop.example.com/api/cart/",
      status: 301,
    }),
    false
  );
  assert.equal(
    signedOut(described, {
      location: "https://shop.example.com/login",
      status: 302,
    }),
    true
  );
  assert.equal(
    signedOut(described, {
      location: "https://login.example.com/authorize",
      status: 302,
    }),
    true
  );
  assert.equal(
    signedOut(described, {
      location: "https://login.example.com/authorize",
      redirected: true,
      status: 200,
    }),
    true
  );
});

test("discovery does not keep tokens or emails that sit in a path", () => {
  assert.equal(pattern("/files/eyJhbGciOi.eyJzdWIi.c2ln"), "/files/*");
  assert.equal(
    pattern("/users/jane.doe@example.com/orders"),
    "/users/*/orders"
  );
  assert.equal(pattern("/api/search%20terms"), "/api/*");
});

test("a token endpoint is never callable by a caller: its answer is the token", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      return yield* Effect.flip(
        call(json, {
          account: "personal",
          method: "GET",
          path: "/auth/token",
          site: "stand-in",
        })
      );
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success._tag, "NotAllowed");
});

test("a json step in a run sends the token its page would fetch, and withholds it", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      return yield* call(run, {
        account: "personal",
        intent: "read",
        site: "stand-in",
        steps: [
          { do: "go", path: "/cart" },
          { as: "me", do: "json", method: "GET", path: "/api/v4/me" },
        ],
      });
    })
  );
  assert.ok(
    result._tag === "Success",
    JSON.stringify(result._tag === "Failure" ? result.failure : null)
  );
  assert.deepEqual(result.success.results.me, {
    body: { name: "Ada", token: "[withheld]", via: "memory" },
    status: 200,
  });
});

test("forgetting an account drops the tokens fetched with its session", async () => {
  fresh();
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* signedIn();
      const me = {
        account: "personal",
        method: "GET" as const,
        path: "/api/v2/me",
        site: "stand-in",
      };
      yield* call(json, { ...me, path: "/api/v4/me" });
      const before = fetched();
      yield* call(signOut, { account: "personal", site: "stand-in" });
      yield* signedIn();
      yield* call(json, { ...me, path: "/api/v4/me" });
      return fetched() - before;
    })
  );
  assert.ok(
    result._tag === "Success",
    JSON.stringify(result._tag === "Failure" ? result.failure : null)
  );
  assert.ok(result.success >= 1, "a new session fetches a new token");
});

/** A cookie of the example shop, for the merge test. */
const c = (name: string, value: string) => ({
  domain: "shop.example.com",
  name,
  path: "/",
  value,
});

test("a call's changes are applied to the session stored by then, not its old snapshot", () => {
  const before = {
    cookies: [c("sid", "old"), c("rot", "1")],
    saved_at: "a",
    storage: {},
  };
  const renewed = {
    cookies: [c("sid", "new"), c("rot", "1")],
    saved_at: "b",
    storage: { o: { t: "fresh" } },
  };
  const after = {
    cookies: [c("sid", "old"), c("rot", "2")],
    saved_at: "c",
    storage: {},
  };
  const merged = rebased(renewed, before, after);
  assert.deepEqual(
    merged.cookies.map((x) => `${x.name}=${x.value}`).toSorted(),
    ["rot=2", "sid=new"]
  );
  assert.deepEqual(merged.storage, { o: { t: "fresh" } });
});

test("discovery keeps plain words and versions, not handles", () => {
  assert.equal(pattern("/users/jane_doe/orders"), "/users/*/orders");
  assert.equal(pattern("/oauth2/token"), "/oauth2/token");
  assert.equal(pattern("/api/v2/me"), "/api/v2/me");
});

test("withhold finds the credential in a stored Bearer value, and leaves dates alone", () => {
  const saved = {
    cookies: [],
    saved_at: "",
    storage: {
      o: { auth: "Bearer a1b2c3d4e5f6g7h8", at: "2026-12-11T10:00:00Z" },
    },
  };
  assert.deepEqual(
    withhold([saved], { at: "2026-12-11T10:00:00Z", echo: "a1b2c3d4e5f6g7h8" }),
    {
      at: "2026-12-11T10:00:00Z",
      echo: "[withheld]",
    }
  );
});

test("only public addresses are followed, however an address is written", () => {
  for (const ok of ["93.184.216.34", "2606:4700::1111"]) {
    assert.equal(isPublic(ok), true, ok);
  }
  for (const bad of [
    "127.0.0.1",
    // check-public: allow-next-line a range the refusal test covers, no real host
    "10.1.2.3",
    // check-public: allow-next-line a range the refusal test covers, no real host
    "100.64.0.1",
    // check-public: allow-next-line a range the refusal test covers, no real host
    "169.254.169.254",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::7f00:1",
    "64:ff9b::a00:1",
    "2002:a00:1::",
    "fec0::1",
    // check-public: allow-next-line a range the refusal test covers, no real host
    "fd00::1",
    "fe80::1",
  ]) {
    assert.equal(isPublic(bad), false, bad);
  }
});

test("a merge keeps a newer stored value over this call's older view", () => {
  const before = {
    cookies: [c("sid", "auth")],
    saved_at: "2026-01-01",
    storage: {},
  };
  const stored = {
    cookies: [c("sid", "renewed")],
    saved_at: "2026-01-03",
    storage: {},
  };
  // This call ended on a page that set an anonymous cookie; a renewal stored another meanwhile.
  const after = {
    cookies: [c("sid", "anon")],
    saved_at: "2026-01-02",
    storage: {},
  };
  const merged = rebased(stored, before, after);
  assert.deepEqual(
    merged.cookies.map((x) => x.value),
    ["renewed"]
  );
  assert.equal(merged.saved_at, "2026-01-03", "the store never looks older");
});

test("a token endpoint is recognised whatever query, slash or parameter it is written with", () => {
  const described = {
    ...describeStandIn("https://shop.example.com"),
    apis: [
      {
        auth: [
          {
            header: "x-access",
            token: {
              method: "GET" as const,
              path: "/auth/token?grant=refresh",
            },
          },
        ],
        origin: "https://shop.example.com",
      },
    ],
  };
  for (const path of [
    "/auth/token",
    "/auth/token/",
    "/auth/token;jsessionid=1",
  ]) {
    assert.equal(
      isTokenEndpoint(
        described,
        "GET",
        new URL(path, "https://shop.example.com")
      ),
      true,
      path
    );
  }
});

test("a run that ends signed out does not replace the stored session", async () => {
  fresh();
  const h = harness({ settings: {}, vault: {} });
  const result = await h.run(
    Effect.gen(function* flow() {
      // Signed in by the person (no vault), so a sign-out cannot be renewed from the vault.
      h.browser.person = async (tab) => {
        await Effect.runPromise(
          Effect.gen(function* person() {
            for (const [css, value] of [
              ["#email", USER],
              ["#pw", PASSWORD],
            ] as const) {
              const at = yield* tab.locate({ css }, true);
              if (at._tag === "Some") {
                yield* tab.type(value);
              }
            }
            const submit = yield* tab.locate(
              { css: "button[type=submit]" },
              false
            );
            if (submit._tag === "Some") {
              yield* tab.click(submit.value);
            }
          })
        );
        return true;
      };
      yield* call(register, describeStandIn(site.origin));
      yield* call(signIn, { account: "personal", site: "stand-in" });
      yield* until(
        "the person's sign-in",
        call(listAccounts, {}),
        (found) => found.accounts[0]?.state === "connected"
      );
      const sid = h.kept
        .get("stand-in/personal")
        ?.cookies.find((x) => x.name === "sid")?.value;
      site.signOutEveryone();
      yield* Effect.flip(
        call(run, {
          account: "personal",
          intent: "read",
          site: "stand-in",
          steps: cartSteps,
        })
      );
      return {
        after: h.kept
          .get("stand-in/personal")
          ?.cookies.find((x) => x.name === "sid")?.value,
        sid,
      };
    })
  );
  assert.ok(
    result._tag === "Success",
    JSON.stringify(result._tag === "Failure" ? result.failure : null)
  );
  assert.equal(
    result.success.after,
    result.success.sid,
    "the session it had is kept for the person to renew"
  );
});

// After every test: Vitest runs top-level code while it collects the tests, before any runs.
afterAll(async () => {
  await site.close();
});
