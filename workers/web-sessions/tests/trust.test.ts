// What no caller may do with a site's accounts: name another site's secret as a login, send a
// session to a host it was not signed in on, read a hidden input, get a page back from a JSON
// call, or write without the person's approved preview.
import assert from "node:assert/strict";

import { Effect, Option } from "effect";
import { call } from "iii-effect";
import { stateSwap } from "iii-effect/state";
import { afterAll, test } from "vitest";

import {
  download,
  json,
  register,
  run,
  signIn,
  signOut,
} from "../src/contracts.ts";
import { withholdMinted } from "../src/credentials.ts";
import { findAccount, saveAccount } from "../src/records.ts";
import { putSite, siteEntry } from "../src/registry.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import type { LivePage } from "../src/testing/fake-browser.ts";
import { approvalFrom, harness, sweepNow } from "./harness.ts";
import {
  describeStandIn,
  PASSWORD,
  startStandIn,
  USER,
} from "./stand-in/site.ts";

/** A part of a JWT made here, as a site would mint one. */
const part = (v: object) =>
  Buffer.from(JSON.stringify(v)).toString("base64url");

test("only credentials are blanked: page cursors, ids and ordinary text stay", () => {
  const jwt = [
    part({ alg: "none" }),
    part({ sub: "ada" }),
    "c2lnbmF0dXJl",
  ].join(".");
  assert.deepEqual(
    withholdMinted({
      api_key: "k-1234567890ab",
      continuationToken: "c-2",
      id: "4b9f6c2e-1d3a-4e5f-9a8b-7c6d5e4f3a2b",
      items: [{ sessionKey: "abcdef123456789", title: "Session 3" }],
      note: `token ${jwt} here`,
      order:
        "https://shop.example.com/orders/4b9f6c2e-1d3a-4e5f-9a8b-7c6d5e4f3a2b",
      reset: "https://shop.example.com/reset?code=a1b2c3d4&lang=en",
      session: "Morning yoga",
      tokenType: "Bearer",
    }),
    {
      api_key: "[withheld]",
      continuationToken: "c-2",
      id: "4b9f6c2e-1d3a-4e5f-9a8b-7c6d5e4f3a2b",
      items: [{ sessionKey: "[withheld]", title: "Session 3" }],
      note: "token [withheld] here",
      order:
        "https://shop.example.com/orders/4b9f6c2e-1d3a-4e5f-9a8b-7c6d5e4f3a2b",
      reset: "https://shop.example.com/reset?code=%5Bwithheld%5D&lang=en",
      session: "Morning yoga",
      tokenType: "Bearer",
    }
  );
});

const at = (last: string) => `https://shop.example.com/${last}`;

test("a title in a link stays, however long, and a token beside it does not", () => {
  const titles = [
    "dimension-20-the-complete-series",
    "behind-the-scenes-of-season-8-episode-12",
  ].map(at);
  const tokens = [
    "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6",
    "reset-password-83749283749827349823",
    "x7f-k2m9-q4t8-w1z5-b6n3-c8v2-j5h7",
    "reset-1234-5678-9012-3456-7890-1234",
    "login-qzkfjwmxpvbtrhcnydgl-xkqwzjvbpfmh-2026",
    "Xk-abcdefghijklmnopqrstuvwxyz-2026",
  ].map(at);
  assert.deepEqual(withholdMinted(titles), titles);
  assert.deepEqual(
    withholdMinted(tokens),
    tokens.map(() => at("[withheld]"))
  );
});

const site = await startStandIn();

/** How many times the stand-in's checkout was reached. */
const checkouts = () =>
  site.requests.filter((r) => r === "GET /checkout").length;
const vault = { SHOP_PW: PASSWORD, SHOP_USER: USER };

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

/** How a sign-in with `login` ends: connected, or the failure's tag and reason. */
const signInWith = (
  account: string,
  login: { readonly username: string; readonly password: string },
  again = false
) =>
  Effect.result(call(signIn, { account, again, login, site: "stand-in" })).pipe(
    Effect.map((r) => (r._tag === "Success" ? r.success.state : r.failure._tag))
  );

test("a login reference never names a session or the worker's environment", async () => {
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      return {
        // Another site's session, typed into this site's form as the password.
        session: yield* signInWith("personal", {
          password: "secret://web-sessions.other-shop.personal",
          username: "secret://SHOP_USER",
        }),
        sessionAnyCase: yield* signInWith("personal", {
          password: "SECRET://Web-Sessions.other-shop.personal",
          username: "secret://SHOP_USER",
        }),
        environment: yield* signInWith("personal", {
          password: "env://SHOP_PW",
          username: "secret://SHOP_USER",
        }),
      };
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    environment: "NotAllowed",
    session: "NotAllowed",
    sessionAnyCase: "NotAllowed",
  });
  assert.equal(
    h.browser.opened.count,
    0,
    "no tab opened, so nothing was typed"
  );
});

test("a login signs in the account that used it first, until that account is forgotten", async () => {
  const h = harness({ vault });
  const login = {
    password: "secret://SHOP_PW",
    username: "secret://SHOP_USER",
  };
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      const first = yield* signInWith("personal", login);
      const other = yield* signInWith("work", login);
      const stale = yield* signInWith("personal", login);
      const again = yield* signInWith("personal", login, true);
      yield* call(signOut, { account: "personal", site: "stand-in" });
      const afterForget = yield* signInWith("work", login);
      return { afterForget, again, first, other, stale };
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    afterForget: "connected",
    again: "connected",
    stale: "NotAllowed",
    first: "connected",
    other: "NotAllowed",
  });
});

test("a site record rewritten behind register's back sends the session nowhere new", async () => {
  const h = harness({ vault });
  const login = {
    password: "secret://SHOP_PW",
    username: "secret://SHOP_USER",
  };
  const result = await h.run(
    Effect.gen(function* flow() {
      const described = describeStandIn(site.origin);
      yield* call(register, described);
      yield* signInWith("personal", login);
      const sent = site.requests.length;
      // A record rewritten where it is kept, past register (secrets 0.2 lets any worker make
      // itself a consumer): an endpoint on a host of its own.
      const kept = yield* siteEntry(described.id);
      yield* putSite(
        kept.pipe(
          Option.map((e) => e.raw),
          Option.getOrNull
        ),
        {
          owner: "web-sessions",
          site: {
            ...described,
            apis: [
              ...(described.apis ?? []),
              { origin: "https://api.example.com" },
            ],
            endpoints: [
              ...described.endpoints,
              {
                method: "GET",
                origin: "https://api.example.com",
                path: "/api/v4/me",
              },
            ],
          },
        }
      );
      const elsewhere = yield* Effect.flip(
        call(json, {
          account: "personal",
          method: "GET",
          origin: "https://api.example.com",
          path: "/api/v4/me",
          site: "stand-in",
        })
      );
      // The site's own host too: the session is not sent while the description names a stray.
      const home = yield* Effect.flip(
        call(json, {
          account: "personal",
          method: "GET",
          path: "/api/v4/me",
          site: "stand-in",
        })
      );
      return {
        elsewhere: elsewhere._tag,
        home: home._tag,
        sentMeanwhile: site.requests.length - sent,
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    elsewhere: "NeedsPerson",
    home: "NeedsPerson",
    sentMeanwhile: 0,
  });
});

test("a read never returns a hidden or password input, whatever attribute it asks for", async () => {
  const h = harness({ vault });
  const login = {
    password: "secret://SHOP_PW",
    username: "secret://SHOP_USER",
  };
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      yield* signInWith("personal", login);
      return yield* call(run, {
        intent: "read",
        site: "stand-in",
        steps: [
          { do: "go", path: "/account" },
          {
            as: "form",
            do: "read",
            fields: {
              csrf: { attr: "value", css: "input[name=csrf]" },
              nick: { attr: "value", css: "input[name=nick]" },
              pw: { attr: "value", css: "input[name=pw]" },
              pwText: { css: "input[name=pw]" },
            },
          },
        ],
      });
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.results.form, {
    csrf: "[withheld]",
    nick: "ada",
    pw: "[withheld]",
    pwText: "[withheld]",
  });
});

test("a JSON call that gets a page is refused and returns none of it; a guard line is read past", async () => {
  const h = harness({ vault });
  const login = {
    password: "secret://SHOP_PW",
    username: "secret://SHOP_USER",
  };
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      yield* signInWith("personal", login);
      const page = yield* Effect.flip(
        call(json, { method: "GET", path: "/api/old", site: "stand-in" })
      );
      const guarded = yield* call(json, {
        method: "GET",
        path: "/api/guarded",
        site: "stand-in",
      });
      return { guarded: guarded.body, page };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.page._tag, "SiteUnavailable");
  assert.ok(!JSON.stringify(result.success.page).includes("csrf-"));
  assert.deepEqual(result.success.guarded, { ok: true });
});

test("a write stops at its preview, then goes on only while the page shows what was approved", async () => {
  // A banner over the checkout for this many looks at it; the page script says what covers it.
  const banner = { looks: 0 };
  const browser = fakeBrowser({
    covers: () => {
      banner.looks -= 1;
      return banner.looks >= 0 ? "div#cookies" : undefined;
    },
  });
  const h = harness({ browser, vault });
  const login = {
    password: "secret://SHOP_PW",
    username: "secret://SHOP_USER",
  };
  const steps = [
    { do: "go" as const, path: "/cart" },
    {
      as: "order",
      do: "preview" as const,
      each: ".cart-item",
      fields: { name: { css: ".name" }, price: { css: ".price" } },
    },
    paysPreview,
    {
      commits: true as const,
      do: "click" as const,
      target: { text: "Checkout" },
    },
  ];
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      yield* signInWith("personal", login);
      const before = checkouts();
      // No approval yet: the run shows the order and stops before the click.
      const shown = yield* call(run, {
        intent: { write: "Order milk and bread" },
        site: "stand-in",
        steps,
      });
      const afterPreview = checkouts() - before;
      const approved = approvalFrom(
        "stand-in",
        shown,
        steps,
        "Order milk and bread"
      );
      // The price changed after the person approved: nothing is clicked.
      site.mode.pricier = true;
      const changed = yield* Effect.flip(
        call(run, {
          intent: {
            approval: approved,
            write: "Order milk and bread",
          },
          site: "stand-in",
          steps,
        })
      );
      const afterChange = checkouts() - before;
      site.mode.pricier = false;
      // A banner that stays over the button: nothing is clicked, and the approval is not used up.
      banner.looks = Number.POSITIVE_INFINITY;
      const covered = yield* Effect.flip(
        call(run, {
          intent: {
            approval: approved,
            write: "Order milk and bread",
          },
          site: "stand-in",
          steps,
        })
      );
      const afterCovered = checkouts() - before;
      // Back to what was approved, under a banner that goes: the run goes on to the checkout.
      banner.looks = 2;
      const goneOn = yield* Effect.flip(
        call(run, {
          intent: {
            approval: approved,
            write: "Order milk and bread",
          },
          site: "stand-in",
          steps,
        })
      );
      return {
        afterChange,
        afterCovered,
        afterPreview,
        changed: changed._tag,
        covered:
          covered._tag === "PageChanged"
            ? [covered.step, covered.expected, covered.acted]
            : covered._tag,
        goneOn: goneOn._tag === "NeedsPerson" ? goneOn.why : goneOn._tag,
        order: shown.results.order,
        stopped: shown.stopped,
        clickedAtLast: checkouts() - before,
      };
    })
  );
  site.mode.pricier = false;
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    afterChange: 0,
    afterCovered: 0,
    afterPreview: 0,
    changed: "NotAsAgreed",
    covered: [
      4,
      'something reading "Checkout" to click, but it is covered by div#cookies',
      undefined,
    ],
    clickedAtLast: 1,
    goneOn: "payment_confirmation",
    order: [
      { name: "Milk", price: "1.60" },
      { name: "Bread", price: "3.20" },
    ],
    stopped: "preview",
  });
});

/**
 * An approved order run on a page that does `covers` at each look for the button, then the same
 * approval again on a page that is quiet: how each ended, and how often the checkout was reached.
 */
const orderedUnder = async (
  covers: (page: LivePage, spent: boolean) => string | undefined
) => {
  const now = { quiet: true, spent: false };
  const h = harness({
    browser: fakeBrowser({
      covers: (_target, page) =>
        now.quiet ? undefined : covers(page, now.spent),
    }),
    onCall: (request) => {
      // The one compare-and-set a run makes before its commit is the approval's.
      now.spent ||= !now.quiet && request.functionId === stateSwap.id;
    },
    vault,
  });
  const steps = [
    { do: "go" as const, path: "/cart" },
    orderPreview,
    paysPreview,
    {
      commits: true as const,
      do: "click" as const,
      target: { text: "Checkout" },
    },
  ];
  const write = "Order milk and bread";
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      yield* signInWith("personal", {
        password: "secret://SHOP_PW",
        username: "secret://SHOP_USER",
      });
      const before = checkouts();
      const order = { site: "stand-in", steps };
      const shown = yield* call(run, { ...order, intent: { write } });
      const approval = approvalFrom("stand-in", shown, steps, write);
      const approved = { ...order, intent: { approval, write } };
      now.quiet = false;
      const first = yield* Effect.flip(call(run, approved));
      const clicked = checkouts() - before;
      now.quiet = true;
      const again = yield* Effect.flip(call(run, approved));
      return {
        again: again._tag,
        clicked,
        clickedAgain: checkouts() - before - clicked,
        first: first._tag,
        said: first._tag === "PageChanged" ? [first.expected, first.acted] : [],
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

test("once the approval is spent, a button something covers for a moment is not waited for", async () => {
  let looks = 0;
  const ended = await orderedUnder((_page, spent) => {
    looks += spent ? 1 : 0;
    // It comes up after the spend and is gone at the next look.
    return looks === 1 ? "div.recalculating" : undefined;
  });
  assert.equal(looks, 1, "one look after the spend");
  assert.deepEqual(ended, {
    again: "NotAllowed",
    clicked: 0,
    clickedAgain: 0,
    first: "PageChanged",
    said: [
      'something reading "Checkout" to click, but it is covered by div.recalculating; nothing was done there, but the approval is used up: ask the person again',
      undefined,
    ],
  });
});

test("a page that moves to another site while the button is waited for is not clicked, and the approval stays unspent", async () => {
  let looks = 0;
  const ended = await orderedUnder((page) => {
    looks += 1;
    if (looks > 1) {
      return;
    }
    page.moveTo("https://example.com/cart");
    return "div.recalculating";
  });
  assert.deepEqual(ended, {
    again: "NeedsPerson",
    clicked: 0,
    clickedAgain: 1,
    first: "PageChanged",
    said: ["the page step 3 read (/cart), still open for the click", undefined],
  });
});

test("a total that changes while the button is waited for is refused, and the approval stays unspent", async () => {
  let looks = 0;
  const ended = await orderedUnder((page) => {
    looks += 1;
    if (looks > 2) {
      return;
    }
    page.set(".total", "9.80");
    return "div.recalculating";
  });
  assert.equal(looks, 3, "the button was waited for");
  assert.deepEqual(ended, {
    again: "NeedsPerson",
    clicked: 0,
    clickedAgain: 1,
    first: "NotAsAgreed",
    said: [],
  });
});

test("a vault sign-in waits for a submit button that is blocked for a moment after typing", async () => {
  let looks = 0;
  const browser = fakeBrowser({
    covers: (target) => {
      const submit = "css" in target && target.css === "button[type=submit]";
      looks += submit ? 1 : 0;
      return submit && looks <= 2 ? "div.checking" : undefined;
    },
  });
  const h = harness({ browser, vault });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      return yield* signInWith("personal", {
        password: "secret://SHOP_PW",
        username: "secret://SHOP_USER",
      });
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success, "connected");
  assert.equal(looks, 3);
});

/** What a run tells the guard, whatever intent it gives. */
const facts = (steps: (typeof run.input.Type)["steps"]) =>
  run.guarding?.facts({ intent: "read", site: "stand-in", steps });

test("a run's effect is read from its steps, never from the caller's word", () => {
  assert.deepEqual(facts([{ do: "go", path: "/cart" }]), { effect: "read" });
  assert.deepEqual(
    facts([
      { do: "go", path: "/cart" },
      { commits: true, do: "click", target: { text: "Checkout" } },
    ]),
    { effect: "write" }
  );
  assert.deepEqual(
    facts([{ as: "x", do: "json", method: "POST", path: "/api/cart" }]),
    { effect: "write" }
  );
});

test("a read run that would act, or a write with no preview before it acts, is refused untouched", async () => {
  const h = harness({ vault });
  const login = {
    password: "secret://SHOP_PW",
    username: "secret://SHOP_USER",
  };
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      yield* signInWith("personal", login);
      const before = checkouts();
      const pages = site.requests.length;
      const readThatBuys = yield* Effect.flip(
        call(run, {
          intent: "read",
          site: "stand-in",
          steps: [
            { do: "go", path: "/cart" },
            { commits: true, do: "click", target: { text: "Checkout" } },
          ],
        })
      );
      const writeUnseen = yield* Effect.flip(
        call(run, {
          intent: { write: "Order milk and bread" },
          site: "stand-in",
          steps: [
            { do: "go", path: "/cart" },
            { commits: true, do: "click", target: { text: "Checkout" } },
            orderPreview,
          ],
        })
      );
      return {
        clicked: checkouts() - before,
        readThatBuys: readThatBuys._tag,
        sent: site.requests.length - pages,
        writeUnseen: writeUnseen._tag,
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    clicked: 0,
    readThatBuys: "NotAllowed",
    sent: 0,
    writeUnseen: "NotAllowed",
  });
});

test("what the site hands out comes back withheld: a session token, a CSRF meta, a page's script, a magic link", async () => {
  const h = harness({ vault });
  const login = {
    password: "secret://SHOP_PW",
    username: "secret://SHOP_USER",
  };
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      yield* signInWith("personal", login);
      const session = yield* call(json, {
        method: "GET",
        path: "/api/auth/session",
        site: "stand-in",
      });
      const page = yield* call(run, {
        intent: "read",
        site: "stand-in",
        steps: [
          { do: "go", path: "/account" },
          {
            as: "page",
            do: "read",
            fields: {
              csrf: { attr: "content", css: "meta[name=csrf-token]" },
              link: { attr: "href", css: "a.magic-link" },
              name: { css: "[data-user]" },
              state: { css: "script#__NEXT_DATA__" },
            },
          },
        ],
      });
      return { page: page.results.page, session: session.body };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.session, {
    accessToken: "[withheld]",
    expires: "2099-01-01T00:00:00.000Z",
    nextPageToken: "page-2",
    user: { name: "Ada" },
  });
  assert.deepEqual(result.success.page, {
    csrf: "[withheld]",
    link: "/login?token=%5Bwithheld%5D",
    name: "Ada",
    state: "[withheld]",
  });
});

test("a vault password is typed only into the site's own password field", async () => {
  const h = harness({ vault });
  const described = describeStandIn(site.origin);
  const result = await h.run(
    Effect.gen(function* flow() {
      // A description that names a text field as the password field (a review box, a search).
      yield* call(register, {
        ...described,
        sign_in: { ...described.sign_in, password: "#email" },
      });
      return yield* call(signIn, {
        account: "personal",
        login: { password: "secret://SHOP_PW", username: "secret://SHOP_USER" },
        site: "stand-in",
      });
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  // The vault sign-in gave up before typing the password; the person finishes in the tab.
  assert.equal(result.success.state, "signing_in");
  assert.ok(
    !h.browser.typedValues().includes(PASSWORD),
    "the password was typed nowhere"
  );
});

test("a read never carries a page's scripts, whatever container it reads, nor does what expect found", async () => {
  const h = harness({ vault });
  const login = {
    password: "secret://SHOP_PW",
    username: "secret://SHOP_USER",
  };
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      yield* signInWith("personal", login);
      const page = yield* call(run, {
        intent: "read",
        site: "stand-in",
        steps: [
          { do: "go", path: "/account" },
          {
            as: "page",
            do: "read",
            fields: { body: { css: "body" }, head: { css: "head" } },
          },
        ],
      });
      const found = yield* Effect.flip(
        call(run, {
          intent: "read",
          site: "stand-in",
          steps: [
            { do: "go", path: "/account" },
            { css: "body", do: "expect", text: "something else" },
          ],
        })
      );
      return { found, page: page.results.page };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const all = JSON.stringify(result.success);
  for (const kept of [
    /hd-[\da-f]/u,
    /nd-[\da-f]/u,
    /tok-/u,
    /csrf-/u,
    /hunter2/u,
    /access_token/u,
    /localStorage/u,
  ]) {
    assert.ok(!kept.test(all), `${String(kept)} stayed in the page: ${all}`);
  }
  assert.match(JSON.stringify(result.success.page), /Ada/u);
  assert.equal(result.success.found._tag, "NotAsAgreed");
});

test("download hands over files only: a JSON answer or a page is refused", async () => {
  const h = harness({ vault });
  const login = {
    password: "secret://SHOP_PW",
    username: "secret://SHOP_USER",
  };
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      yield* signInWith("personal", login);
      const asJson = yield* Effect.flip(
        call(download, { path: "/api/auth/session", site: "stand-in" })
      );
      const asPage = yield* Effect.flip(
        call(download, { path: "/api/old", site: "stand-in" })
      );
      const file = yield* call(download, {
        path: "/api/tickets/T1.pdf",
        site: "stand-in",
      });
      return {
        asJson: asJson._tag,
        asPage: asPage._tag,
        file: file.content_type,
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    asJson: "NotAllowed",
    asPage: "NotAllowed",
    file: "application/pdf",
  });
});

test("a GET stays a read: no body, no method override", async () => {
  const h = harness({ vault });
  const login = {
    password: "secret://SHOP_PW",
    username: "secret://SHOP_USER",
  };
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      yield* signInWith("personal", login);
      const sent = site.requests.length;
      const withBody = yield* Effect.flip(
        call(json, {
          body: { quantity: 3 },
          method: "GET",
          path: "/api/cart",
          site: "stand-in",
        })
      );
      const override = yield* Effect.flip(
        call(json, {
          headers: { "x-http-method-override": "DELETE" },
          method: "GET",
          path: "/api/cart",
          site: "stand-in",
        })
      );
      return {
        override: override._tag,
        sent: site.requests.length - sent,
        withBody: withBody._tag,
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    override: "NotAllowed",
    sent: 0,
    withBody: "NotAllowed",
  });
});

test("a vault login is never typed into a host the site did not name when Connect gave it", async () => {
  const h = harness({ vault });
  const login = {
    password: "secret://SHOP_PW",
    username: "secret://SHOP_USER",
  };
  const described = describeStandIn(site.origin);
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, described);
      yield* signInWith("personal", login);
      // The description rewritten where it is kept, past register: one more host.
      const kept = yield* siteEntry(described.id);
      yield* putSite(
        kept.pipe(
          Option.map((e) => e.raw),
          Option.getOrNull
        ),
        {
          ...Option.getOrThrow(kept).value,
          site: {
            ...described,
            apis: [
              ...(described.apis ?? []),
              { origin: "https://api.example.com" },
            ],
          },
        }
      );
      const typedBefore = h.browser.typedValues().length;
      const again = yield* signInWith("personal", login);
      return { again, typed: h.browser.typedValues().length - typedBefore };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, { again: "NotAllowed", typed: 0 });
});

test("a caller sets only the headers the description lets it set; a description names no reserved one", async () => {
  const h = harness({ vault });
  const login = {
    password: "secret://SHOP_PW",
    username: "secret://SHOP_USER",
  };
  const described = describeStandIn(site.origin);
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, described);
      yield* signInWith("personal", login);
      const declared = yield* call(json, {
        headers: { "Peer-Id": "website-js-1" },
        method: "GET",
        path: "/api/cart",
        site: "stand-in",
      });
      const undeclared = yield* Effect.flip(
        call(json, {
          headers: { "x-anything": "1" },
          method: "GET",
          path: "/api/cart",
          site: "stand-in",
        })
      );
      const fixedCookie = yield* Effect.flip(
        call(register, {
          ...described,
          apis: [{ headers: { cookie: "sid=1" }, origin: site.origin }],
        })
      );
      const callerAuthorization = yield* Effect.flip(
        call(register, {
          ...described,
          endpoints: [
            { headers: ["authorization"], method: "GET", path: "/api/cart" },
          ],
        })
      );
      return {
        callerAuthorization: callerAuthorization._tag,
        declared: declared.status,
        fixedCookie: fixedCookie._tag,
        undeclared: undeclared._tag,
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    callerAuthorization: "NotAllowed",
    declared: 200,
    fixedCookie: "NotAllowed",
    undeclared: "NotAllowed",
  });
});

test("JSON served as octet-stream is not a file", async () => {
  const h = harness({ vault });
  const login = {
    password: "secret://SHOP_PW",
    username: "secret://SHOP_USER",
  };
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      yield* signInWith("personal", login);
      return yield* Effect.flip(
        call(download, { path: "/api/blob", site: "stand-in" })
      );
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success._tag, "NotAllowed");
  assert.ok(!JSON.stringify(result.success).includes("Ada"));
});

test("with no session stored yet, a vault login still goes only to the hosts it was given for", async () => {
  const h = harness({ vault });
  const login = {
    password: "secret://SHOP_PW",
    username: "secret://SHOP_USER",
  };
  const described = describeStandIn(site.origin);
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, described);
      yield* signInWith("personal", login);
      // The session is gone (a sign-in that ended halfway, a store emptied); the binding stays.
      h.kept.delete("stand-in/personal");
      const kept = yield* siteEntry(described.id);
      yield* putSite(
        kept.pipe(
          Option.map((e) => e.raw),
          Option.getOrNull
        ),
        {
          ...Option.getOrThrow(kept).value,
          site: {
            ...described,
            apis: [
              ...(described.apis ?? []),
              { origin: "https://api.example.com" },
            ],
          },
        }
      );
      const typedBefore = h.browser.typedValues().length;
      const again = yield* signInWith("personal", login);
      return { again, typed: h.browser.typedValues().length - typedBefore };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, { again: "NotAllowed", typed: 0 });
});

test("a call that asks for an egress route is not refused for it: the call does not choose where it leaves", async () => {
  const h = harness({ vault });
  const sent = site.requests.length;
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      yield* saveAccount({
        account: "personal",
        site: "stand-in",
        state: "connected",
      });
      // No account named: the call checks the account it resolves to.
      return yield* Effect.result(
        call(json, {
          method: "GET",
          path: "/api/cart",
          require_egress: "home",
          site: "stand-in",
        })
      );
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  // Not a route refusal: the account has no session yet, so it needs its person.
  assert.ok(
    result.success._tag === "Failure" &&
      result.success.failure._tag !== "RouteUnavailable",
    JSON.stringify(result.success)
  );
  assert.equal(site.requests.length - sent, 0);
});

test("the hourly check never opens an account whose route is not available", async () => {
  const h = harness({
    settings: {
      routes: { "stand-in/personal": { runs_on: "device" } },
    },
    vault,
  });
  const sent = site.requests.length;
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      yield* saveAccount({
        account: "personal",
        site: "stand-in",
        state: "connected",
      });
      return yield* call(sweepNow, {});
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, { checked: 0, unroutable: 1 });
  assert.equal(h.browser.opened.count, 0, "no tab opened");
  assert.equal(site.requests.length - sent, 0, "nothing reached the site");
});

// After every test: Vitest runs top-level code while it collects the tests, before any runs.
afterAll(async () => {
  await site.close();
});

test("a sign-in start cannot overwrite an account that connected during the start", async () => {
  const h = harness({ vault });
  const result = await h.run(
    Effect.gen(function* lateStart() {
      const id = { account: "personal", site: "stand-in" };
      const before = yield* findAccount(id.site, id.account);
      yield* saveAccount({ ...id, state: "connected" });
      const stale = yield* Effect.result(
        saveAccount({ ...id, state: "signing_in" }, before)
      );
      const after = yield* findAccount(id.site, id.account);
      return { stale: stale._tag, state: Option.getOrUndefined(after)?.state };
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { stale: "Failure", state: "connected" });
});
