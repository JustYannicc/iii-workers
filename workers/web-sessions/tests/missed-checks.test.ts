// Checks of a connected account that cannot finish: said since when, made again further and further
// apart, never taken for a word about the account, and gone with the first check that finishes.
import assert from "node:assert/strict";

import { Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { test } from "vitest";

import { check, json, signIn, signOut } from "../src/contracts.ts";
import { Pace } from "../src/pace.ts";
import { saveAccount } from "../src/records.ts";
import {
  comesBack,
  connected,
  DOWN,
  goesAway,
  hours,
  keptMisses,
  ok,
  pages,
  routeDropsAt,
  told,
  visits,
} from "./hours-pass.ts";
import type { World } from "./hours-pass.ts";
import { app, key, shop, SHOWS, who, world } from "./unconfirmed-world.ts";

const byHand = (w: World) =>
  w.passing("the check", Effect.result(call(check, who)));
/** A site that asks for tries after a sign-out: none may follow a page that wants the person. */
const mayPass = { signed_out_may_pass: true as const };
const Kept = Schema.Array(
  Schema.Struct({ count: Schema.Int, since: Schema.String })
);
const keptNow = keptMisses.pipe(Effect.map(Schema.decodeUnknownSync(Kept)));

test("checks that cannot finish are said since the first, and made after 1, 2 and 4 hours, then every 6", async () => {
  const w = world();
  const r = ok(
    await w.h.run(
      Effect.gen(function* away() {
        yield* connected(w);
        const before = yield* w.row;
        goesAway(w);
        const announced = told(w);
        assert.deepEqual(yield* hours(w, 11), []);
        const [first] = yield* hours(w, 1);
        const since = yield* w.time;
        const row = yield* w.row;
        const opened = yield* hours(w, 25);
        return {
          before,
          first,
          opened,
          row,
          since,
          later: yield* w.row,
          told: told(w) - announced,
        };
      })
    )
  );
  assert.equal(r.first, 1);
  assert.deepEqual(r.opened, [1, 3, 7, 13, 19, 25]);
  const { check_missed: missed, ...rest } = r.row ?? {};
  // A tab's own result is forgotten after ten minutes.
  const { sign_ins: _results, ...before } = r.before ?? {};
  assert.deepEqual(rest, before, "the account is as its last check left it");
  assert.ok(Math.abs(Date.parse(missed?.since ?? "") - r.since) < 60_000);
  assert.deepEqual(r.later, r.row, "since the first, however many follow");
  assert.equal(r.told, 1, "observers hear of the first alone");
});

test("an error page in place of the account's is a missed check, not a sign-out", async () => {
  const w = world();
  const r = ok(
    await w.h.run(
      Effect.gen(function* erring() {
        yield* connected(w);
        const { state } = (yield* w.row) ?? {};
        w.site.shows = SHOWS.unsure;
        w.site.status = 503;
        yield* hours(w, 12);
        const during = yield* w.row;
        w.site.shows = SHOWS.member;
        delete w.site.status;
        yield* hours(w, 6);
        return { after: yield* w.row, during, state };
      })
    )
  );
  assert.equal(r.state, "connected");
  assert.equal(r.during?.state, "connected");
  assert.equal(r.during.why, undefined);
  assert.ok(r.during.check_missed, "its checks are missed");
  assert.equal(r.after?.state, "connected");
  assert.equal(r.after.check_missed, undefined);
});

test("a pause is never longer than the session check interval", async () => {
  const w = world();
  w.h.change({ keep_alive_hours: 3 });
  const opened = ok(
    await w.h.run(
      Effect.gen(function* short() {
        yield* connected(w);
        goesAway(w);
        yield* hours(w, 3);
        return yield* hours(w, 12);
      })
    )
  );
  assert.deepEqual(opened, [1, 3, 6, 9, 12]);
});

for (const [says, shows, state] of [
  ["yes", SHOWS.member, "connected"],
  ["no", SHOWS.form, "needs_person"],
] as const) {
  test(`a check that finishes with ${says} ends it and leaves nothing behind`, async () => {
    const w = world();
    const r = ok(
      await w.h.run(
        Effect.gen(function* back() {
          yield* connected(w);
          goesAway(w);
          yield* hours(w, 12);
          assert.ok((yield* w.row)?.check_missed);
          const announced = told(w);
          comesBack(w);
          w.site.shows = shows;
          assert.deepEqual(yield* hours(w, 1), [1]);
          return {
            kept: yield* keptMisses,
            next: yield* hours(w, 11),
            row: yield* w.row,
            told: told(w) - announced,
          };
        })
      )
    );
    assert.equal(r.row?.state, state);
    assert.equal(r.row.check_missed, undefined);
    assert.deepEqual(r.kept, []);
    assert.deepEqual(r.next, [], "the ordinary interval holds again");
    assert.equal(r.told, 1, "observers hear that it is over");
  });
}

test("a call whose own renewal finds the account signed in ends it too", async () => {
  const w = world();
  const r = ok(
    await w.h.run(
      Effect.gen(function* renewing() {
        yield* connected(w);
        goesAway(w);
        yield* byHand(w);
        comesBack(w);
        w.site.shows = SHOWS.form;
        w.hooks.onAccount = async () => {
          await Promise.resolve();
          w.site.shows = SHOWS.member;
        };
        const answer = yield* w.passing(
          "a json call",
          call(json, { ...who, method: "GET", path: "/api/cart" })
        );
        return { answer, kept: yield* keptMisses, row: yield* w.row };
      })
    )
  );
  assert.equal(r.answer.status, 200);
  assert.equal(r.row?.state, "connected");
  assert.equal(r.row.check_missed, undefined);
  assert.deepEqual(r.kept, []);
});

test("a check somebody asks for runs at once, says what is missed, and puts off no other", async () => {
  const w = world();
  const r = ok(
    await w.h.run(
      Effect.gen(function* asking() {
        yield* connected(w);
        goesAway(w);
        yield* hours(w, 13);
        const before = visits(w);
        yield* byHand(w);
        yield* byHand(w);
        const refused = yield* byHand(w);
        const asked = visits(w) - before;
        const opened = yield* hours(w, 2);
        comesBack(w);
        return { asked, back: yield* byHand(w), opened, refused };
      })
    )
  );
  assert.equal(r.asked, 3);
  assert.ok(r.refused._tag === "Failure");
  assert.equal(r.refused.failure._tag, "SiteUnavailable");
  assert.deepEqual(r.opened, [2]);
  assert.ok(r.back._tag === "Success");
  assert.equal(r.back.success.state, "connected");
  assert.equal(r.back.success.check_missed, undefined);
});

test("while another sign-in is open the check answers with what is missed too", async () => {
  const w = world();
  const answer = ok(
    await w.h.run(
      Effect.gen(function* open() {
        yield* connected(w);
        goesAway(w);
        yield* hours(w, 12);
        yield* w.passing("the tab", call(signIn, { ...who, again: true }));
        const checked = yield* byHand(w);
        yield* w.press(2, false);
        yield* w.settled;
        return checked;
      })
    )
  );
  assert.ok(answer._tag === "Success");
  assert.equal(answer.success.state, "signing_in");
  assert.ok(answer.success.check_missed);
});

test("a route that is not available is no visit and no missed check", async () => {
  const w = world();
  const r = ok(
    await w.h.run(
      Effect.gen(function* unrouted() {
        yield* connected(w);
        w.h.change({ routes: DOWN });
        const opened = yield* hours(w, 14);
        const asked = yield* byHand(w);
        w.h.change({ routes: {} });
        // It goes down once the check has begun, before its tab opens.
        routeDropsAt(w, stateGet.id, "web-sessions.accounts");
        const during = yield* byHand(w);
        const kept = yield* keptMisses;
        w.h.change({ routes: {} });
        return { asked, back: yield* hours(w, 1), during, kept, opened };
      })
    )
  );
  assert.deepEqual(r.opened, []);
  assert.ok(r.asked._tag === "Failure");
  assert.equal(r.asked.failure._tag, "RouteUnavailable");
  assert.ok(r.during._tag === "Failure");
  assert.equal(r.during.failure._tag, "RouteUnavailable");
  assert.deepEqual(r.kept, []);
  assert.deepEqual(r.back, [1], "checked as soon as the route is back");
});

/** Once a page of the site was opened, the turn for the next one is too far off. */
const ONE_PAGE = { most_wait_ms: 0, pace_ms: 600_000 };

for (const [what, before, isMissed] of [
  ["whose check got no answer is a missed check", goesAway, true],
  ["whose check could not tell is none", comesBack, false],
  [
    "whose turn for a check never came is none",
    (w: World) => {
      w.h.change(ONE_PAGE);
    },
    false,
  ],
  [
    "whose check said yes and whose session could not be saved is none",
    (w: World) => {
      w.site.shows = SHOWS.member;
      w.writes.failing = true;
    },
    false,
  ],
] as const) {
  test(`a Reconnect of a connected account ${what}`, async () => {
    const w = world();
    const r = ok(
      await w.h.run(
        Effect.gen(function* reconnect() {
          yield* connected(w);
          w.site.shows = SHOWS.unsure;
          w.site.sid = "second";
          before(w);
          const { account } = yield* w.signedInOnce(true);
          comesBack(w);
          w.h.change({ most_wait_ms: 30_000, pace_ms: 0 });
          w.site.shows = SHOWS.member;
          w.writes.failing = false;
          return { account, opened: yield* hours(w, 2) };
        })
      )
    );
    assert.equal(r.account?.state, "connected");
    assert.equal(r.account.check_missed !== undefined, isMissed);
    assert.deepEqual(r.opened, isMissed ? [1] : []);
  });
}

test("nor is a Reconnect whose time runs out after the site sent the check elsewhere", async () => {
  const w = world();
  const account = ok(
    await w.h.run(
      Effect.gen(function* elsewhere() {
        yield* connected(w);
        yield* w.describe({ ...shop, signed_in: { endpoint: "/account" } });
        // The app writes no token, so there is no whole session to keep.
        w.site.ready = false;
        w.site.shows = SHOWS.unsure;
        const asked = w.presses.length;
        const started = yield* w.passing(
          "the tab",
          call(signIn, { ...who, again: true })
        );
        yield* w.askedTimes(asked + 1);
        const tab = w.h.browser.tabs.get(started.tab ?? "");
        assert.ok(tab !== undefined);
        // They are in, on the page the check looks for, which the check is then sent away from.
        yield* tab.go(`${app}/account`);
        w.site.sendsTo = "/welcome";
        yield* w.askedTimes(asked + 2);
        yield* TestClock.adjust("15 minutes");
        return yield* w.settled;
      })
    )
  );
  assert.equal(account?.state, "connected");
  assert.equal(
    account.sign_ins?.some(({ why }) => why === "sign_in_unavailable"),
    true
  );
  assert.equal(account.check_missed, undefined);
});

test("nor is a Reconnect whose tab the browser did not open", async () => {
  const w = world();
  const r = ok(
    await w.h.run(
      Effect.gen(function* unopened() {
        yield* connected(w);
        w.hooks.noTab = true;
        const started = yield* w.passing(
          "the refusal",
          Effect.result(call(signIn, { ...who, again: true }))
        );
        return { account: yield* w.settled, started };
      })
    )
  );
  assert.ok(r.started._tag === "Failure");
  assert.equal(r.account?.state, "connected");
  assert.equal(r.account.check_missed, undefined);
});

test("an account forgotten leaves nothing behind, forgotten during its check too", async () => {
  const w = world();
  const reached = Promise.withResolvers<boolean>();
  const answer = Promise.withResolvers<undefined>();
  const kept = ok(
    await w.h.run(
      Effect.gen(function* forgetting() {
        yield* connected(w);
        goesAway(w);
        yield* byHand(w);
        const before = yield* keptMisses;
        yield* call(signOut, who);
        const after = yield* keptMisses;
        comesBack(w);
        yield* w.signedInOnce();
        w.hooks.onAccount = async () => {
          reached.resolve(true);
          await answer.promise;
        };
        const checking = yield* Effect.forkChild(byHand(w));
        yield* Effect.promise(async () => await reached.promise);
        yield* call(signOut, who);
        answer.reject(new Error("the site is away"));
        yield* Fiber.join(checking);
        return { after, before, during: yield* keptMisses };
      })
    )
  );
  assert.equal(kept.before.length, 1);
  assert.deepEqual(kept.after, []);
  assert.deepEqual(kept.during, []);
});

test("two hourly jobs that check an account at the same time count one missed check", async () => {
  const w = world();
  const both = Promise.withResolvers<undefined>();
  const r = ok(
    await w.h.run(
      Effect.gen(function* together() {
        yield* connected(w);
        yield* TestClock.adjust("13 hours");
        // Neither gets its answer before both have asked.
        w.hooks.onAccount = async () => {
          if (visits(w) === 2) {
            both.reject(new Error("the site is away"));
          }
          await both.promise;
        };
        yield* Effect.all([w.sweep, w.sweep], { concurrency: 2 });
        return { asked: visits(w), kept: yield* keptNow };
      })
    )
  );
  assert.equal(r.asked, 2);
  assert.deepEqual(
    r.kept.map(({ count }) => count),
    [1]
  );
});

test("a clock set back neither stops the checks nor dates the first missed one later than now", async () => {
  const w = world();
  const checked_at = "2026-06-09T12:00:00.000Z";
  const r = ok(
    await w.h.run(
      Effect.gen(function* setBack() {
        yield* TestClock.setTime(Date.parse("2026-06-01T00:00:00Z"));
        yield* w.registered;
        yield* saveAccount({ ...who, checked_at, state: "connected" });
        w.h.kept.set(key, {
          cookies: [],
          hosts: [app],
          saved_at: checked_at,
          storage: {},
        });
        // As kept before the clock was set back by nine days.
        yield* call(stateSet, {
          key,
          scope: "web-sessions.missed",
          value: {
            ...who,
            at: "2026-06-10T00:00:00.000Z",
            count: 3,
            next_at: "2026-06-10T04:00:00.000Z",
            of: checked_at,
            since: "2026-06-09T21:00:00.000Z",
          },
        });
        goesAway(w);
        yield* w.sweep;
        return { asked: visits(w), kept: yield* keptNow };
      })
    )
  );
  assert.equal(r.asked, 1);
  assert.equal(r.kept[0]?.count, 4);
  assert.match(r.kept[0].since, /^2026-06-01T/u);
});

for (const shows of ["captcha", "code", "identity"] as const) {
  test(`a check that meets a page showing ${shows} is no missed one, and none follows by itself`, async () => {
    const w = world();
    const r = ok(
      await w.h.run(
        Effect.gen(function* asked() {
          yield* connected(w);
          yield* w.describe({ ...shop, ...mayPass });
          w.site.shows = SHOWS[shows];
          const first = yield* hours(w, 12);
          return {
            first,
            kept: yield* keptMisses,
            opened: yield* hours(w, 26),
            row: yield* w.row,
          };
        })
      )
    );
    assert.deepEqual(r.first, [12]);
    assert.equal(r.row?.state, "needs_person");
    assert.deepEqual(r.kept, []);
    assert.deepEqual(r.opened, []);
  });
}

test("nor is one whose kept sign-in met a captcha, or was looked at a moment ago", async () => {
  const w = world();
  const r = ok(
    await w.h.run(
      Effect.gen(function* unsure() {
        yield* connected(w);
        yield* w.describe({ ...shop, ...mayPass });
        w.site.shows = SHOWS.unsure;
        w.site.sid = "second";
        yield* w.signedInOnce(true);
        // Its own session is over: the kept one is asked about, and its page wants the person.
        w.expired.add("first");
        w.site.shows = SHOWS.captcha;
        yield* TestClock.adjust("1 minute");
        yield* byHand(w);
        const met = yield* keptMisses;
        const soon = yield* byHand(w);
        return {
          met,
          opened: yield* hours(w, 26),
          row: yield* w.row,
          skipped: yield* keptMisses,
          soon,
        };
      })
    )
  );
  assert.equal(r.row?.why, "not_confirmed");
  assert.deepEqual(r.met, []);
  assert.ok(r.soon._tag === "Failure");
  assert.equal(r.soon.failure._tag, "TooFast");
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(r.opened, []);
});

test("a check that would have to wait too long for its first page counts for nothing", async () => {
  const w = world();
  const r = ok(
    await w.h.run(
      Effect.gen(function* busy() {
        yield* connected(w);
        // Another request for the account just now, the next one a minute from it.
        yield* (yield* Pace).turn(who.site, who.account, 60_000, 0);
        const soon = yield* byHand(w);
        return { kept: yield* keptMisses, opened: pages(w), soon };
      })
    )
  );
  assert.ok(r.soon._tag === "Failure");
  assert.equal(r.soon.failure._tag, "TooFast");
  assert.equal(r.opened, 0);
  assert.deepEqual(r.kept, []);
});

test("a check the pace cuts off after its first page is a missed one, and the next ones come further apart", async () => {
  const w = world();
  const r = ok(
    await w.h.run(
      Effect.gen(function* slow() {
        yield* connected(w);
        // The saved session goes into the tab on a page of its own.
        w.h.change(ONE_PAGE);
        const first = yield* hours(w, 12, pages);
        const row = yield* w.row;
        const later = yield* hours(w, 8, pages);
        return { asked: yield* byHand(w), first, later, row };
      })
    )
  );
  assert.deepEqual(r.first, [12]);
  assert.equal(r.row?.state, "connected");
  assert.ok(r.row.check_missed);
  assert.deepEqual(r.later, [1, 3, 7]);
  assert.equal(visits(w), 0, "no check got as far as the account page");
  // Who asks for one still hears why, and when to come back.
  assert.ok(r.asked._tag === "Failure");
  assert.equal(r.asked.failure._tag, "TooFast");
});
