// A token the site's app trades for a one-use code: it asks the shop for an address on the sign-in
// host, opens that in a hidden frame, and comes back with the code, as Migros's shop does.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";
import { defineSite } from "web-sessions/site";
import { withWebSessions } from "web-sessions/testing";
import type { Answer, Pages, SiteRequest } from "web-sessions/testing";

import { Browser } from "../src/browser.ts";
import {
  check,
  CONTRACT,
  listAccounts,
  register,
  TooFast,
} from "../src/contracts.ts";
import { empty } from "../src/saved.ts";
import { leastContract } from "../src/site-shape.ts";
import type { Auth, CodeFrom, Site } from "../src/site-shape.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { tokensFromPage } from "../src/tokens.ts";
import type { Undo } from "../src/tokens.ts";
import { harness } from "./harness.ts";

const shop = "https://www.shop.example.com";
const login = "https://login.shop.example.com";
const api = "https://api.shop.example.com";
const back = "/signed-in.html";
const authorize = "/auth/authorize";
const trade = "/auth/trade";
const code: CodeFrom = {
  back,
  field: "sign_in.url",
  path: `${authorize}?back=${back}`,
  provider: login,
};
const customer = {
  header: "authorization",
  only: "account",
  token: {
    code_from: code,
    field: "accessToken",
    method: "GET",
    path: `${trade}?back=${back}`,
  },
} as const;
const visitor = {
  header: "x-visitor",
  only: "visitor",
  token: { from_header: "x-visitor", method: "GET", path: "/auth/guest" },
} as const;

const kit = defineSite({
  apis: [{ auth: [customer, visitor], origin: shop }],
  endpoints: [
    { method: "GET", path: authorize },
    { method: "GET", path: trade },
    { method: "GET", path: "/auth/guest" },
    { method: "GET", path: "/api/cart" },
    { method: "GET", path: "/api/search" },
  ],
  id: "shop",
  name: "Shop",
  origins: [shop, login],
  pages: ["/"],
  signed_in: { css: "[data-user]", path: "/", signed_out: ".login" },
  transport: "page",
});

/** Which of the shop's credentials a request carried. */
const carried = ({ headers }: SiteRequest) => ({
  authorization: headers.authorization ?? null,
  visitor: headers["x-visitor"] ?? null,
});

/** The shop. A code works once; `pages` answers in place of what is here. */
const shopWith = async (pages: Pages = {}) => {
  const codes = new Set<string>();
  let made = 0;
  const h = await withWebSessions(kit, {
    "/": ({ account }) =>
      account === undefined
        ? '<a class="login">Log in</a>'
        : `<b data-user>${account}</b>`,
    "/api/cart": (request) => ({ json: carried(request) }),
    "/api/search": (request) => ({ json: carried(request) }),
    "/auth/guest": { headers: { "x-visitor": "visitor-token-1" }, json: {} },
    [authorize]: {
      json: { sign_in: { url: `${login}/authorize?state=state-1` } },
    },
    [back]: "<script>parent.postMessage('the code', '*')</script>",
    [trade]: ({ query }): Answer => {
      const key = query.code ?? "";
      if (!codes.delete(key) || query.state !== "state-1") {
        return { json: { code: "authentication.error" }, status: 500 };
      }
      return { json: { accessToken: `Bearer customer-${key}` } };
    },
    [`${login}/authorize`]: ({ account, query }): Answer => {
      if (account === undefined) {
        return {
          redirect: `${shop}${back}?error=login_required&state=${query.state}`,
        };
      }
      made += 1;
      codes.add(`code-${made}`);
      return {
        redirect: `${shop}${back}?code=code-${made}&state=${query.state}`,
      };
    },
    ...pages,
  });
  return {
    ...h,
    /** How often each of the shop's paths was asked for. */
    asked: (path: string) => h.seen.filter((one) => one.path === path).length,
  };
};

const readCart = {
  account: "personal",
  method: "GET",
  path: "/api/cart",
} as const;
const cart = kit.json(readCart);

test("a customer's token is traded for a code once, kept, sent as given and never returned", async ({
  onTestFinished,
}) => {
  const h = await shopWith();
  onTestFinished(h.close);
  const first = await h.run(cart);
  const second = await h.run(cart);
  assert.ok(first._tag === "Success", JSON.stringify(first));
  assert.ok(second._tag === "Success");
  // The cart echoes what it was sent: the customer's token alone, withheld from the caller.
  assert.deepEqual(first.success.body, {
    authorization: "[withheld]",
    visitor: null,
  });
  assert.deepEqual(
    h.seen
      .filter((one) => one.path === "/api/cart")
      .map((one) => one.headers.authorization),
    ["Bearer customer-code-1", "Bearer customer-code-1"]
  );
  assert.deepEqual(
    [authorize, "/authorize", trade, "/auth/guest"].map(h.asked),
    [1, 1, 1, 0]
  );
  const said = JSON.stringify([first, second, h.events]);
  assert.ok(!said.includes("customer-code") && !said.includes("state-1"));
});

test("a visitor's call carries the visitor's token and asks the sign-in host nothing", async ({
  onTestFinished,
}) => {
  const h = await shopWith();
  onTestFinished(h.close);
  const found = await h.run(
    kit.json({ guest: true, method: "GET", path: "/api/search" })
  );
  assert.ok(found._tag === "Success", JSON.stringify(found));
  assert.deepEqual(found.success.body, {
    authorization: null,
    visitor: "[withheld]",
  });
  assert.equal(h.asked(authorize), 0);
});

test("a json step of a run trades for the token as well", async ({
  onTestFinished,
}) => {
  const h = await shopWith();
  onTestFinished(h.close);
  const read = await h.run(
    kit.run({
      account: "personal",
      intent: "read",
      steps: [
        { do: "go", path: "/" },
        { as: "cart", do: "json", method: "GET", path: "/api/cart" },
      ],
    })
  );
  assert.ok(read._tag === "Success", JSON.stringify(read));
  assert.equal(
    h.seen.find((one) => one.path === "/api/cart")?.headers.authorization,
    "Bearer customer-code-1"
  );
});

test("a sign-in host where nobody is signed in means the person has to sign in", async ({
  onTestFinished,
}) => {
  const h = await shopWith();
  onTestFinished(h.close);
  h.signOut("personal");
  const result = await h.run(cart);
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure._tag === "NeedsPerson");
  assert.equal(result.failure.why, "signed_out");
  // Nothing went to the shop's API without the token.
  assert.equal(h.asked("/api/cart"), 0);
});

/** What a shop that takes the asker for a stranger may add to any answer: a session of its own. */
const stranger = { "set-cookie": "session=a-visitor; Path=/" };

for (const [what, pages, reason] of [
  [
    "a sign-in host that shows a page instead of coming back",
    {
      [`${login}/authorize`]: {
        headers: stranger,
        html: "<h1>One moment</h1>",
      },
    },
    /did not send the page back with a code/u,
  ],
  [
    "a sign-in host that comes back with a failure of its own",
    {
      [`${login}/authorize`]: {
        headers: stranger,
        redirect: `${shop}${back}?error=server_error`,
      },
    },
    /did not send the page back with a code/u,
  ],
  [
    "an address on another host",
    {
      [authorize]: {
        headers: stranger,
        json: { sign_in: { url: "https://elsewhere.example.com/" } },
      },
    },
    /answered 200 without an address on/u,
  ],
  [
    "no address",
    { [authorize]: { headers: stranger, json: {}, status: 503 } },
    /\/auth\/authorize answered 503 without an address/u,
  ],
  [
    "a code the shop does not take",
    {
      [trade]: {
        headers: stranger,
        json: { code: "authentication.error" },
        status: 500,
      },
    },
    /the token endpoint \/auth\/trade answered 500 without a token/u,
  ],
  // The sign-in host gave a code, so the person is signed in there: refused, it is the code's fault.
  [
    "a code refused with a 401",
    { [trade]: { headers: stranger, json: {}, status: 401 } },
    /the token endpoint \/auth\/trade answered 401 without a token/u,
  ],
  [
    "a code refused as an invalid grant",
    {
      [trade]: {
        headers: stranger,
        json: { error: "invalid_grant" },
        status: 400,
      },
    },
    /the token endpoint \/auth\/trade answered 400 without a token/u,
  ],
  [
    "a trade that redirects to the sign-in host",
    { [trade]: { headers: stranger, redirect: `${login}/form` } },
    /the token endpoint \/auth\/trade answered 302 without a token/u,
  ],
] as const satisfies readonly (readonly [string, Pages, RegExp])[]) {
  test(`${what} is the site's trouble, and the account stays connected`, async ({
    onTestFinished,
  }) => {
    const h = await shopWith(pages);
    onTestFinished(h.close);
    const before = h.savedOf("personal");
    const step = kit.run({
      account: "personal",
      intent: "read",
      steps: [
        { do: "go", path: "/" },
        { as: "cart", do: "json", method: "GET", path: readCart.path },
      ],
    });
    for (const result of [await h.run(cart), await h.run(step)]) {
      assert.ok(result._tag === "Failure");
      assert.ok(result.failure._tag === "SiteUnavailable");
      assert.match(result.failure.message, reason);
      assert.ok(!result.failure.message.includes("?"));
    }
    const kept = await h.run(call(listAccounts, { site: "shop" }));
    assert.ok(kept._tag === "Success");
    assert.equal(kept.success.accounts[0]?.state, "connected");
    // The person's own session is still the one saved, not the one the refusal brought.
    assert.deepEqual(h.savedOf("personal")?.cookies, before?.cookies);
  });
}

test("a sign-in host that wants the person to agree to something needs them for that", async ({
  onTestFinished,
}) => {
  const h = await shopWith({
    [`${login}/authorize`]: {
      redirect: `${shop}${back}?error=consent_required`,
    },
  });
  onTestFinished(h.close);
  const result = await h.run(cart);
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure._tag === "NeedsPerson");
  assert.equal(result.failure.why, "consent");
});

test("a check never opens the visitor's token endpoint in the customer's tab", async ({
  onTestFinished,
}) => {
  const h = await shopWith({
    "/auth/guest": {
      headers: { "set-cookie": "session=a-visitor; Path=/" },
      json: {},
    },
  });
  onTestFinished(h.close);
  const checked = await h.run(
    call(check, { account: "personal", site: "shop" })
  );
  assert.ok(checked._tag === "Success", JSON.stringify(checked));
  assert.equal(checked.success.state, "connected");
  assert.deepEqual(["/auth/guest", trade].map(h.asked), [0, 0]);
  await h.run(cart);
  assert.equal(
    h.seen.find((one) => one.path === "/api/cart")?.account,
    "personal"
  );
});

test("a sign-in host that lapsed is for the person, though the shop's own check says yes", async ({
  onTestFinished,
}) => {
  const checked = defineSite({
    ...kit.site,
    endpoints: [...kit.site.endpoints, { method: "GET", path: "/api/me" }],
    signed_in: { endpoint: "/api/me", signed_out: ".login" },
  });
  const h = await withWebSessions(checked, {
    "/": "<b>Shop</b>",
    "/api/cart": { json: {} },
    "/api/me": { json: { name: "Ada" } },
    [authorize]: { json: { sign_in: { url: `${login}/authorize` } } },
    [back]: "",
    [`${login}/authorize`]: { redirect: `${shop}${back}?error=login_required` },
  });
  onTestFinished(h.close);
  const result = await h.run(checked.json(readCart));
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure._tag === "NeedsPerson", String(result.failure));
  assert.equal(result.failure.why, "signed_out");
});

/** A shop whose pages fetch these tokens with one call each. */
const plainShop = (names: readonly string[]) =>
  defineSite({
    apis: [
      {
        auth: names.map((name) => ({
          header: `x-${name}`,
          token: { method: "GET", path: `/auth/${name}`, ttl_s: 30 },
        })),
        origin: shop,
      },
    ],
    endpoints: [
      ...names.map(
        (name) => ({ method: "GET", path: `/auth/${name}` }) as const
      ),
      { method: "GET", path: readCart.path },
    ],
    id: "shop",
    name: "Shop",
    origins: [shop],
    pages: ["/", "/other"],
    signed_in: { css: "[data-user]", path: "/", signed_out: ".login" },
    transport: "page",
  });
const given = { json: { access_token: "a-token-of-the-shop-1" } };
/** A token that says itself that it lasts an hour: the next step does not fetch it again. */
const longLived = `e30.${Buffer.from(
  JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })
).toString("base64url")}.sig-1`;
const turnedOver = { "set-cookie": "refresh=newer; Path=/" };
const home = "<b data-user>Ada</b>";

/** The refresh cookie saved for the account. */
const refreshOf = (h: Awaited<ReturnType<typeof withWebSessions>>) =>
  h.savedOf("personal")?.cookies.find(({ name }) => name === "refresh")?.value;

test("a cookie the first token turned over is kept when the second gives none", async ({
  onTestFinished,
}) => {
  const site2 = plainShop(["first", "second"]);
  const h = await withWebSessions(site2, {
    "/": home,
    "/auth/first": { ...given, headers: turnedOver },
    "/auth/second": { headers: stranger, json: {}, status: 503 },
  });
  onTestFinished(h.close);
  const result = await h.run(site2.json(readCart));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "SiteUnavailable");
  assert.equal(refreshOf(h), "newer");
  assert.ok(!JSON.stringify(h.savedOf("personal")).includes("a-visitor"));
});

test("a cookie a page turned over between two steps is kept when the later one gets no token", async ({
  onTestFinished,
}) => {
  const site1 = plainShop(["first"]);
  let fetches = 0;
  const h = await withWebSessions(site1, {
    "/": home,
    "/api/cart": { json: {} },
    "/auth/first": (): Answer => {
      fetches += 1;
      // It lasts 30 seconds, which is as good as run out for the next step.
      return fetches === 1
        ? given
        : { headers: stranger, json: {}, status: 503 };
    },
    "/other": { headers: turnedOver, html: home },
  });
  onTestFinished(h.close);
  const read = { do: "json", method: "GET", path: readCart.path } as const;
  const result = await h.run(
    site1.run({
      account: "personal",
      intent: "read",
      steps: [
        { do: "go", path: "/" },
        { ...read, as: "one" },
        { do: "go", path: "/other" },
        { ...read, as: "two" },
      ],
    })
  );
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "SiteUnavailable");
  assert.equal(fetches, 2);
  assert.equal(refreshOf(h), "newer");
  assert.ok(!JSON.stringify(h.savedOf("personal")).includes("a-visitor"));
});

test("once the token came, what the tab turned over is kept whatever fails later", async ({
  onTestFinished,
}) => {
  const site1 = plainShop(["first"]);
  let reads = 0;
  const h = await withWebSessions(site1, {
    "/": home,
    "/api/cart": (): Answer => {
      reads += 1;
      return reads === 1 ? { json: {} } : "<h1>Back soon</h1>";
    },
    "/auth/first": { json: { access_token: longLived } },
    "/other": { headers: turnedOver, html: home },
  });
  onTestFinished(h.close);
  const read = { do: "json", method: "GET", path: readCart.path } as const;
  const result = await h.run(
    site1.run({
      account: "personal",
      intent: "read",
      steps: [
        { do: "go", path: "/" },
        { ...read, as: "one" },
        { do: "go", path: "/other" },
        { ...read, as: "two" },
      ],
    })
  );
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "SiteUnavailable");
  assert.equal(h.seen.filter(({ path }) => path === "/auth/first").length, 1);
  assert.equal(refreshOf(h), "newer");
});

/** What is noted to go back to when a page of a shop with these tokens gets not all of them. */
const undoneFrom = async (
  names: readonly string[],
  answer: () => Response,
  take: (session: { now: string }) => Effect.Effect<void, TooFast>
) => {
  const undo: Undo = { failed: false };
  const session = { now: "older" };
  const { layer } = fakeBrowser({
    send: async () => await Promise.resolve(answer()),
  });
  await Effect.runPromise(
    Effect.gen(function* fetching() {
      const browser = yield* Browser;
      const tab = yield* browser.open({ ttlMs: 1000, visible: false });
      yield* tab.go(`${shop}/`);
      yield* Effect.flip(
        tokensFromPage({
          account: "personal",
          nowMs: 0,
          saved: empty,
          site: plainShop(names).site,
          snapshot: Effect.sync(() => ({ ...empty, saved_at: session.now })),
          tab,
          take: Effect.suspend(() => take(session)),
          undo,
          url: new URL(`${shop}${readCart.path}`),
          visitor: false,
        })
      );
    }).pipe(Effect.scoped, Effect.provide(layer))
  );
  return undo;
};

test("a cookie the page turned over while the turn was waited for is kept", async () => {
  const undo = await undoneFrom(
    ["waited"],
    () => Response.json({}, { status: 503 }),
    (session) =>
      Effect.sync(() => {
        session.now = "newer";
      })
  );
  assert.deepEqual(undo, {
    before: { ...empty, saved_at: "newer" },
    failed: true,
  });
});

test("a turn refused after the first token came leaves what that one turned over", async () => {
  let turns = 0;
  const undo = await undoneFrom(
    ["came", "never-asked"],
    () => Response.json({ access_token: "a-token-of-the-shop-2" }),
    () => {
      turns += 1;
      return turns === 1
        ? Effect.void
        : Effect.fail(new TooFast({ retry_after_ms: 1000, site: "shop" }));
    }
  );
  assert.equal(turns, 2);
  assert.equal(undo.failed, false);
});

test("no caller can ask for the address or trade a code itself", async ({
  onTestFinished,
}) => {
  const h = await shopWith();
  onTestFinished(h.close);
  const tried = await h.run(
    Effect.forEach([authorize, `${trade}/`, `${trade};a=1`], (path) =>
      Effect.flip(kit.json({ account: "personal", method: "GET", path }))
    )
  );
  assert.ok(tried._tag === "Success", JSON.stringify(tried));
  assert.deepEqual(
    tried.success.map(({ _tag }) => _tag),
    ["NotAllowed", "NotAllowed", "NotAllowed"]
  );
  assert.equal(h.asked(authorize) + h.asked(trade), 0);
});

const { site } = kit;
type TokenOf<A> = A extends { readonly token: infer T } ? T : never;
const withToken = (token: TokenOf<Auth>): Site => ({
  ...site,
  apis: [{ auth: [{ ...customer, token }], origin: shop }],
});

test("a description that uses either field needs contract 5", async () => {
  assert.equal(leastContract(site), 5);
  assert.equal(
    leastContract({ ...site, apis: [{ auth: [visitor], origin: shop }] }),
    5
  );
  // The worker the harness calls as is this site's own: only the version is wrong.
  const own = { ...site, id: "stand-in" };
  const old = await harness().run(call(register, { ...own, contract: 4 }));
  assert.ok(old._tag === "Failure" && old.failure._tag === "NotAllowed");
  assert.match(old.failure.message, /written for web-sessions contract 4/u);
  const now = await harness().run(
    call(register, { ...own, contract: CONTRACT })
  );
  assert.ok(now._tag === "Success", JSON.stringify(now));
});

const NEEDS = /code_from needs transport page/u;
const refused: readonly (readonly [string, Site, RegExp])[] = [
  ["transport http", { ...site, transport: "http" }, NEEDS],
  ["a POST", withToken({ ...customer.token, method: "POST" }), NEEDS],
  ["a body", withToken({ ...customer.token, body: {} }), NEEDS],
  [
    "a token on another of the site's origins",
    withToken({ ...customer.token, origin: login }),
    NEEDS,
  ],
  [
    "a page to come back to that is no address",
    withToken({ ...customer.token, code_from: { ...code, back: "//" } }),
    NEEDS,
  ],
  [
    "a token on an API host whose pages are not the site's",
    {
      ...site,
      apis: [{ auth: [customer], origin: api }],
      endpoints: site.endpoints.map((one) => ({ ...one, origin: api })),
    },
    NEEDS,
  ],
  [
    "a page to come back to with a wildcard",
    withToken({ ...customer.token, code_from: { ...code, back: "/*" } }),
    NEEDS,
  ],
  [
    "a page to come back to that the browser writes otherwise",
    withToken({ ...customer.token, code_from: { ...code, back: "/zurück" } }),
    NEEDS,
  ],
  [
    "a sign-in host it does not name",
    withToken({
      ...customer.token,
      code_from: { ...code, provider: "https://elsewhere.example.com" },
    }),
    /sign-in host https:\/\/elsewhere\.example\.com/u,
  ],
  [
    "an address asked for at an endpoint it does not declare",
    withToken({ ...customer.token, code_from: { ...code, path: "/other" } }),
    /token endpoint GET \S+\/other, not declared/u,
  ],
];
for (const [what, description, reason] of refused) {
  test(`registration refuses a code with ${what}`, async () => {
    // Registered as the site's own worker: a refusal says why, and the kit throws it.
    await assert.rejects(withWebSessions({ site: description }, {}), reason);
  });
}
