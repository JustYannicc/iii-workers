// A sign-in kept as not confirmed, afterwards: checked again by hand, when the account's own
// session ends, or once the site's description changed; and every way it ends.
import assert from "node:assert/strict";

import { Clock, Effect, Option } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { siteOf } from "../src/account-of.ts";
import {
  check,
  discard,
  json,
  listAccounts,
  register,
  run,
  signIn,
  signOut,
} from "../src/contracts.ts";
import { findAccount } from "../src/records.ts";
import { withRenewal } from "../src/renewal.ts";
import { needsPerson } from "../src/session.ts";
import { Sessions } from "../src/store.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness, SHOP, sweepNow, until } from "./harness.ts";
import {
  app,
  key,
  passing,
  shop,
  SHOWS,
  who,
  world,
} from "./unconfirmed-world.ts";

type World = ReturnType<typeof world>;

/** An account whose only sign-in is the kept one. */
const kept = (w: World) =>
  Effect.gen(function* setUp() {
    yield* w.registered;
    yield* w.signedInOnce();
    assert.equal(w.h.unconfirmed.size, 1);
    w.sent.length = 0;
  });

/** An account connected on its own session, `first`, with a later sign-in, `second`, kept. */
const both = (w: World) =>
  Effect.gen(function* setUp() {
    w.site.shows = SHOWS.member;
    yield* w.registered;
    yield* w.signedInOnce();
    w.site.shows = SHOWS.unsure;
    w.site.sid = "second";
    yield* w.signedInOnce(true);
    assert.equal(w.h.unconfirmed.size, 1);
    w.sent.length = 0;
  });

const byHand = (w: World) => w.passing("the check", call(check, who));
const tabsOf = (w: World) => w.h.browser.opened.count;
const ok = <A>(
  result:
    | { readonly _tag: "Success"; readonly success: A }
    | { readonly _tag: "Failure"; readonly failure: unknown }
) => {
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

/** The check now looks for another element, which the unsure page has. */
const corrected = { ...shop, signed_in: { ...shop.signed_in, css: "main" } };

test("a check that now says yes connects the account on the kept sign-in", async () => {
  const w = world();
  const answer = ok(
    await w.h.run(
      Effect.gen(function* confirm() {
        yield* kept(w);
        yield* TestClock.adjust("1 minute");
        w.site.shows = SHOWS.member;
        const checked = yield* byHand(w);
        const used = yield* w.passing(
          "a json call",
          call(json, { ...who, method: "GET", path: "/api/cart" })
        );
        return { checked, used };
      })
    )
  );
  assert.equal(answer.checked.state, "connected");
  assert.equal(answer.used.status, 200);
  assert.equal(w.h.unconfirmed.size, 0);
  assert.equal(w.h.kept.get(key)?.storage[app]?.token, "token-first");
  assert.ok(w.sent.some(({ cookie }) => cookie === "sid=first"));
});

test("a check that meets the sign-in form drops the kept sign-in", async () => {
  const w = world();
  const checked = ok(
    await w.h.run(
      Effect.gen(function* refuse() {
        yield* kept(w);
        yield* TestClock.adjust("1 minute");
        w.site.shows = SHOWS.form;
        return yield* byHand(w);
      })
    )
  );
  assert.equal(checked.state, "needs_person");
  assert.equal(checked.why, "signed_out");
  assert.equal(w.h.unconfirmed.size + w.h.kept.size, 0);
});

for (const shows of ["captcha", "code", "identity"] as const) {
  test(`a check that meets a page showing ${shows} keeps the sign-in for the next one`, async () => {
    const w = world();
    const answer = ok(
      await w.h.run(
        Effect.gen(function* asked() {
          yield* kept(w);
          const before = w.h.unconfirmed.get(key)?.session;
          yield* TestClock.adjust("1 minute");
          w.site.shows = SHOWS[shows];
          const first = yield* byHand(w);
          assert.deepEqual(w.h.unconfirmed.get(key)?.session, before);
          yield* TestClock.adjust("1 minute");
          w.site.shows = SHOWS.member;
          return { first, second: yield* byHand(w) };
        })
      )
    );
    assert.equal(answer.first.why, "not_confirmed");
    assert.equal(answer.second.state, "connected");
  });
}

test("a check whose tab never opened can be made again at once", async () => {
  const w = world();
  const answer = ok(
    await w.h.run(
      Effect.gen(function* unopened() {
        yield* kept(w);
        yield* TestClock.adjust("1 minute");
        w.site.shows = SHOWS.member;
        w.hooks.noTab = true;
        const first = yield* byHand(w);
        w.hooks.noTab = false;
        return { first, second: yield* byHand(w) };
      })
    )
  );
  assert.equal(answer.first.why, "not_confirmed");
  assert.equal(answer.second.state, "connected");
});

test("a check that still cannot tell keeps it, and the next one waits a minute", async () => {
  const w = world();
  const answer = ok(
    await w.h.run(
      Effect.gen(function* unsure() {
        yield* kept(w);
        const tabs = tabsOf(w);
        const first = yield* w.passing(
          "a check",
          Effect.flip(call(check, who))
        );
        assert.equal(tabsOf(w), tabs);
        yield* TestClock.adjust("1 minute");
        const second = yield* byHand(w);
        const third = yield* w.passing(
          "a check",
          Effect.flip(call(check, who))
        );
        return { first, opened: tabsOf(w) - tabs, second, third };
      })
    )
  );
  assert.equal(answer.second.why, "not_confirmed");
  assert.equal(answer.opened, 1);
  for (const early of [answer.first, answer.third]) {
    assert.ok(early._tag === "TooFast");
    assert.ok(early.retry_after_ms > 0 && early.retry_after_ms <= 60_000);
  }
  assert.equal(w.h.unconfirmed.get(key)?.session.cookies[0]?.value, "first");
});

test("an account whose old session ends goes over to its kept sign-in", async () => {
  const w = world();
  const checked = ok(
    await w.h.run(
      Effect.gen(function* lapse() {
        yield* both(w);
        yield* TestClock.adjust("1 minute");
        w.site.shows = SHOWS.member;
        w.expired.add("first");
        return yield* byHand(w);
      })
    )
  );
  assert.equal(checked.state, "connected");
  assert.equal(w.h.kept.get(key)?.cookies[0]?.value, "second");
  assert.equal(w.h.unconfirmed.size, 0);
});

test("a call that finds the old session ended uses the kept one only once a check confirmed it", async () => {
  const w = world();
  const read = ok(
    await w.h.run(
      Effect.gen(function* lapse() {
        yield* both(w);
        yield* TestClock.adjust("1 minute");
        w.site.shows = SHOWS.member;
        w.expired.add("first");
        return yield* w.passing(
          "a json call",
          call(json, { ...who, method: "GET", path: "/api/cart" })
        );
      })
    )
  );
  assert.equal(read.status, 200);
  const seconds = w.sent.filter(({ cookie }) => cookie === "sid=second");
  const checkedAt = seconds.findIndex(({ path }) => path === "/account");
  const usedAt = seconds.findIndex(({ path }) => path === "/api/cart");
  assert.ok(checkedAt !== -1 && checkedAt < usedAt, JSON.stringify(seconds));
  assert.equal(w.h.unconfirmed.size, 0);
});

test("a call that finds the old session ended never uses a kept one that stays unsure", async () => {
  const w = world();
  const answer = ok(
    await w.h.run(
      Effect.gen(function* lapse() {
        yield* both(w);
        yield* TestClock.adjust("1 minute");
        w.expired.add("first");
        const failure = yield* w.passing(
          "a run",
          Effect.flip(call(json, { ...who, method: "GET", path: "/api/cart" }))
        );
        return { failure, row: yield* w.row };
      })
    )
  );
  assert.equal(answer.failure._tag, "NeedsPerson");
  assert.equal(answer.row?.why, "not_confirmed");
  assert.ok(
    !w.sent.some(
      ({ cookie, path }) => cookie === "sid=second" && path === "/api/cart"
    )
  );
});

test("the hourly job checks again once after the description changed, not within six hours", async () => {
  const w = world();
  const counts = ok(
    await w.h.run(
      Effect.gen(function* sweeps() {
        yield* kept(w);
        const start = tabsOf(w);
        const opened: number[] = [];
        const sweep = Effect.gen(function* one() {
          yield* w.sweep;
          opened.push(tabsOf(w) - start);
        });
        // No change: never.
        yield* TestClock.adjust("7 hours");
        yield* sweep;
        // Another name or pace changes nothing the check depends on.
        yield* w.describe({ ...shop, name: "The Shop" });
        yield* sweep;
        // Changed, and long enough since the last check: once.
        const other = { ...shop.signed_in, css: "#member" };
        yield* w.describe({ ...shop, signed_in: other });
        yield* sweep;
        yield* sweep;
        // Changed again: not within six hours of that one.
        yield* w.describe(corrected);
        yield* TestClock.adjust("5 hours");
        yield* sweep;
        const waiting = yield* w.row;
        yield* TestClock.adjust("2 hours");
        yield* sweep;
        return { after: yield* w.row, opened, waiting };
      })
    )
  );
  assert.deepEqual(counts.opened, [0, 0, 1, 1, 1, 2]);
  assert.equal(counts.waiting?.why, "not_confirmed");
  assert.equal(counts.after?.state, "connected");
  assert.equal(w.h.unconfirmed.size, 0);
});

test("the hourly job's real no leaves an account that works alone", async () => {
  const w = world();
  const row = ok(
    await w.h.run(
      Effect.gen(function* sweeps() {
        yield* both(w);
        yield* w.describe(corrected);
        yield* TestClock.adjust("7 hours");
        w.site.shows = SHOWS.form;
        yield* w.sweep;
        return yield* w.row;
      })
    )
  );
  assert.equal(row?.state, "connected");
  assert.equal(w.h.unconfirmed.size, 0);
  assert.equal(w.h.kept.get(key)?.cookies[0]?.value, "first");
});

test("a description that names a new host never gets the kept sign-in", async () => {
  for (const by of ["hand", "job"] as const) {
    const w = world();
    // oxlint-disable-next-line no-await-in-loop -- one world after the other
    const result = await w.h.run(
      Effect.gen(function* moved() {
        yield* kept(w);
        yield* w.describe({
          ...shop,
          origins: [app, "https://new.example.com"],
        });
        yield* TestClock.adjust("7 hours");
        const tabs = tabsOf(w);
        yield* by === "hand" ? byHand(w) : w.sweep;
        return { opened: tabsOf(w) - tabs, row: yield* w.row };
      })
    );
    const { opened, row } = ok(result);
    assert.equal(opened, 0, by);
    assert.equal(row?.state, "needs_person");
    assert.equal(row.why, "never_signed_in");
  }
});

test("after seven days it is gone, and never used even where the job did not run", async () => {
  for (const by of ["hand", "job"] as const) {
    const w = world();
    // oxlint-disable-next-line no-await-in-loop -- one world after the other
    const result = await w.h.run(
      Effect.gen(function* expire() {
        yield* kept(w);
        w.site.shows = SHOWS.member;
        const tabs = tabsOf(w);
        yield* TestClock.adjust("7 days");
        yield* by === "hand" ? byHand(w) : w.sweep;
        return { opened: tabsOf(w) - tabs, row: yield* w.row };
      })
    );
    const { opened, row } = ok(result);
    assert.equal(opened, 0, by);
    assert.equal(row?.why, "never_signed_in");
    assert.equal(w.h.kept.size, 0);
    if (by === "job") {
      assert.equal(w.h.unconfirmed.size, 0);
    }
  }
});

test("a later sign-in that connects drops the kept one, and one that is kept replaces it", async () => {
  const w = world();
  ok(
    await w.h.run(
      Effect.gen(function* again() {
        yield* kept(w);
        const before = w.h.unconfirmed.get(key);
        w.site.sid = "second";
        yield* w.signedInOnce();
        const newer = w.h.unconfirmed.get(key);
        assert.notEqual(newer?.id, before?.id);
        assert.equal(newer?.session.cookies[0]?.value, "second");
        w.site.shows = SHOWS.member;
        yield* w.signedInOnce();
      })
    )
  );
  assert.equal(w.h.unconfirmed.size, 0);
  assert.equal(w.h.kept.size, 1);
});

test("a later attempt that fails leaves the kept sign-in to check", async () => {
  const w = world();
  const account = ok(
    await w.h.run(
      Effect.gen(function* again() {
        yield* kept(w);
        w.site.shows = SHOWS.form;
        yield* w.passing("the tab", call(signIn, who));
        yield* w.press(w.presses.length, false);
        return yield* w.settled;
      })
    )
  );
  assert.equal(account?.why, "not_confirmed");
  assert.equal(account.sign_ins?.at(-1)?.why, "sign_in_incomplete");
  assert.equal(w.h.unconfirmed.size, 1);
});

test("the site's own worker cannot discard a kept sign-in", async () => {
  const h = harness({ caller: "shop", owners: { "stand-in": "shop" } });
  const refused = await Effect.runPromise(
    Effect.gen(function* owner() {
      yield* call(register, shop);
      return yield* Effect.flip(call(discard, who));
    }).pipe(Effect.provide(h.worker))
  );
  assert.ok(refused._tag === "NotAllowed");
  assert.match(refused.reason, /account manager/u);
});

test("discarding a kept sign-in leaves the old session", async () => {
  const w = world();
  const answer = ok(
    await w.h.run(
      Effect.gen(function* discarding() {
        yield* both(w);
        const first = yield* call(discard, who);
        const second = yield* call(discard, who);
        return { first, row: yield* w.row, second };
      })
    )
  );
  assert.deepEqual(answer.first, { discarded: true });
  assert.deepEqual(answer.second, { discarded: false });
  assert.equal(answer.row?.state, "connected");
  assert.equal(w.h.kept.get(key)?.cookies[0]?.value, "first");
});

/** An account whose own session works, though a captcha had it need its person, with one kept. */
const challenged = (w: World) =>
  Effect.gen(function* setUp() {
    w.site.shows = SHOWS.member;
    yield* w.registered;
    yield* w.signedInOnce();
    w.site.shows = SHOWS.captcha;
    assert.equal((yield* byHand(w)).why, "captcha");
    w.site.shows = SHOWS.unsure;
    w.site.sid = "second";
    yield* w.signedInOnce(true);
    assert.equal((yield* w.row)?.why, "not_confirmed");
    w.site.shows = SHOWS.member;
  });

test("a check whose kept sign-in is over goes back to the old session that works", async () => {
  const w = world();
  const checked = ok(
    await w.h.run(
      Effect.gen(function* goingBack() {
        yield* challenged(w);
        yield* TestClock.adjust("1 minute");
        w.expired.add("second");
        return yield* byHand(w);
      })
    )
  );
  assert.equal(checked.state, "connected");
  assert.equal(w.h.unconfirmed.size, 0);
  assert.equal(w.h.kept.get(key)?.cookies[0]?.value, "first");
});

test("a check whose kept sign-in is over says what the old session met", async () => {
  const w = world();
  const checked = ok(
    await w.h.run(
      Effect.gen(function* captchaAgain() {
        yield* challenged(w);
        yield* TestClock.adjust("1 minute");
        w.expired.add("second");
        w.site.shows = SHOWS.captcha;
        return yield* byHand(w);
      })
    )
  );
  assert.equal(checked.why, "captcha");
  assert.equal(w.h.unconfirmed.size, 0);
});

test("the hourly job mends a row whose kept sign-in is gone", async () => {
  const w = world();
  const row = ok(
    await w.h.run(
      Effect.gen(function* mending() {
        yield* challenged(w);
        w.h.unconfirmed.delete(key);
        yield* w.sweep;
        return yield* w.row;
      })
    )
  );
  assert.equal(row?.state, "connected");
});

test("a confirmed sign-in is dated by its check, though its page moved after it", async () => {
  const w = world();
  const dates = ok(
    await w.h.run(
      Effect.gen(function* dating() {
        yield* challenged(w);
        yield* TestClock.adjust("1 minute");
        const own = w.h.kept.get(key);
        assert.ok(own !== undefined);
        const before = new Date(yield* Clock.currentTimeMillis).toISOString();
        // A later call saved the account's own session again.
        w.h.kept.set(key, { ...own, saved_at: before });
        yield* TestClock.adjust("1 second");
        w.hooks.moves = true;
        const { state } = yield* byHand(w);
        return { before, state };
      })
    )
  );
  assert.equal(dates.state, "connected");
  const saved = w.h.kept.get(key);
  assert.equal(saved?.cookies[0]?.value, "second");
  assert.ok(saved.saved_at > dates.before);
});

test("discarding goes back to the old session that works", async () => {
  const w = world();
  const row = ok(
    await w.h.run(
      Effect.gen(function* discarding() {
        yield* challenged(w);
        yield* w.passing("the discard", call(discard, who));
        return yield* w.row;
      })
    )
  );
  assert.equal(row?.state, "connected");
  assert.equal(w.h.kept.get(key)?.cookies[0]?.value, "first");
});

test("a call still on the old session uses the one another call just connected", async () => {
  const w = world();
  const ran = ok(
    await w.h.run(
      Effect.gen(function* overlapping() {
        yield* both(w);
        const sessions = yield* Sessions;
        const old = Option.getOrThrow(
          yield* sessions.read(who.site, who.account)
        );
        const second = Option.getOrThrow(
          yield* sessions.readUnconfirmed(who.site, who.account)
        ).session;
        const rec = Option.getOrThrow(
          yield* findAccount(who.site, who.account)
        );
        yield* TestClock.adjust("1 second");
        const at = new Date(yield* Clock.currentTimeMillis).toISOString();
        const site = yield* siteOf(who.site);
        const tried: (string | undefined)[] = [];
        const answer = yield* withRenewal(
          site,
          rec,
          old,
          { gapMs: 0, mostWaitMs: 0 },
          (saved) => {
            const sid = saved.cookies[0]?.value;
            tried.push(sid);
            return sid === "second"
              ? Effect.succeed("done")
              : Effect.fail(needsPerson(site, who.account, "signed_out"));
          }
        ).pipe(
          Effect.provideService(Sessions, {
            ...sessions,
            // By the time this call looks for the kept one, the other has connected it.
            readUnconfirmed: () =>
              sessions
                .write(
                  who.site,
                  who.account,
                  { ...second, saved_at: at },
                  { signedIn: true }
                )
                .pipe(Effect.andThen(Effect.succeedNone)),
          })
        );
        return { answer, tried };
      })
    )
  );
  assert.deepEqual(ran, { answer: "done", tried: ["first", "second"] });
});

test("a first sign-in that is discarded leaves an account nobody signed in", async () => {
  const w = world();
  const row = ok(
    await w.h.run(
      Effect.gen(function* discarding() {
        yield* kept(w);
        yield* call(discard, who);
        return yield* w.row;
      })
    )
  );
  assert.equal(row?.why, "never_signed_in");
  assert.equal(w.h.unconfirmed.size, 0);
});

test("removing the account removes what was kept for it", async () => {
  const w = world();
  const { forgotten } = ok(
    await w.h.run(
      Effect.gen(function* removing() {
        yield* both(w);
        return yield* call(signOut, who);
      })
    )
  );
  assert.equal(forgotten, true);
  assert.equal(w.h.unconfirmed.size + w.h.kept.size, 0);
});

test("a kept sign-in discarded during its check connects nothing", async () => {
  const w = world();
  const row = ok(
    await w.h.run(
      Effect.gen(function* race() {
        yield* kept(w);
        yield* TestClock.adjust("1 minute");
        w.site.shows = SHOWS.member;
        w.hooks.onAccount = async () => {
          w.h.unconfirmed.delete(key);
          await Promise.resolve();
        };
        yield* w.passing("the check", Effect.result(call(check, who)));
        return yield* w.row;
      })
    )
  );
  assert.equal(row?.state, "needs_person");
  assert.equal(w.h.kept.size, 0);
});

const COM = "https://www.market.com";
const DE = "https://www.market.de";
const market = {
  contract: 3,
  endpoints: [],
  id: "market",
  name: "Market",
  origins: [COM, "https://id.market.com", DE, "https://id.market.de"],
  pages: ["/account", "/orders"],
  sign_in: {
    password: "#password",
    path: "/signin",
    submit: "button",
    username: "#email",
  },
  sign_in_at: {
    [COM]: "https://id.market.com",
    [DE]: "https://id.market.de",
  },
  signed_in: { css: ".account", path: "/account" },
};

test("a second origin's sign-in that is not confirmed never touches the first, and joins it once it is", async () => {
  let confirms = false;
  const cookies: { host: string; cookie: string; path: string }[] = [];
  const browser = fakeBrowser({
    send: async (url, init) => {
      await Promise.resolve();
      const cookie = new Headers(init.headers).get("cookie") ?? "";
      cookies.push({ cookie, host: url.host, path: url.pathname });
      const shown = url.origin === COM || confirms;
      return new Response(
        shown ? '<p class="account">Ada</p>' : "<p>Willkommen</p>",
        cookie === ""
          ? { headers: { "set-cookie": `sid=${url.host}; Path=/` } }
          : {}
      );
    },
  });
  browser.person = async (tab, words) => {
    // The person ends on the store they sign in to.
    const store = words.includes(DE) ? DE : COM;
    await Effect.runPromise(tab.go(`${store}/account`));
    return true;
  };
  const h = harness({
    browser,
    owners: { market: SHOP },
    settings: { pace_ms: 0 },
    testClock: true,
  });
  const account = { account: "personal", site: "market" };
  const signedIn = (origin: string) =>
    Effect.gen(function* sign() {
      yield* passing(
        "a call",
        call(signIn, { ...account, again: true, origin })
      );
      const listed = yield* until(
        "the sign-in to end",
        TestClock.adjust(250).pipe(
          Effect.andThen(call(listAccounts, { include_active: true }))
        ),
        (out) => out.accounts[0]?.active_sign_in === null
      );
      return listed.accounts[0];
    });
  const orders = (origin: string) =>
    passing(
      "a run",
      Effect.result(
        call(run, {
          ...account,
          intent: "read",
          origin,
          steps: [{ do: "go", path: "/orders" }],
        })
      )
    );
  const answer = ok(
    await h.run(
      Effect.gen(function* flow() {
        yield* call(register, market);
        yield* signedIn(COM);
        const first = structuredClone(h.kept.get("market/personal"));
        const row = yield* signedIn(DE);
        assert.deepEqual(h.kept.get("market/personal"), first);
        const before = [yield* orders(COM), yield* orders(DE)];
        yield* TestClock.adjust("7 hours");
        confirms = true;
        const changedSite = { ...market, trouble: { captcha: [".puzzle"] } };
        yield* call(register, changedSite);
        yield* passing("a call", call(sweepNow, {}));
        return { after: [yield* orders(COM), yield* orders(DE)], before, row };
      })
    )
  );
  assert.equal(answer.row?.state, "connected");
  assert.equal(answer.row.sign_ins?.at(-1)?.why, "not_confirmed");
  assert.deepEqual(
    answer.before.map(({ _tag }) => _tag),
    ["Success", "Failure"]
  );
  assert.deepEqual(
    answer.after.map(({ _tag }) => _tag),
    ["Success", "Success"]
  );
  const saved = h.kept.get("market/personal");
  assert.deepEqual(saved?.signed_in_on?.toSorted(), [COM, DE]);
  assert.ok(
    cookies
      .filter(({ path }) => path === "/orders")
      .every(({ cookie, host }) => cookie === `sid=${host}`)
  );
});
