// A site that turns an account away leaves a visitor's cookies in the browser. They never replace
// the account's saved session; what the site turned over before that, while it still took the
// account, is kept. scripts/signed-out-answer.test.ts asks the same of every site there is.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { onTestFinished, test } from "vitest";

import {
  check,
  discover,
  discoveries,
  download,
  json,
  run,
  signIn,
} from "../src/contracts.ts";
import type { Site } from "../src/contracts.ts";
import { withWebSessions } from "../src/testing.ts";
import type { Answer, Pages } from "../src/testing.ts";
import { until } from "./harness.ts";

const SHOP = "https://shop.example.com";
const LOGIN = "https://login.example.com";

const shop: Site = {
  apis: [
    {
      auth: [{ header: "x-token", token: { method: "GET", path: "/token" } }],
      origin: SHOP,
    },
  ],
  endpoints: [
    { method: "GET", path: "/api/cart" },
    { method: "GET", path: "/token" },
  ],
  id: "shop",
  name: "Shop",
  origins: [SHOP, LOGIN],
  pages: ["/", "/cart", "/password"],
  sign_in_at: { [SHOP]: LOGIN },
  signed_in: { css: ".account", path: "/" },
  transport: "http",
};

const visitor = { "set-cookie": "session=visitor; Path=/" };
const turned = { "set-cookie": "turn=2; Path=/" };
const home = '<p class="account">Ada</p>';
const token: Answer = { headers: turned, json: { access_token: "token-1" } };

const opened = async (
  pages: Pages,
  options: Parameters<typeof withWebSessions>[2] = {},
  site: Site = shop
) => {
  const kit = await withWebSessions(
    { site },
    { "/": home, "/token": token, ...pages },
    options
  );
  onTestFinished(async () => {
    await kit.close();
  });
  return kit;
};

const cookies = (kit: Awaited<ReturnType<typeof opened>>) =>
  Object.fromEntries(
    kit.savedOf("personal")?.cookies.map(({ name, value }) => [name, value]) ??
      []
  );

const cart = call(json, {
  account: "personal",
  method: "GET",
  path: "/api/cart",
  site: "shop",
});

const visit = (...paths: readonly string[]) =>
  call(run, {
    account: "personal",
    intent: "read",
    site: "shop",
    steps: paths.map((path) => ({ do: "go" as const, path })),
  });

for (const [what, answer] of [
  ["a 401", { headers: visitor, json: {}, status: 401 }],
  ["a redirect to the sign-in", { headers: visitor, redirect: `${LOGIN}/` }],
  [
    "a bot wall",
    {
      headers: { ...visitor, "cf-mitigated": "challenge" },
      json: {},
      status: 403,
    },
  ],
] as const) {
  test(`${what} to a call replaces nothing, and the token's own cookie before it is kept`, async () => {
    const kit = await opened({ "/api/cart": answer });
    const result = await kit.run(cart);
    assert.equal(result._tag, "Failure");
    assert.deepEqual(cookies(kit), { session: "personal", turn: "2" });
  });
}

const bare = { ...visitor, "content-type": "application/json" };
const form = '<input type="password">';
for (const [what, answer] of [
  ["a 401", { headers: visitor, json: {}, status: 401 }],
  [
    "a grant no longer valid",
    { headers: visitor, json: { error: "invalid_grant" }, status: 400 },
  ],
  ["a 403", { headers: visitor, json: {}, status: 403 }],
  ["a 429", { headers: bare, json: {}, status: 429 }],
  ["a redirect to a form", { headers: visitor, redirect: "/login" }],
] as const) {
  test(`${what} to a token request replaces nothing, nor does the check after it`, async () => {
    const kit = await opened({
      "/login": { headers: visitor, html: form },
      "/token": answer,
    });
    const result = await kit.run(cart);
    assert.equal(result._tag, "Failure");
    assert.deepEqual(cookies(kit), { session: "personal" });
    await kit.run(call(check, { account: "personal", site: "shop" }));
    assert.deepEqual(cookies(kit), { session: "personal" });
  });
}

test("a token request answered without a token replaces nothing", async () => {
  const kit = await opened({ "/token": { headers: visitor, json: {} } });
  const result = await kit.run(cart);
  assert.equal(result._tag, "Failure");
  assert.deepEqual(cookies(kit), { session: "personal" });
});

test("a check stops at a page of the same sign-in that asks to sign in", async () => {
  const other = "https://account.example.com";
  const site: Site = {
    ...shop,
    apis: [...(shop.apis ?? []), { cookie_path: "/robots.txt", origin: LOGIN }],
    origins: [SHOP, other, LOGIN],
    sign_in_at: { [SHOP]: LOGIN },
  };
  const kit = await opened(
    {
      "/": { headers: turned, html: home },
      [`${other}/`]: { headers: visitor, html: form },
      [`${LOGIN}/robots.txt`]: "",
    },
    {},
    site
  );
  const result = await kit.run(
    call(check, { account: "personal", site: "shop" })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.state, "connected");
  assert.deepEqual(cookies(kit), { session: "personal", turn: "2" });
  assert.ok(kit.seen.every(({ path }) => path !== "/robots.txt"));
});

/** A sign-in on two more hosts: one whose home asks to sign in, and one with a cookie page. */
const ACCOUNT = "https://account.example.com";
const wide: Site = {
  ...shop,
  apis: [
    ...(shop.apis ?? []),
    { cookie_path: "/robots.txt", origin: LOGIN },
    { cookie_path: "/robots.txt", origin: "https://id.example.com" },
  ],
  origins: [SHOP, ACCOUNT, LOGIN],
};
const widePages = (account: Answer): Pages => ({
  [`${ACCOUNT}/`]: account,
  [`${LOGIN}/`]: "<p>Welcome</p>",
  [`${LOGIN}/robots.txt`]: "",
  "https://id.example.com/robots.txt": "",
});

const inPage: Site = { ...shop, transport: "page" };
for (const [what, answer] of [
  ["a 401", { headers: visitor, json: {}, status: 401 }],
  ["a redirect", { headers: visitor, redirect: `${LOGIN}/` }],
  [
    "a bot wall",
    {
      headers: { ...visitor, "cf-mitigated": "challenge" },
      json: {},
      status: 403,
    },
  ],
] as const) {
  test(`${what} to a call from a page replaces nothing, and the page's own cookie before it is kept`, async () => {
    const kit = await opened(
      {
        "/": { headers: { "set-cookie": "page=3; Path=/" }, html: home },
        "/api/cart": answer,
      },
      {},
      inPage
    );
    const result = await kit.run(cart);
    assert.equal(result._tag, "Failure");
    assert.deepEqual(cookies(kit), {
      page: "3",
      session: "personal",
      turn: "2",
    });
  });
}

test("a refused call from a page that asks to sign in keeps nothing of the page", async () => {
  const kit = await opened(
    {
      "/": { headers: visitor, html: form },
      "/api/cart": { headers: visitor, json: {}, status: 401 },
    },
    {},
    inPage
  );
  const result = await kit.run(cart);
  assert.equal(result._tag, "Failure");
  assert.deepEqual(cookies(kit), { session: "personal" });
});

test("a download from a page that redirects to its file is no sign-out", async () => {
  const kit = await opened(
    {
      "/api/cart": {
        headers: { "set-cookie": "file=4; Path=/" },
        redirect: "/f",
      },
    },
    {},
    inPage
  );
  const result = await kit.run(
    call(download, { account: "personal", path: "/api/cart", site: "shop" })
  );
  assert.equal(result._tag, "Failure");
  assert.deepEqual(cookies(kit), { file: "4", session: "personal", turn: "2" });
});

test("a bot wall to a run's call needs the person, and replaces nothing", async () => {
  const kit = await opened({
    "/api/cart": {
      headers: { ...visitor, "cf-mitigated": "challenge" },
      json: {},
      status: 403,
    },
  });
  const result = await kit.run(
    call(run, {
      account: "personal",
      intent: "read",
      site: "shop",
      steps: [
        { do: "go", path: "/" },
        { as: "cart", do: "json", method: "GET", path: "/api/cart" },
      ],
    })
  );
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  assert.ok(result.failure._tag === "NeedsPerson");
  assert.equal(result.failure.why, "captcha");
  assert.deepEqual(cookies(kit), { session: "personal" });
});

test("a run that ends on the page that shows who is signed in, showing no one, replaces nothing", async () => {
  const kit = await opened({
    "/": { headers: visitor, html: '<a href="/login">Sign In</a>' },
  });
  await kit.run(visit("/"));
  assert.deepEqual(cookies(kit), { session: "personal" });
});

test("a header that comes late on the page that shows who is signed in is waited for", async () => {
  let looked = false;
  const kit = await opened(
    {
      "/": () => (looked ? home : { headers: turned, html: "<p>Loading</p>" }),
    },
    {
      beforeProbe: async (_url, mode) => {
        looked ||= mode === "indicator";
        return await Promise.resolve(looked ? "/" : undefined);
      },
    }
  );
  await kit.run(visit("/"));
  assert.ok(looked);
  assert.deepEqual(cookies(kit), { session: "personal", turn: "2" });
});

test("a call to another of the site's hosts keeps what it turned over, though no account shows there", async () => {
  const other = "https://account.example.com";
  const kit = await opened(
    {
      [`${other}/`]: "<p>Account</p>",
      [`${other}/api/me`]: { headers: turned, json: { name: "Ada" } },
    },
    {},
    {
      ...inPage,
      apis: [],
      endpoints: [{ method: "GET", origin: other, path: "/api/me" }],
      origins: [SHOP, other, LOGIN],
    }
  );
  const result = await kit.run(
    call(json, {
      account: "personal",
      method: "GET",
      origin: other,
      path: "/api/me",
      site: "shop",
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(cookies(kit), { session: "personal", turn: "2" });
});

test("a check whose page goes to its form after the yes replaces nothing", async () => {
  let looks = 0;
  const kit = await opened(
    { "/login": { headers: visitor, html: form } },
    {
      beforeProbe: async ({ pathname }) => {
        looks += pathname === "/" ? 1 : 0;
        return await Promise.resolve(looks === 2 ? "/login" : undefined);
      },
    }
  );
  await kit.run(call(check, { account: "personal", site: "shop" }));
  assert.ok(kit.seen.some(({ path }) => path === "/login"));
  assert.deepEqual(cookies(kit), { session: "personal" });
});

test("a call sent to another of the site's hosts by its origin alone keeps what it turned over", async () => {
  const kit = await opened(
    {
      [`${ACCOUNT}/`]: "<p>Account</p>",
      [`${ACCOUNT}/api/cart`]: { headers: turned, json: {} },
    },
    {},
    { ...inPage, apis: [], origins: [SHOP, ACCOUNT, LOGIN] }
  );
  await kit.connect("personal", { origins: [SHOP, ACCOUNT] });
  const result = await kit.run(
    call(json, {
      account: "personal",
      method: "GET",
      origin: ACCOUNT,
      path: "/api/cart",
      site: "shop",
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(cookies(kit), { session: "personal", turn: "2" });
});

for (const [what, redirect] of [
  ["to a form on its own host", `${LOGIN}/form`],
  ["to another site", "https://elsewhere.example.com/"],
] as const) {
  test(`a check stops at a cookie page that sends it ${what}`, async () => {
    const elsewhere = "https://elsewhere.example.com";
    const kit = await opened(
      {
        [`${LOGIN}/`]: "<p>Welcome</p>",
        [`${LOGIN}/form`]: { headers: visitor, html: form },
        [`${LOGIN}/robots.txt`]: { headers: visitor, redirect },
        [`${elsewhere}/`]: "<p>Elsewhere</p>",
      },
      {},
      {
        ...shop,
        apis: [
          ...(shop.apis ?? []),
          { cookie_path: "/robots.txt", origin: LOGIN },
          { origin: elsewhere },
        ],
      }
    );
    const result = await kit.run(
      call(check, { account: "personal", site: "shop" })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.ok(kit.seen.some(({ path }) => path === "/robots.txt"));
    assert.ok(kit.seen.every(({ path }) => path !== "/token"));
    assert.deepEqual(cookies(kit), { session: "personal" });
  });
}

test("a visitor's own cookies are kept when it gets no token", async () => {
  const kit = await opened({
    "/token": { headers: turned, json: {}, status: 403 },
  });
  const result = await kit.run(
    call(json, { guest: true, method: "GET", path: "/api/cart", site: "shop" })
  );
  assert.equal(result._tag, "Failure");
  assert.deepEqual(
    kit.savedOf("_guest")?.cookies.map(({ name }) => name),
    ["turn"]
  );
});

const aCheck = call(check, { account: "personal", site: "shop" });
for (const [what, page, asked] of [
  ["a run's page", "/cart", visit("/cart")],
  ["a check's own page", "/", aCheck],
] as const) {
  for (const [times, fails, kept] of [
    ["once", 1, { session: "personal", turn: "2" }],
    ["for good", Number.POSITIVE_INFINITY, { session: "personal" }],
  ] as const) {
    test(`${what} whose last look is cut off ${times} keeps ${times === "once" ? "what it turned over" : "the old session"}`, async () => {
      let looks = 0;
      const kit = await opened(
        { [page]: { headers: turned, html: home }, "/token": { json: {} } },
        {
          // Three looks come before the last: the work's own and two around the read.
          beforeProbe: async ({ pathname }) => {
            looks += pathname === page ? 1 : 0;
            return pathname === page && looks > 3 && looks <= 3 + fails
              ? await Promise.reject(new Error("cut off"))
              : undefined;
          },
        }
      );
      const result = await kit.run<object, unknown>(asked);
      assert.ok(result._tag === "Success", JSON.stringify(result));
      assert.ok(looks > 4);
      assert.deepEqual(cookies(kit), kept);
    });
  }
}

for (const [when, before] of [
  ["at all", 0],
  ["after reading it", 2],
] as const) {
  test(`a check opens nothing after a page it cannot look at ${when}, and says what it left unread`, async () => {
    let looks = 0;
    const kit = await opened(
      widePages({ headers: visitor, html: "<p>Account</p>" }),
      {
        beforeProbe: async () => {
          looks += kit.seen.at(-1)?.origin === ACCOUNT ? 1 : 0;
          return looks > before
            ? await Promise.reject(new Error("cut off"))
            : undefined;
        },
      },
      wide
    );
    const result = await kit.run(aCheck);
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(kit.seen.at(-1)?.origin, ACCOUNT);
    assert.deepEqual(cookies(kit), { session: "personal" });
    const said = kit.events.find((event) => event.action === check.id);
    const web = JSON.stringify(said?.web);
    assert.equal(web.match(/"count":0/gu)?.length, 2, web);
    assert.match(web, /unread_origins/u);
  });
}

for (const [what, nth] of [
  ["first look at", 1],
  ["read of", 2],
  ["last look at", 3],
] as const) {
  test(`a check goes on when its ${what} a page is cut off once`, async () => {
    let looks = 0;
    const kit = await opened(
      widePages("<p>Account</p>"),
      {
        beforeProbe: async () => {
          looks += kit.seen.at(-1)?.origin === ACCOUNT ? 1 : 0;
          return kit.seen.at(-1)?.origin === ACCOUNT && looks === nth
            ? await Promise.reject(new Error("cut off"))
            : undefined;
        },
      },
      wide
    );
    const result = await kit.run(aCheck);
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.ok(looks > nth);
    assert.equal(
      kit.seen.filter(({ path }) => path === "/robots.txt").length,
      2
    );
  });
}

test("a check opens nothing after a page that never opens", async () => {
  const kit = await opened(
    widePages({ headers: visitor, redirect: `${ACCOUNT}/` }),
    {},
    wide
  );
  const result = await kit.run(aCheck);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(kit.seen.at(-1)?.origin, ACCOUNT);
  assert.deepEqual(cookies(kit), { session: "personal" });
});

test("a check whose own page turns the account away lists every page it left out", async () => {
  let looks = 0;
  const kit = await opened(
    {
      ...widePages("<p>Account</p>"),
      "/login": { headers: visitor, html: form },
    },
    {
      beforeProbe: async ({ pathname }) => {
        looks += pathname === "/" ? 1 : 0;
        return await Promise.resolve(looks === 2 ? "/login" : undefined);
      },
    },
    wide
  );
  await kit.run(aCheck);
  assert.ok(kit.seen.every(({ origin }) => origin === SHOP));
  const said = kit.events.find((event) => event.action === check.id);
  const web = JSON.stringify(said?.web);
  assert.equal(web.match(/"count":0/gu)?.length, 2, web);
  const unread = /"unread_origins":\[(?<origins>[^\]]*)\]/u.exec(web);
  // The shop itself, the account's host, the sign-in and the one with the cookie page.
  assert.equal(unread?.groups?.origins?.split(",").length, 4, web);
});

test("a run on another store ending on its page that shows who is signed in, showing no one, replaces nothing", async () => {
  const other = "https://shop.example.org";
  const kit = await opened(
    { [`${other}/`]: { headers: visitor, html: "<p>Welcome</p>" } },
    {},
    {
      ...shop,
      origins: [SHOP, other, LOGIN],
      sign_in_at: { [SHOP]: LOGIN, [other]: LOGIN },
    }
  );
  await kit.connect("personal", { origins: [SHOP, other] });
  const result = await kit.run(
    call(run, {
      account: "personal",
      intent: "read",
      origin: other,
      site: "shop",
      steps: [{ do: "go", path: "/" }],
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(cookies(kit), { session: "personal" });
});

test("a fresh sign-in opens every page of it, one with a form too", async () => {
  const kit = await opened(
    widePages({ headers: { "set-cookie": "sso=5; Path=/" }, html: form }),
    { accounts: [], person: async () => await Promise.resolve(true) },
    wide
  );
  const started = await kit.run(
    call(signIn, { account: "personal", site: "shop" }),
    { caller: "connect" }
  );
  assert.ok(started._tag === "Success", JSON.stringify(started));
  const over = await kit.run(
    until(
      "the sign-in to end",
      call(discoveries, { account: "personal", site: "shop" }),
      () => kit.events.some((event) => event.action === `${signIn.id}#person`)
    )
  );
  assert.ok(over._tag === "Success", JSON.stringify(over));
  assert.equal(kit.seen.filter(({ path }) => path === "/robots.txt").length, 2);
  assert.ok(kit.seen.some(({ path }) => path === "/token"));
  assert.equal(cookies(kit).sso, "5");
});

for (const transport of ["http", "page"] as const) {
  test(`a visitor's cookies from a 401 over ${transport} are kept: it is signed out by design`, async () => {
    const kit = await opened(
      {
        "/": form,
        "/api/cart": { headers: visitor, json: {}, status: 401 },
      },
      {},
      { ...shop, transport }
    );
    const result = await kit.run(
      call(json, {
        guest: true,
        method: "GET",
        path: "/api/cart",
        site: "shop",
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(
      kit.savedOf("_guest")?.cookies.some(({ value }) => value === "visitor"),
      true
    );
  });
}

test("a bot wall to a visitor's run is the step's answer, and its cookies are kept", async () => {
  const kit = await opened({
    "/api/cart": {
      headers: { ...visitor, "cf-mitigated": "challenge" },
      json: {},
      status: 403,
    },
  });
  const result = await kit.run(
    call(run, {
      guest: true,
      intent: "read",
      site: "shop",
      steps: [
        { do: "go", path: "/" },
        { as: "cart", do: "json", method: "GET", path: "/api/cart" },
      ],
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(
    kit.savedOf("_guest")?.cookies.some(({ value }) => value === "visitor"),
    true
  );
});

test("a page that goes to its form while the session is read replaces nothing", async () => {
  let loads = 0;
  const kit = await opened(
    {
      "/cart": { headers: turned, html: "<p>Milk</p>" },
      "/login": { headers: visitor, html: form },
    },
    {
      // The page moves on its own just before the last look at it.
      beforeProbe: async ({ pathname }) => {
        loads += pathname === "/cart" ? 1 : 0;
        return await Promise.resolve(loads === 4 ? "/login" : undefined);
      },
    }
  );
  await kit.run(visit("/cart"));
  assert.ok(kit.seen.some(({ path }) => path === "/login"));
  assert.deepEqual(cookies(kit), { session: "personal" });
});

test("a run whose page went to the sign-in provider replaces nothing", async () => {
  const kit = await opened({
    "/cart": { headers: visitor, redirect: `${LOGIN}/authorize` },
    [`${LOGIN}/authorize`]: "<p>Who are you?</p>",
  });
  await kit.run(visit("/cart"));
  assert.ok(kit.seen.some(({ origin }) => origin === LOGIN));
  assert.deepEqual(cookies(kit), { session: "personal" });
});

for (const [what, html] of [
  ["the site's signed-out element", '<p class="visitor">Welcome</p>'],
  ["a password field", '<input type="password">'],
  ["a field for the name alone", '<input autocomplete="username webauthn">'],
] as const) {
  test(`a run that ends on ${what} replaces nothing`, async () => {
    const kit = await opened(
      { "/cart": { headers: visitor, html } },
      {},
      {
        ...shop,
        signed_in: { css: ".account", path: "/", signed_out: ".visitor" },
      }
    );
    await kit.run(visit("/cart"));
    assert.deepEqual(cookies(kit), { session: "personal" });
  });
}

test("a run that ends on a page that shows neither is saved as before", async () => {
  const kit = await opened({
    "/cart": { headers: turned, html: "<p>Milk</p>" },
  });
  await kit.run(visit("/cart"));
  assert.deepEqual(cookies(kit), { session: "personal", turn: "2" });
});

test("a page that asks for a password but shows the account is saved as before", async () => {
  const kit = await opened({
    "/password": { headers: turned, html: `${home}<input type="password">` },
  });
  const result = await kit.run(visit("/password"));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(cookies(kit), { session: "personal", turn: "2" });
});

test("a discovery that ends signed out is kept, and replaces nothing", async () => {
  const kit = await opened(
    { "/": { headers: visitor, html: '<input type="password">' } },
    { person: async () => await Promise.resolve(true) }
  );
  const asked = { account: "personal", site: "shop" };
  const result = await kit.run(call(discover, asked));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const over = await kit.run(
    until("the person's part to end", call(discoveries, asked), () =>
      kit.events.some((event) => event.action === `${discover.id}#person`)
    )
  );
  assert.ok(over._tag === "Success", JSON.stringify(over));
  assert.deepEqual(cookies(kit), { session: "personal" });
});
