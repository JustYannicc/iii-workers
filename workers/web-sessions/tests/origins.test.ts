// A site that lives on several origins, one store per country, each signing in on a provider of
// its own: a call names the origin it acts on, through the kit and `web-sessions/testing`.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";
import { defineSite } from "web-sessions/site";
import type { Step } from "web-sessions/site";
import { withWebSessions } from "web-sessions/testing";
import type { Pages } from "web-sessions/testing";

import { saveChanges, saveSignIn } from "../src/accounts.ts";
import { approvedIntent } from "../src/approval.ts";
import {
  canSignIn,
  check,
  listAccounts,
  NotAllowed,
  register,
  run,
  signIn,
} from "../src/contracts.ts";
import { firstOrigin, reorder, signedInHere } from "../src/origin.ts";
import { empty, rebased } from "../src/saved.ts";
import { memorySessions } from "../src/store.ts";
import type { Saved } from "../src/store.ts";
import { harness, until } from "./harness.ts";

const COM = "https://www.market.com";
const DE = "https://www.market.de";
const ID_COM = "https://id.market.com";
const ID_DE = "https://id.market.de";

const description = {
  endpoints: [{ method: "GET" as const, path: "/api/balance" }],
  id: "market",
  name: "Market",
  origins: [COM, ID_COM, DE, ID_DE],
  pages: ["/", "/account", "/orders", "/checkout", "/done"],
  sign_in: {
    password: "#password",
    path: "/signin",
    submit: "button",
    username: "#email",
  },
  signed_in: { css: ".account", path: "/account" },
};

const market = defineSite({
  ...description,
  sign_in_at: { [COM]: ID_COM, [DE]: ID_DE },
});

/** The same stores, described as one sign-in for all of them (no sign_in_at). */
const shared = defineSite({ ...description, id: "shared" });

const signInForm = `<form method="post" action="/signin">
  <input id="email"><input id="password" type="password"><button>Sign in</button></form>`;

/** Each store's pages: its orders, an account page that shows who is signed in, a checkout. */
const storePages = (orders: string[]): Pages => {
  const store = (origin: string, prefix: string): Pages => ({
    [`${prefix}/account`]: (r) =>
      r.account === undefined
        ? signInForm
        : `<p class="account">${r.account}</p>`,
    [`${prefix}/orders`]: (r) =>
      r.account === undefined ? signInForm : `<p class="store">${origin}</p>`,
    [`${prefix}/checkout`]: `<p class="total" data-currency="EUR">9.90</p>
      <form method="post" action="/order"><button>Buy</button></form>`,
    [`POST ${prefix}/order`]: () => {
      orders.push(origin);
      return { redirect: "/done" };
    },
    [`${prefix}/done`]: "<p>Thanks</p>",
  });
  return { ...store(COM, ""), ...store(DE, DE) };
};

const readStore: readonly Step[] = [
  { do: "go", path: "/orders" },
  { as: "store", do: "read", fields: { origin: { css: ".store" } } },
];

const buySteps: readonly Step[] = [
  { do: "go", path: "/checkout" },
  {
    as: "pays",
    do: "preview",
    fields: {
      amount: { css: ".total" },
      currency: { attr: "data-currency", css: ".total" },
    },
    total: { amount: "amount", currency: "currency" },
  },
  { commits: true, do: "click", target: { text: "Buy" } },
];

const pays = { amount: "9.90", currency: "EUR" };

/** A write approved for `origin` (left out: the site's first), as approvedWrite builds it. */
const approvedFor = (origin: string | undefined) =>
  approvedIntent(
    "market",
    {
      arguments: pays,
      contract: { id: "market::orders::place", onBehalf: "spends" },
      decidedAt: undefined,
    },
    {
      account: "personal",
      origin,
      shows: { pays },
      steps: buySteps,
      write: "Buy for EUR 9.90",
    }
  );

for (const [what, wrong, sign_in_at] of [
  ["a slash at the end", `${COM}/`, { [`${COM}/`]: ID_COM, [DE]: ID_DE }],
  ["a slash at the provider's end", `${ID_DE}/`, { [DE]: `${ID_DE}/` }],
  ["a path", `${DE}/shop`, { [`${DE}/shop`]: ID_DE }],
  ["no https", "www.market.de", { "www.market.de": ID_DE }],
  ["capitals", "https://WWW.market.de", { "https://WWW.market.de": ID_DE }],
] as const) {
  test(`a site whose sign_in_at names an origin with ${what} is not registered, and told which`, async () => {
    const { run: asWorker } = harness();
    const result = await asWorker(
      call(register, { ...description, contract: 3, sign_in_at })
    );
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotAllowed,
      JSON.stringify(result)
    );
    assert.equal(
      result.failure.reason,
      `sign_in_at ${wrong}: not written as an origin, such as https://shop.example.com: https and the host in lowercase, no path and no slash at the end`
    );
  });
}

test("a run on another origin goes there, and its go steps resolve there", async () => {
  const h = await withWebSessions(market, storePages([]));
  try {
    await h.connect("personal", { origins: [COM, DE] });
    const result = await h.run(
      market.run({
        account: "personal",
        intent: "read",
        origin: DE,
        steps: readStore,
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success.results.store, { origin: DE });
    assert.deepEqual(
      h.seen.map((r) => `${r.origin}${r.path}`),
      [`${DE}/orders`]
    );
  } finally {
    await h.close();
  }
});

test("without an origin a run goes to the first, as before", async () => {
  const h = await withWebSessions(market, storePages([]));
  try {
    const result = await h.run(
      market.run({ account: "personal", intent: "read", steps: readStore })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success.results.store, { origin: COM });
    assert.deepEqual(
      h.seen.map((r) => `${r.origin}${r.path}`),
      [`${COM}/orders`]
    );
  } finally {
    await h.close();
  }
});

test("an origin that is not one of the site's is refused, with nothing sent", async () => {
  const h = await withWebSessions(market, storePages([]));
  try {
    const opened = h.tabs.count;
    const result = await h.run(
      market.run({
        account: "personal",
        intent: "read",
        origin: "https://www.market.fr",
        steps: readStore,
      })
    );
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "NotAllowed");
    assert.match(result.failure.message, /www\.market\.fr/u);
    const json = await h.run(
      market.json({
        account: "personal",
        method: "GET",
        origin: "https://www.market.fr",
        path: "/api/balance",
      })
    );
    assert.ok(json._tag === "Failure");
    assert.equal(json.failure._tag, "NotAllowed");
    assert.deepEqual(h.seen, []);
    assert.equal(h.tabs.count, opened);
  } finally {
    await h.close();
  }
});

test("a run on an origin the session never signed in on is refused before any page, naming it", async () => {
  const h = await withWebSessions(market, storePages([]));
  try {
    const opened = h.tabs.count;
    const result = await h.run(
      market.run({
        account: "personal",
        intent: "read",
        origin: DE,
        steps: readStore,
      })
    );
    assert.ok(result._tag === "Failure");
    assert.ok(result.failure._tag === "NeedsPerson");
    assert.equal(result.failure.why, "never_signed_in");
    assert.match(result.failure.fix, /not on https:\/\/www\.market\.de/u);
    assert.match(
      result.failure.fix,
      /the person signs in on .* on Connections/u
    );
    assert.doesNotMatch(result.failure.fix, /::/u);
    assert.deepEqual(h.seen, []);
    assert.equal(h.tabs.count, opened);
    // The account itself is not marked: it is still signed in on the first store.
    const listed = await h.run(call(listAccounts, { site: "market" }));
    assert.ok(listed._tag === "Success");
    assert.equal(listed.success.accounts[0]?.state, "connected");
  } finally {
    await h.close();
  }
});

test("a site whose origins share one sign-in runs on any of them, as before", async () => {
  const h = await withWebSessions(shared, storePages([]));
  try {
    const result = await h.run(
      shared.run({
        account: "personal",
        intent: "read",
        origin: DE,
        steps: readStore,
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success.results.store, { origin: DE });
  } finally {
    await h.close();
  }
});

test("a write approved for one origin is refused on another, with nothing sent", async () => {
  const orders: string[] = [];
  const h = await withWebSessions(market, storePages(orders));
  try {
    await h.connect("personal", { origins: [COM, DE] });
    const forDe = await Effect.runPromise(approvedFor(DE));
    // Through the kit: an approved write runs on its own origin and no other.
    const viaKit = await h.run(
      market.run({ account: "personal", intent: forDe, steps: buySteps })
    );
    assert.ok(viaKit._tag === "Failure");
    assert.equal(viaKit.failure._tag, "NotAllowed");
    // Past the kit: web-sessions holds the approval to its origin too.
    const direct = await h.run(
      call(run, {
        account: "personal",
        intent: { approval: forDe.approval, write: forDe.write },
        origin: COM,
        site: "market",
        steps: buySteps,
      })
    );
    assert.ok(direct._tag === "Failure");
    assert.equal(direct.failure._tag, "NotAllowed");
    assert.match(direct.failure.message, /not this run's origin/u);
    // Approved for the first origin by leaving it out: not for another either.
    const forFirst = await Effect.runPromise(approvedFor(undefined));
    const elsewhere = await h.run(
      call(run, {
        account: "personal",
        intent: { approval: forFirst.approval, write: forFirst.write },
        origin: DE,
        site: "market",
        steps: buySteps,
      })
    );
    assert.ok(elsewhere._tag === "Failure");
    assert.equal(elsewhere.failure._tag, "NotAllowed");
    assert.deepEqual(h.seen, []);
    assert.deepEqual(orders, []);
    // On the origin it was approved for, it goes.
    const there = await h.run(
      market.run({
        account: "personal",
        intent: forDe,
        origin: DE,
        steps: buySteps,
      })
    );
    assert.ok(there._tag === "Success", JSON.stringify(there));
    assert.deepEqual(orders, [DE]);
  } finally {
    await h.close();
  }
});

test("a renewal checks the call's own origin for whether it is signed in", async () => {
  const h = await withWebSessions(market, {
    ...storePages([]),
    [`${DE}/api/balance`]: (r) =>
      r.account === undefined ? { status: 401 } : { json: { credits: 2 } },
  });
  try {
    await h.connect("personal", { origins: [COM, DE] });
    h.signOut("personal");
    // Turned away as signed out, the site's own pages get one chance: on this call's origin.
    const result = await h.run(
      market.json({
        account: "personal",
        method: "GET",
        origin: DE,
        path: "/api/balance",
      })
    );
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "NeedsPerson");
    const probed = h.seen
      .filter((r) => r.path === "/account")
      .map((r) => r.origin);
    assert.deepEqual(probed, [DE]);
  } finally {
    await h.close();
  }
});

test("a session signed in only on another store is checked there", async () => {
  const h = await withWebSessions(market, storePages([]));
  try {
    await h.connect("personal", { origins: [DE] });
    const checked = await h.run(
      call(check, { account: "personal", site: "market" })
    );
    assert.ok(checked._tag === "Success", JSON.stringify(checked));
    assert.equal(checked.success.state, "connected");
    assert.deepEqual(
      h.seen.filter((r) => r.path === "/account").map((r) => r.origin),
      [DE]
    );
  } finally {
    await h.close();
  }
});

test("the person signs in on another origin at that origin's provider, and the first store stays signed in", async () => {
  const h = await withWebSessions(
    market,
    {
      ...storePages([]),
      // The provider of the second store: signing in there sets that store's session.
      [`${ID_DE}/signin`]: {
        headers: { "set-cookie": "session=personal; Path=/" },
        html: signInForm,
      },
    },
    { person: async () => await Promise.resolve(true) }
  );
  try {
    const nowhere = await h.run(
      call(canSignIn, {
        account: "personal",
        origin: "https://www.market.fr",
        site: "market",
      }),
      { worker: "connect" }
    );
    assert.ok(nowhere._tag === "Failure");
    assert.equal(nowhere.failure._tag, "NotAllowed");
    const started = await h.run(
      call(signIn, {
        account: "personal",
        again: true,
        origin: DE,
        site: "market",
      }),
      { worker: "connect" }
    );
    assert.ok(started._tag === "Success", JSON.stringify(started));
    const done = await h.run(
      until(
        "the sign-in to finish",
        call(listAccounts, { site: "market" }),
        (l) => l.accounts[0]?.state !== "signing_in"
      ),
      { worker: "connect" }
    );
    assert.ok(done._tag === "Success");
    assert.equal(done.success.accounts[0]?.state, "connected");
    // Connect reads each site's origins and which signs in where.
    const [listed] = done.success.sites ?? [];
    assert.equal(listed?.site, "market");
    assert.equal(listed?.origins.length, 4);
    assert.equal(Object.keys(listed?.sign_in_at ?? {}).length, 2);
    // The sign-in page was the second store's provider's, then its own account page.
    const visits = h.seen.map((r) => `${r.method} ${r.origin}${r.path}`);
    assert.equal(visits[0], `GET ${ID_DE}/signin`);
    assert.ok(visits.includes(`GET ${DE}/account`), visits.join(", "));
    assert.ok(!visits.includes(`GET ${COM}/`), visits.join(", "));
    // Both stores run: the second as just signed in, the first on the session it had.
    for (const origin of [DE, COM]) {
      // oxlint-disable-next-line no-await-in-loop -- one store after the other, as a person would
      const read = await h.run(
        market.run({
          account: "personal",
          intent: "read",
          origin,
          steps: readStore,
        })
      );
      assert.ok(read._tag === "Success", `${origin}: ${JSON.stringify(read)}`);
      assert.deepEqual(read.success.results.store, { origin });
    }
  } finally {
    await h.close();
  }
});

test("a copy of a site seen from another origin keeps the origin it was registered with first", () => {
  const seen = reorder(market.site, DE);
  assert.equal(seen.origins[0], DE);
  // Spread, as any later step may copy it: the registered first origin goes along.
  const copied = { ...seen, pages: [...seen.pages] };
  assert.equal(firstOrigin(copied), COM);
  assert.equal(firstOrigin(reorder(copied, ID_DE)), COM);
  assert.equal(firstOrigin(market.site), COM);
});

/** A saved session signed in on `on`, its one cookie and its time `value`. */
const session = (on: readonly string[], value: string): Saved => ({
  cookies: [{ domain: "market.com", name: "s", path: "/", value }],
  saved_at: value,
  signed_in_on: on,
  storage: {},
});

test("a sign-in on one origin saved over a session another call changed meanwhile keeps both origins", () => {
  // The sign-in started from the session signed in on the first store and added the second.
  const before = session([COM], "1");
  const after = session([COM, DE], "3");
  // Meanwhile a run saved a rotated cookie: the store holds the first store's list.
  const stored = session([COM], "2");
  assert.deepEqual(rebased(stored, before, after).signed_in_on, [COM, DE]);
  // A call that signed in nowhere new keeps the stored list as it is.
  assert.deepEqual(
    rebased(session([COM, DE], "2"), before, session([COM], "3")).signed_in_on,
    [COM, DE]
  );
});

const originSession = (origin: string, value: string): Saved =>
  signedInHere(reorder(market.site, origin), empty, {
    cookies: [
      {
        domain: new URL(origin).hostname,
        name: "sid",
        path: "/",
        value,
      },
    ],
    saved_at: value,
    session_storage: { [origin]: { tab: value } },
    storage: { [origin]: { token: value } },
  });

test("overlapping sign-ins on two origins retain both sessions and origin bindings", async () => {
  const sessions = memorySessions();
  const first = originSession(COM, "com-session");
  const second = originSession(DE, "de-session");
  const result = await Effect.runPromise(
    Effect.result(
      Effect.all(
        [
          saveSignIn(market.site, "personal", empty, first),
          saveSignIn(reorder(market.site, DE), "personal", empty, second),
        ],
        { concurrency: 2 }
      ).pipe(Effect.provide(sessions))
    )
  );

  assert.equal(result._tag, "Success", JSON.stringify(result));
  const saved = sessions.kept.get("market/personal");
  assert.ok(saved);
  assert.deepEqual(saved.signed_in_on?.toSorted(), [COM, DE]);
  assert.deepEqual(saved.cookies.map((cookie) => cookie.value).toSorted(), [
    "com-session",
    "de-session",
  ]);
  assert.deepEqual(saved.storage, {
    [COM]: { token: "com-session" },
    [DE]: { token: "de-session" },
  });
  assert.deepEqual(saved.session_storage, {
    [COM]: { tab: "com-session" },
    [DE]: { tab: "de-session" },
  });
});

/** A session's cookies by name, and the same again in its storage. */
const holding = (held: Record<string, string>, time: string): Saved => ({
  cookies: Object.entries(held).map(([name, value]) => ({
    domain: "market.com",
    name,
    path: "/",
    value,
  })),
  saved_at: time,
  session_storage: { [COM]: held },
  storage: { [COM]: held },
});

const { sign_in_at: _own, ...oneSignIn } = market.site;
for (const [what, site, tab, expected] of [
  // Its tab began empty: what it holds is the session.
  [
    "is the whole session where all origins share it",
    oneSignIn,
    { sid: "B" },
    { sid: "B" },
  ],
  // Its tab began from the stored session: what it neither set nor removed can be another store's.
  [
    "sets and removes its own where origins sign in on their own",
    market.site,
    { currency: "CHF", sid: "B" },
    { currency: "EUR", other: "store", sid: "B" },
  ],
] as const) {
  test(`a sign-in ${what}, whatever a call on the old session stored meanwhile`, async () => {
    const before = holding({ currency: "CHF", remember: "A", sid: "A" }, "1");
    const renewed = { currency: "EUR", remember: "A2", sid: "A2" };
    const key = `${site.id}/personal`;
    const sessions = memorySessions({ [key]: before });
    await Effect.runPromise(
      Effect.gen(function* overlapping() {
        const other = holding({ ...renewed, other: "store" }, "2");
        yield* saveChanges(site, "personal", before, other);
        yield* saveSignIn(site, "personal", before, holding(tab, "3"));
        // A call that ends after the sign-in brings none of it back.
        yield* saveChanges(site, "personal", before, holding(renewed, "4"));
      }).pipe(Effect.provide(sessions))
    );
    const saved = sessions.kept.get(key);
    assert.ok(saved);
    assert.deepEqual(
      Object.fromEntries(saved.cookies.map((c) => [c.name, c.value])),
      expected
    );
    assert.deepEqual(saved.storage, { [COM]: expected });
    assert.deepEqual(saved.session_storage, { [COM]: expected });
  });
}

test("a sign-in saved after an overlapping call keeps the call's rotated cookie", async () => {
  const before: Saved = {
    cookies: [
      { domain: "market.com", name: "rotated", path: "/", value: "old" },
    ],
    saved_at: "1",
    signed_in_on: [COM],
    storage: {},
  };
  const callAfter: Saved = {
    ...before,
    cookies: [
      { domain: "market.com", name: "rotated", path: "/", value: "call" },
    ],
    saved_at: "2",
  };
  const signInAfter: Saved = {
    ...before,
    cookies: [
      ...before.cookies,
      { domain: "market.de", name: "sid", path: "/", value: "sign-in" },
    ],
    saved_at: "3",
    signed_in_on: [COM, DE],
    storage: { [DE]: { token: "sign-in" } },
  };
  const sessions = memorySessions({ "market/personal": before });
  const result = await Effect.runPromise(
    Effect.result(
      Effect.gen(function* overlapping() {
        // Sign-in captured `before` while the call was in flight; it saves after the rotation.
        yield* saveChanges(market.site, "personal", before, callAfter);
        yield* saveSignIn(market.site, "personal", before, signInAfter);
      }).pipe(Effect.provide(sessions))
    )
  );

  assert.equal(result._tag, "Success", JSON.stringify(result));
  const saved = sessions.kept.get("market/personal");
  assert.ok(saved);
  assert.equal(
    saved.cookies.find((cookie) => cookie.name === "rotated")?.value,
    "call"
  );
  assert.ok(saved.cookies.some((cookie) => cookie.value === "sign-in"));
  assert.deepEqual(saved.signed_in_on?.toSorted(), [COM, DE]);
});
