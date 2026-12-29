// A sign-in brought from the person's own browser: only the site's own cookies count, the site is
// asked once, and nothing is saved before the person says whose account it is.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { asUnit, call } from "iii-effect";
import { test } from "vitest";

import { siteCookies } from "../src/brought-cookies.ts";
import {
  bringSignInLive,
  confirmBroughtLive,
  dropBroughtLive,
} from "../src/brought.ts";
import {
  bringSignIn,
  confirmBrought,
  dropBrought,
  register,
  signIn,
  signOut,
} from "../src/contracts.ts";
import type { Site } from "../src/contracts.ts";
import { key, shop, SHOWS, who, world } from "./unconfirmed-world.ts";

type World = ReturnType<typeof world>;

const named: Site = { ...shop, signed_in_as: { css: "[data-user]" } };
/** What a leak would show: made up, and searched for in everything the worker says. */
const VALUE = "marked-session-value";

const cookie = (domain: string, more: Partial<Sent> = {}): Sent => ({
  domain,
  host_only: true,
  name: "sid",
  value: VALUE,
  ...more,
});
type Sent = (typeof bringSignIn.input.Type)["secret_cookies"][number];
const OWN = [cookie("shop.example.com")];

const bring = (w: World, cookies: readonly Sent[] = OWN) =>
  w.passing(
    "the site's answer",
    call(bringSignIn, { ...who, secret_cookies: cookies })
  );

/** The sign-in that waits for its yes; anything else fails the test. */
const asking = (w: World, cookies: readonly Sent[] = OWN) =>
  bring(w, cookies).pipe(
    Effect.map((answer) => {
      assert.ok(answer.outcome === "ask", JSON.stringify(answer));
      return answer;
    })
  );

const yes = (w: World, id: string) =>
  w.passing("the yes", call(confirmBrought, { ...who, sign_in: id }));

const done = async <A, E>(
  w: World,
  effect: Parameters<typeof w.h.run<A, E>>[0],
  caller?: string
) => {
  const result = await w.h.run(effect, caller);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

const memberWorld = (site: Site = named) => {
  const w = world();
  w.site.shows = SHOWS.member;
  return { registered: call(register, site), w };
};

const no = (id: string) => call(dropBrought, { ...who, sign_in: id });

test("a brought sign-in connects the account only after the person's yes", async () => {
  const { registered, w } = memberWorld();
  const { answer, after } = await done(
    w,
    Effect.gen(function* brought() {
      yield* registered;
      const asked = yield* asking(w);
      assert.equal(w.h.kept.size, 0, "nothing is saved before the yes");
      assert.equal(yield* w.row, undefined, "nor is there an account");
      const connected = yield* yes(w, asked.sign_in_id);
      assert.deepEqual(connected, { connected: true });
      assert.deepEqual(yield* yes(w, asked.sign_in_id), { connected: false });
      return { after: yield* w.row, answer: asked };
    })
  );
  assert.equal(answer.name, "Ada");
  assert.equal(answer.before, "new");
  assert.equal(after?.state, "connected");
  assert.equal(w.h.kept.get(key)?.signed_in_as, "Ada");
  assert.ok(w.sent.every(({ cookie: sent }) => sent === `sid=${VALUE}`));
  assert.equal(w.h.browser.opened.count, 1, "one click, one visit");
  assert.equal(w.h.browser.opened.open, 0);
});

test("a sign-in open in its tab goes on through a refusal and a no, and ends with a yes", async () => {
  const { registered, w } = memberWorld();
  await done(
    w,
    Effect.gen(function* beside() {
      yield* registered;
      // Whoever is in the open tab is a visitor, and so is a sign-in that is over.
      for (const visitor of ["", w.site.sid, "over"]) {
        w.expired.add(visitor);
      }
      const over = [cookie("shop.example.com", { value: "over" })];
      const { sign_in_id: open } = yield* w.passing(
        "the tab",
        call(signIn, who)
      );
      yield* w.askedTimes(1);
      const goesOn = Effect.gen(function* stillOpen() {
        assert.equal((yield* w.row)?.active_sign_in, open);
        assert.equal(w.h.browser.opened.open, 1);
      });
      assert.equal((yield* bring(w, over)).outcome, "refused");
      yield* goesOn;
      assert.deepEqual(yield* no((yield* asking(w)).sign_in_id), {
        dropped: true,
      });
      yield* goesOn;
      yield* yes(w, (yield* asking(w)).sign_in_id);
      yield* w.wait(
        "the tab to close",
        Effect.sync(() => w.h.browser.opened.open),
        (tabs) => tabs === 0
      );
      const row = yield* w.row;
      assert.equal(row?.state, "connected");
      assert.equal(row.active_sign_in, null);
      assert.equal(w.h.kept.get(key)?.cookies[0]?.value, VALUE);
    })
  );
});

test("the worker says no cookie's value in an answer, an event or its state", async () => {
  const { registered, w } = memberWorld();
  const answers = await done(
    w,
    Effect.gen(function* brought() {
      yield* registered;
      const asked = yield* asking(w);
      return [asked, yield* yes(w, asked.sign_in_id), yield* w.row];
    })
  );
  const said = JSON.stringify([answers, w.h.events]);
  assert.ok(!said.includes(VALUE), "the value stays in the session alone");
  assert.ok(
    !said.includes("Ada") || !JSON.stringify(w.h.events).includes("Ada")
  );
});

test("a no, a time that ran out and a newer one leave the account as it was", async () => {
  const { registered, w } = memberWorld();
  await done(
    w,
    Effect.gen(function* left() {
      yield* registered;
      yield* yes(w, (yield* asking(w)).sign_in_id);
      const session = w.h.kept.get(key);
      const other = [cookie("shop.example.com", { value: "another-session" })];

      const refused = yield* asking(w, other);
      assert.deepEqual(yield* no(refused.sign_in_id), { dropped: true });
      assert.deepEqual(yield* yes(w, refused.sign_in_id), { connected: false });

      const late = yield* asking(w, other);
      yield* TestClock.adjust("11 minutes");
      assert.deepEqual(yield* yes(w, late.sign_in_id), { connected: false });

      const older = yield* asking(w, other);
      yield* asking(w, other);
      assert.deepEqual(yield* yes(w, older.sign_in_id), { connected: false });

      assert.equal((yield* w.row)?.state, "connected");
      assert.deepEqual(w.h.kept.get(key), session);
      assert.equal(w.h.unconfirmed.size, 0);
    })
  );
});

test("a yes counts only for the account as it was when it was asked about", async () => {
  const { registered, w } = memberWorld();
  await done(
    w,
    Effect.gen(function* changed() {
      yield* registered;
      const other = [cookie("shop.example.com", { value: "another-session" })];
      // Asked about a new account; meanwhile one of that name signs in in its own tab.
      const asked = yield* asking(w, other);
      assert.equal(asked.before, "new");
      yield* w.signedInOnce();
      const session = w.h.kept.get(key);
      assert.ok(session !== undefined);
      assert.deepEqual(yield* yes(w, asked.sign_in_id), { connected: false });
      assert.equal((yield* w.row)?.state, "connected");
      assert.deepEqual(w.h.kept.get(key), session);
      // Asked about that one; meanwhile it is removed.
      const again = yield* asking(w, other);
      yield* call(signOut, who);
      assert.deepEqual(yield* yes(w, again.sign_in_id), { connected: false });
      assert.equal(w.h.kept.size, 0);
    })
  );
});

for (const [shows, why] of [
  ["form", "signed_out"],
  ["visitor", "signed_out"],
  ["captcha", "captcha"],
] as const) {
  test(`a brought sign-in the site answers with ${shows} is refused and touches nothing`, async () => {
    const { registered, w } = memberWorld();
    await done(
      w,
      Effect.gen(function* refused() {
        yield* registered;
        yield* yes(w, (yield* asking(w)).sign_in_id);
        const session = w.h.kept.get(key);
        w.site.shows = SHOWS[shows];
        const visits = w.h.browser.opened.count;
        const answer = yield* bring(w);
        assert.deepEqual(answer, { ignored: 0, outcome: "refused", why });
        assert.equal(w.h.browser.opened.count, visits + 1, "asked once");
        assert.equal((yield* w.row)?.state, "connected");
        assert.deepEqual(w.h.kept.get(key), session);
        assert.equal(w.h.unconfirmed.size, 0, "nothing for the hourly job");
      })
    );
  });
}

test("another person's sign-in is said to be another account than before", async () => {
  const { registered, w } = memberWorld();
  const seen = await done(
    w,
    Effect.gen(function* others() {
      yield* registered;
      yield* yes(w, (yield* asking(w)).sign_in_id);
      const same = yield* asking(w);
      w.site.shows = "<main data-user>Grace</main>";
      return [same, yield* asking(w)].map(({ before, name }) => ({
        before,
        name,
      }));
    })
  );
  assert.deepEqual(seen, [
    { before: "same", name: "Ada" },
    { before: "other", name: "Grace" },
  ]);
});

test("a site that does not say whose account it is still needs the yes", async () => {
  const { registered, w } = memberWorld(shop);
  await done(
    w,
    Effect.gen(function* unnamed() {
      yield* registered;
      const first = yield* asking(w);
      assert.equal(first.name, undefined);
      assert.equal(w.h.kept.size, 0);
      yield* yes(w, first.sign_in_id);
      assert.equal((yield* asking(w)).before, "unknown");
    })
  );
});

test("only cookies of the site's own hosts count, whoever sends them", async () => {
  const { registered, w } = memberWorld();
  const strangers = [
    cookie("com", { host_only: false, name: "suffix" }),
    cookie("co.uk", { host_only: false, name: "suffix-of-two" }),
    cookie(".CO.UK.", { host_only: false, name: "suffix-written-oddly" }),
    cookie("github.io", { host_only: false, name: "shared-by-many" }),
    cookie("example.com", { name: "parent-alone" }),
    cookie("accounts.google.com", { name: "elsewhere" }),
    cookie("other.example.com", { name: "sibling" }),
    cookie("notshop.example.com", { name: "ending" }),
    cookie("shop.example.com", { name: "cf_clearance" }),
    cookie("shop.example.com", { expires: -1, name: "expired" }),
  ];
  await done(
    w,
    Effect.gen(function* filtered() {
      yield* registered;
      const none = yield* bring(w, strangers);
      assert.deepEqual(none, {
        ignored: strangers.length,
        outcome: "refused",
        why: "no_cookies",
      });
      assert.equal(w.h.browser.opened.count, 0, "the site is not asked");
      assert.equal(yield* w.row, undefined, "no account comes of it");
      const some = yield* asking(w, [
        ...strangers,
        cookie(".Example.com", { host_only: false }),
      ]);
      assert.equal(some.ignored, strangers.length);
      yield* yes(w, some.sign_in_id);
    })
  );
  assert.deepEqual(
    w.h.kept.get(key)?.cookies.map(({ domain, name }) => ({ domain, name })),
    [{ domain: ".example.com", name: "sid" }]
  );
});

test("a prefixed cookie is saved as its name promises, since a browser refuses the whole set otherwise", async () => {
  const { registered, w } = memberWorld();
  const host = "shop.example.com";
  await done(
    w,
    Effect.gen(function* prefixed() {
      yield* registered;
      const asked = yield* asking(w, [
        ...OWN,
        cookie(host, { name: "__Host-a", path: "/deep", secure: false }),
        cookie(host, { host_only: false, name: "__Host-b" }),
        cookie("example.com", { host_only: false, name: "__Host-c" }),
        cookie("example.com", { host_only: false, name: "__Secure-d" }),
      ]);
      assert.equal(asked.ignored, 1, "one of another host's is nobody's here");
      yield* yes(w, asked.sign_in_id);
    })
  );
  assert.deepEqual(
    w.h.kept
      .get(key)
      ?.cookies.filter(({ name }) => name.startsWith("__"))
      .map(({ domain, name, secure }) => [name, domain, secure]),
    [
      ["__Host-a", host, true],
      ["__Host-b", host, true],
      ["__Secure-d", ".example.com", true],
    ]
  );
});

/** The shop at another host, and what of a shared cookie counts there. */
const described = (host: string): Site => ({
  ...named,
  origins: [`https://${host}`],
});

const sharedAt = (site: Site, domain: string) =>
  siteCookies(site, [cookie(domain, { host_only: false })], 0).own.map(
    (each) => each.domain
  );

test("a public suffix above the site's own host is nobody's, and what is shared below it counts", () => {
  const shopUk = described("www.shop.co.uk");
  assert.deepEqual(sharedAt(shopUk, "co.uk"), []);
  assert.deepEqual(sharedAt(shopUk, ".CO.UK"), []);
  assert.deepEqual(sharedAt(shopUk, ".shop.co.uk"), [".shop.co.uk"]);
  const pages = described("someone.github.io");
  assert.deepEqual(sharedAt(pages, "github.io"), []);
  assert.deepEqual(sharedAt(pages, "someone.github.io"), [
    ".someone.github.io",
  ]);
});

/** A handler run without a call around it, with an event of its own. */
const alone = asUnit("test", {});

for (const caller of ["code-runner", "harness", "mcp-server", "queue"]) {
  test(`${caller} neither brings a sign-in nor says yes to one`, async () => {
    const { registered, w } = memberWorld();
    const id = await done(
      w,
      Effect.gen(function* setUp() {
        yield* registered;
        return (yield* asking(w)).sign_in_id;
      })
    );
    // The handlers themselves: the test layer names every call after its own worker.
    const asked = { ...who, sign_in: id };
    const brought = await w.h.run(
      bringSignInLive.handler({ ...who, secret_cookies: OWN }).pipe(alone),
      caller
    );
    const said = await w.h.run(
      confirmBroughtLive.handler(asked).pipe(alone),
      caller
    );
    const dropped = await w.h.run(
      dropBroughtLive.handler(asked).pipe(alone),
      caller
    );
    for (const result of [brought, said, dropped]) {
      assert.ok(result._tag === "Failure");
      assert.ok(JSON.stringify(result.failure).includes("NotAllowed"));
    }
    assert.equal(w.h.kept.size, 0);
  });
}
