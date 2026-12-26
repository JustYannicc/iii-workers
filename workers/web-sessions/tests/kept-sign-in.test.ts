// A sign-in the site could not confirm, as an account manager sees it: listed while it is kept,
// whether or not the account works without it, marked while it is checked, and checked on a
// connected account without a risk to the session that works.
import assert from "node:assert/strict";

import { Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { stateGet, stateSet, stateSwap } from "iii-effect/state";
import { test } from "vitest";

import {
  changed,
  check,
  discard,
  endSignIn,
  register,
  signIn,
  signOut,
} from "../src/contracts.ts";
import { startNow } from "./harness.ts";
import { goesAway, ok, told } from "./hours-pass.ts";
import type { World } from "./hours-pass.ts";
import {
  app,
  key,
  provider,
  shop,
  SHOWS,
  who,
  world,
} from "./unconfirmed-world.ts";

const SCOPE = "web-sessions.kept";

/** An account whose only sign-in is the kept one. */
const waiting = (w: World) =>
  Effect.gen(function* setUp() {
    yield* w.registered;
    yield* w.signedInOnce();
    assert.equal(w.h.unconfirmed.size, 1);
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
  });

const checkKept = (w: World) =>
  w.passing("the check", call(check, { ...who, kept: true }));
const tabsOf = (w: World) => w.h.browser.opened.count;
const own = (w: World) => w.h.kept.get(key)?.cookies[0]?.value;

/** Holds the site's answer to a check until it is let go. */
const held = (w: World) => {
  const gate = Promise.withResolvers<boolean>();
  let reached = false;
  // Only the first to ask waits: whoever comes meanwhile is answered.
  w.hooks.onAccount = async () => {
    w.hooks.onAccount = async () => {};
    reached = true;
    await gate.promise;
  };
  return {
    go: () => {
      gate.resolve(true);
    },
    reached: w.wait(
      "the check to reach the site",
      Effect.sync(() => reached),
      (yes) => yes
    ),
  };
};

test("a kept sign-in is listed with when it was made, connected account or not, until it is gone", async () => {
  for (const setUp of [waiting, both]) {
    const w = world();
    // oxlint-disable-next-line no-await-in-loop -- one world after the other
    const result = await w.h.run(
      Effect.gen(function* listed() {
        yield* setUp(w);
        const row = yield* w.row;
        const before = told(w);
        yield* w.passing("the discard", call(discard, who));
        return { before, gone: yield* w.row, row };
      })
    );
    const { before, gone, row } = ok(result);
    assert.equal(row?.state, setUp === both ? "connected" : "needs_person");
    assert.match(row.kept_sign_in?.since ?? "", /^\d{4}-\d\d-\d\dT/u);
    assert.equal(row.kept_sign_in?.checking, undefined);
    assert.equal(gone?.kept_sign_in, undefined);
    assert.ok(told(w) > before, "observers hear that it is gone");
  }
});

test("a check on a connected account that says no drops the new sign-in and leaves the old one", async () => {
  const w = world();
  const result = ok(
    await w.h.run(
      Effect.gen(function* no() {
        yield* both(w);
        yield* TestClock.adjust("1 minute");
        w.site.shows = SHOWS.form;
        return { checked: yield* checkKept(w), row: yield* w.row };
      })
    )
  );
  assert.equal(result.checked.state, "connected");
  assert.equal(result.checked.kept_check, "dropped");
  assert.equal(result.row?.state, "connected");
  assert.equal(result.row.kept_sign_in, undefined);
  assert.equal(own(w), "first");
});

test("a check on a connected account that cannot tell keeps both", async () => {
  const w = world();
  const result = ok(
    await w.h.run(
      Effect.gen(function* unclear() {
        yield* both(w);
        yield* TestClock.adjust("1 minute");
        return { checked: yield* checkKept(w), row: yield* w.row };
      })
    )
  );
  assert.equal(result.checked.state, "connected");
  assert.equal(result.checked.kept_check, "unclear");
  assert.notEqual(result.row?.kept_sign_in, undefined);
  assert.equal(
    result.row?.check_missed,
    undefined,
    "the account was not asked"
  );
  assert.equal(own(w), "first");
});

test("a check on a connected account that says yes puts the new sign-in in the old one's place", async () => {
  const w = world();
  const result = ok(
    await w.h.run(
      Effect.gen(function* yes() {
        yield* both(w);
        yield* TestClock.adjust("1 minute");
        w.site.shows = SHOWS.member;
        return { checked: yield* checkKept(w), row: yield* w.row };
      })
    )
  );
  assert.equal(result.checked.kept_check, "confirmed");
  assert.equal(result.row?.state, "connected");
  assert.equal(result.row.kept_sign_in, undefined);
  assert.equal(own(w), "second");
});

test("without a kept sign-in the account itself is checked", async () => {
  const w = world();
  const checked = ok(
    await w.h.run(
      Effect.gen(function* plain() {
        w.site.shows = SHOWS.member;
        yield* w.registered;
        yield* w.signedInOnce();
        w.sent.length = 0;
        return yield* checkKept(w);
      })
    )
  );
  assert.equal(checked.state, "connected");
  assert.equal(checked.kept_check, undefined);
  assert.ok(w.sent.some(({ path }) => path === "/account"));
});

test("while one check runs the list says so, a second one starts nothing, and its end is told though nothing changed", async () => {
  for (const setUp of [waiting, both]) {
    const w = world();
    // oxlint-disable-next-line no-await-in-loop -- one world after the other
    const result = await w.h.run(
      Effect.gen(function* running() {
        yield* setUp(w);
        yield* TestClock.adjust("1 minute");
        const gate = held(w);
        const before = told(w);
        const first = yield* Effect.forkChild(
          call(check, { ...who, kept: true })
        );
        yield* gate.reached;
        const began = told(w) - before;
        // Over a minute after it began, when another could be asked for again.
        yield* TestClock.adjust("5 seconds");
        const during = yield* w.row;
        const tabs = tabsOf(w);
        const second = yield* checkKept(w);
        const opened = tabsOf(w) - tabs;
        const toldBefore = told(w);
        gate.go();
        const checked = yield* w.passing("the first check", Fiber.join(first));
        return {
          began,
          checked,
          during,
          ended: told(w) - toldBefore,
          opened,
          row: yield* w.row,
          second,
        };
      })
    );
    const r = ok(result);
    assert.equal(r.during?.kept_sign_in?.checking, true);
    assert.ok(r.began >= 1, "its start is told");
    assert.equal(r.second.kept_check, "running");
    assert.equal(r.opened, 0);
    assert.equal(r.checked.kept_check, "unclear");
    assert.ok(r.ended >= 1, "its end is told");
    assert.equal(r.row?.kept_sign_in?.checking, undefined);
    assert.equal(
      r.row?.kept_sign_in?.since,
      r.during?.kept_sign_in?.since,
      "the same sign-in"
    );
  }
});

test("a check that is cut off leaves none behind", async () => {
  const w = world();
  const row = ok(
    await w.h.run(
      Effect.gen(function* cut() {
        yield* both(w);
        yield* TestClock.adjust("1 minute");
        const gate = held(w);
        const running = yield* Effect.forkChild(
          call(check, { ...who, kept: true })
        );
        yield* gate.reached;
        yield* Fiber.interrupt(running);
        gate.go();
        return yield* w.wait(
          "the check to end",
          w.row,
          (found) => found?.kept_sign_in?.checking !== true
        );
      })
    )
  );
  assert.notEqual(row?.kept_sign_in, undefined);
});

test("after a restart observers are told to read an account with a kept sign-in again, and no other", async () => {
  const w = world();
  const counts = ok(
    await w.h.run(
      Effect.gen(function* restarted() {
        const start = Effect.gen(function* start() {
          // What the sign-in before it still tells is not the start's.
          yield* TestClock.adjust("1 second");
          const before = told(w);
          // The test engine names every caller as the shop, whose telling is refused, and the start
          // tries again: here it only counts whose account is told of.
          yield* Effect.exit(call(startNow, {}));
          yield* TestClock.adjust("1 second");
          return told(w) - before;
        });
        w.site.shows = SHOWS.member;
        yield* w.registered;
        yield* w.signedInOnce();
        const none = yield* start;
        w.site.shows = SHOWS.unsure;
        yield* w.signedInOnce(true);
        return { none, one: yield* start };
      })
    )
  );
  assert.deepEqual(counts, { none: 0, one: 1 });
});

test("the hourly job brings the list in step with what is kept, and tells once", async () => {
  const w = world();
  const at = { key, scope: SCOPE };
  const result = ok(
    await w.h.run(
      Effect.gen(function* drifted() {
        yield* both(w);
        const right = yield* call(stateGet, at);
        // As a version of this worker from before the list said it leaves it.
        yield* call(stateSet, { ...at, value: null });
        const before = told(w);
        yield* w.sweep;
        const once = told(w) - before;
        yield* w.sweep;
        return {
          again: told(w) - before - once,
          now: yield* call(stateGet, at),
          once,
          right,
        };
      })
    )
  );
  assert.deepEqual(result.now, result.right);
  assert.deepEqual([result.once, result.again], [1, 0]);
});

test("one the description no longer fits is not offered, and comes back with the description", async () => {
  const w = world();
  const rows = ok(
    await w.h.run(
      Effect.gen(function* moved() {
        yield* both(w);
        yield* w.describe({
          ...shop,
          origins: [...shop.origins, "https://new.example.com"],
        });
        yield* w.sweep;
        const away = yield* w.row;
        yield* w.describe(shop);
        yield* w.sweep;
        return { away, back: yield* w.row };
      })
    )
  );
  assert.equal(rows.away?.kept_sign_in, undefined);
  assert.notEqual(rows.back?.kept_sign_in, undefined);
});

test("a removed account leaves nothing of it", async () => {
  const w = world();
  const left = ok(
    await w.h.run(
      Effect.gen(function* removed() {
        yield* waiting(w);
        yield* w.passing("the removal", call(signOut, who));
        return yield* call(stateGet, { key, scope: SCOPE });
      })
    )
  );
  assert.equal(left ?? null, null);
});

test("a check that cannot tell, on a page for visitors, never puts that page's session over the kept one", async () => {
  const w = world();
  const sessions = ok(
    await w.h.run(
      Effect.gen(function* visitor() {
        yield* waiting(w);
        // The site answers the check by sending it to its home, which says nothing for sure.
        yield* w.describe({
          ...shop,
          signed_in: { endpoint: "/account", signed_out: "#nobody" },
        });
        w.site.sendsTo = "/";
        const before = w.h.unconfirmed.get(key)?.session;
        yield* TestClock.adjust("1 minute");
        w.site.shows = `<input autocomplete="username"><script>localStorage.setItem("token", "a-visitors")</script>`;
        w.site.ready = false;
        const checked = yield* checkKept(w);
        return { after: w.h.unconfirmed.get(key)?.session, before, checked };
      })
    )
  );
  assert.equal(sessions.checked.kept_check, "unclear");
  assert.deepEqual(sessions.after, sessions.before);
});

test("a no to the kept sign-in, after the account's own session ended meanwhile, asks for a new sign-in", async () => {
  const w = world();
  const result = ok(
    await w.h.run(
      Effect.gen(function* ended() {
        yield* both(w);
        yield* TestClock.adjust("1 minute");
        const gate = held(w);
        const running = yield* Effect.forkChild(
          call(check, { ...who, kept: true })
        );
        yield* gate.reached;
        // A check of the account finds its session over, while the kept one may still be good.
        w.expired.add("first");
        w.site.shows = SHOWS.form;
        const during = yield* w.passing("the other check", call(check, who));
        gate.go();
        const checked = yield* w.passing("the check", Fiber.join(running));
        return { checked, during, row: yield* w.row };
      })
    )
  );
  assert.equal(result.during.why, "not_confirmed");
  assert.equal(result.checked.kept_check, "dropped");
  assert.equal(result.checked.state, "needs_person");
  assert.equal(result.checked.why, "signed_out");
  assert.equal(result.row?.why, "signed_out");
  assert.equal(result.row.kept_sign_in, undefined);
});

test("without a kept sign-in a check that cannot finish is a missed one, as for any check", async () => {
  const w = world();
  const row = ok(
    await w.h.run(
      Effect.gen(function* away() {
        w.site.shows = SHOWS.member;
        yield* w.registered;
        yield* w.signedInOnce();
        yield* TestClock.adjust("1 minute");
        goesAway(w);
        yield* Effect.exit(checkKept(w));
        return yield* w.row;
      })
    )
  );
  assert.equal(row?.state, "connected");
  assert.notEqual(row.check_missed, undefined);
});

test("an account that waits for another reason is tried on its own session when the kept sign-in is no good", async () => {
  const w = world();
  const result = ok(
    await w.h.run(
      Effect.gen(function* passed() {
        yield* both(w);
        yield* TestClock.adjust("1 minute");
        w.site.shows = SHOWS.captcha;
        const met = yield* w.passing("a check", call(check, who));
        yield* TestClock.adjust("1 minute");
        w.site.shows = SHOWS.member;
        w.expired.add("second");
        return { checked: yield* checkKept(w), met, row: yield* w.row };
      })
    )
  );
  assert.equal(result.met.why, "captcha");
  assert.equal(result.checked.kept_check, "dropped");
  assert.equal(result.checked.state, "connected");
  assert.equal(result.row?.state, "connected");
  assert.equal(own(w), "first");
});

test("a sign-in kept while an older one is checked is not said to be checked", async () => {
  const w = world();
  const result = ok(
    await w.h.run(
      Effect.gen(function* newer() {
        yield* both(w);
        yield* TestClock.adjust("1 minute");
        const gate = held(w);
        const running = yield* Effect.forkChild(
          call(check, { ...who, kept: true })
        );
        yield* gate.reached;
        const before = yield* w.row;
        w.site.sid = "third";
        yield* w.signedInOnce(true);
        const during = yield* w.row;
        gate.go();
        yield* w.passing("the check", Effect.exit(Fiber.join(running)));
        return { after: yield* w.row, before, during };
      })
    )
  );
  assert.equal(result.before?.kept_sign_in?.checking, true);
  assert.notEqual(
    result.during?.kept_sign_in?.since,
    result.before.kept_sign_in.since
  );
  assert.equal(result.during?.kept_sign_in?.checking, undefined);
  assert.deepEqual(result.after?.kept_sign_in, result.during?.kept_sign_in);
  assert.equal(
    w.h.unconfirmed.get(key)?.session.cookies[0]?.value,
    "third",
    "the older check changes nothing about it"
  );
});

/** What an event says of the account's missed checks. */
const missedIn = Schema.decodeUnknownSync(
  Schema.Struct({
    check_missed: Schema.optionalKey(Schema.Struct({ since: Schema.String })),
  })
);

/** A check of the kept sign-in that has reached the site, and waits there for its answer. */
const reaching = (w: World) =>
  Effect.gen(function* started() {
    const gate = held(w);
    const running = yield* Effect.forkChild(
      call(check, { ...who, kept: true })
    );
    yield* gate.reached;
    return {
      ends: Effect.suspend(() => {
        gate.go();
        return w.passing("the check", Fiber.join(running));
      }),
    };
  });

for (const [what, meanwhile] of [
  [
    "its own session was found over",
    (w: World) =>
      Effect.gen(function* over() {
        w.expired.add("first");
        w.site.shows = SHOWS.form;
        const other = yield* w.passing("the other check", call(check, who));
        assert.equal(other.why, "not_confirmed");
      }),
  ],
  [
    "it was checked twice",
    (w: World) =>
      Effect.gen(function* twice() {
        w.site.shows = SHOWS.member;
        for (const nth of ["first", "second"]) {
          const other = yield* w.passing(`the ${nth} check`, call(check, who));
          assert.equal(other.state, "connected");
        }
      }),
  ],
] as const) {
  test(`a yes to the kept sign-in connects the account though meanwhile ${what}`, async () => {
    const w = world();
    const result = ok(
      await w.h.run(
        Effect.gen(function* changing() {
          yield* both(w);
          yield* TestClock.adjust("1 minute");
          const { ends } = yield* reaching(w);
          yield* meanwhile(w);
          w.site.shows = SHOWS.member;
          return { checked: yield* ends, row: yield* w.row };
        })
      )
    );
    assert.equal(result.checked.kept_check, "confirmed");
    assert.equal(result.checked.state, "connected");
    assert.equal(result.row?.state, "connected");
    assert.equal(result.row.kept_sign_in, undefined);
    assert.equal(own(w), "second");
  });
}

test("a yes while a new sign-in is open leaves that one alone, and the kept one for later", async () => {
  const w = world();
  const result = ok(
    await w.h.run(
      Effect.gen(function* opened() {
        yield* both(w);
        yield* TestClock.adjust("1 minute");
        const { ends } = yield* reaching(w);
        const started = yield* w.passing(
          "the tab",
          call(signIn, { ...who, again: true })
        );
        w.site.shows = SHOWS.member;
        const checked = yield* ends;
        return { checked, row: yield* w.row, started };
      })
    )
  );
  assert.equal(result.checked.kept_check, "unclear");
  assert.equal(result.row?.active_sign_in, result.started.sign_in_id);
  assert.notEqual(result.row?.kept_sign_in, undefined);
  assert.equal(w.h.unconfirmed.get(key)?.session.cookies[0]?.value, "second");
  assert.equal(own(w), "first");
});

test("a sign-in discarded while its check cannot tell is not waited on again", async () => {
  const w = world();
  const result = ok(
    await w.h.run(
      Effect.gen(function* discarded() {
        yield* waiting(w);
        yield* TestClock.adjust("1 minute");
        const { ends } = yield* reaching(w);
        yield* w.passing("the discard", call(discard, who));
        const without = yield* w.row;
        return { checked: yield* ends, row: yield* w.row, without };
      })
    )
  );
  assert.equal(result.without?.why, "never_signed_in");
  assert.equal(result.row?.why, "never_signed_in");
  assert.equal(result.checked.why, "never_signed_in");
  assert.equal(result.row.kept_sign_in, undefined);
});

test("what is told of a kept sign-in says the account's missed checks too", async () => {
  const w = world();
  const said: unknown[] = [];
  const row = ok(
    await w.h.run(
      Effect.gen(function* missing() {
        yield* both(w);
        yield* TestClock.adjust("1 minute");
        goesAway(w);
        yield* Effect.exit(w.passing("a check", call(check, who)));
        delete w.hooks.onAccount;
        w.hooks.onCall = ({ functionId, payload }) => {
          if (functionId === changed.id) {
            said.push(payload);
          }
        };
        yield* checkKept(w);
        return yield* w.row;
      })
    )
  );
  assert.notEqual(row?.check_missed, undefined);
  assert.ok(said.length >= 2, "its start and its end");
  for (const event of said) {
    assert.deepEqual(missedIn(event), { check_missed: row?.check_missed });
  }
});

test("Cancel of a new sign-in does not bring back waiting on a kept one that is gone since", async () => {
  const w = world();
  const row = ok(
    await w.h.run(
      Effect.gen(function* cancelled() {
        yield* waiting(w);
        yield* TestClock.adjust("1 minute");
        const { ends } = yield* reaching(w);
        const { sign_in_id: id = "" } = yield* w.passing(
          "the tab",
          call(signIn, who)
        );
        w.site.shows = SHOWS.form;
        assert.equal((yield* ends).kept_check, "dropped");
        yield* w.passing("Cancel", call(endSignIn, { ...who, sign_in: id }));
        return yield* w.wait(
          "the account to stand without it",
          w.row,
          (found) => found?.why !== "not_confirmed"
        );
      })
    )
  );
  assert.equal(row?.state, "needs_person");
  assert.equal(row.why, "signed_out");
  assert.equal(row.kept_sign_in, undefined);
});

test("Cancel of a new sign-in goes back to the account's own session where that still works", async () => {
  const w = world();
  const row = ok(
    await w.h.run(
      Effect.gen(function* works() {
        w.site.shows = SHOWS.member;
        yield* w.registered;
        yield* w.signedInOnce();
        yield* TestClock.adjust("1 minute");
        w.site.shows = SHOWS.captcha;
        const met = yield* w.passing("a check", call(check, who));
        assert.equal(met.why, "captcha");
        w.site.shows = SHOWS.unsure;
        w.site.sid = "second";
        const { account: waits } = yield* w.signedInOnce();
        assert.equal(waits?.why, "not_confirmed");
        yield* TestClock.adjust("1 minute");
        const { ends } = yield* reaching(w);
        const { sign_in_id: id = "" } = yield* w.passing(
          "the tab",
          call(signIn, who)
        );
        w.site.shows = SHOWS.form;
        assert.equal((yield* ends).kept_check, "dropped");
        w.site.shows = SHOWS.member;
        yield* w.passing("Cancel", call(endSignIn, { ...who, sign_in: id }));
        return yield* w.wait(
          "the account to stand without it",
          w.row,
          (found) => found?.why !== "not_confirmed"
        );
      })
    )
  );
  assert.equal(row?.state, "connected");
  assert.equal(own(w), "first");
});

/** Whether a call saves an account as connected. */
const connects = Schema.is(
  Schema.Struct({
    scope: Schema.Literal("web-sessions.accounts"),
    value: Schema.Struct({ state: Schema.Literal("connected") }),
  })
);

test("a store that fails as a confirmed sign-in is saved says nothing against the account", async () => {
  const w = world();
  let failed = 0;
  const row = ok(
    await w.h.run(
      Effect.gen(function* lapsed() {
        yield* both(w);
        yield* TestClock.adjust("7 days");
        // Its own session is over, the kept one is good, and the hourly job finds both.
        const kept = w.h.unconfirmed.get(key);
        assert.ok(kept !== undefined);
        const at = new Date(yield* w.time).toISOString();
        w.h.unconfirmed.set(key, { ...kept, checked_at: at, kept_at: at });
        w.expired.add("first");
        w.site.shows = SHOWS.member;
        yield* TestClock.adjust("2 minutes");
        w.hooks.down = ({ functionId, payload }) => {
          const fails =
            failed === 0 && functionId === stateSwap.id && connects(payload);
          failed += fails ? 1 : 0;
          return fails;
        };
        yield* w.sweep;
        return yield* w.row;
      })
    )
  );
  assert.equal(failed, 1);
  assert.equal(row?.state, "connected");
  assert.equal(own(w), "second");
});

test("one past its seven days is offered no more, before the hourly job deletes it", async () => {
  const w = world();
  const rows = ok(
    await w.h.run(
      Effect.gen(function* week() {
        yield* both(w);
        yield* TestClock.adjust("167 hours");
        const before = yield* w.row;
        yield* TestClock.adjust("2 hours");
        return { after: yield* w.row, before };
      })
    )
  );
  assert.notEqual(rows.before?.kept_sign_in, undefined);
  assert.equal(rows.after?.kept_sign_in, undefined);
  assert.equal(w.h.unconfirmed.size, 1);
});

test("Cancel that finds no browser leaves the account to the hourly job, which finds its session good", async () => {
  const w = world();
  const rows = ok(
    await w.h.run(
      Effect.gen(function* refused() {
        w.site.shows = SHOWS.member;
        yield* w.registered;
        yield* w.signedInOnce();
        yield* TestClock.adjust("1 minute");
        w.site.shows = SHOWS.captcha;
        yield* w.passing("a check", call(check, who));
        w.site.shows = SHOWS.unsure;
        w.site.sid = "second";
        yield* w.signedInOnce();
        yield* TestClock.adjust("1 minute");
        const { ends } = yield* reaching(w);
        const { sign_in_id: id = "" } = yield* w.passing(
          "the tab",
          call(signIn, who)
        );
        w.site.shows = SHOWS.form;
        assert.equal((yield* ends).kept_check, "dropped");
        w.site.shows = SHOWS.member;
        w.hooks.noTab = true;
        yield* w.passing("Cancel", call(endSignIn, { ...who, sign_in: id }));
        const after = `${endSignIn.id}#after`;
        yield* w.wait(
          "the try to end",
          Effect.sync(() => w.h.events),
          (events) => events.some(({ action }) => action === after)
        );
        const away = yield* w.row;
        w.hooks.noTab = false;
        yield* w.sweep;
        return { away, back: yield* w.row };
      })
    )
  );
  assert.equal(rows.away?.why, "not_confirmed");
  assert.equal(rows.back?.state, "connected");
  assert.equal(own(w), "first");
});

test("Cancel tries nothing where the account does not wait on a kept sign-in that is gone", async () => {
  for (const setUp of [waiting, both]) {
    const w = world();
    // oxlint-disable-next-line no-await-in-loop -- one world after the other
    const result = await w.h.run(
      Effect.gen(function* plain() {
        yield* setUp(w);
        const { sign_in_id: id = "" } = yield* w.passing(
          "the tab",
          call(signIn, { ...who, again: true })
        );
        const tabs = tabsOf(w);
        yield* w.passing("Cancel", call(endSignIn, { ...who, sign_in: id }));
        yield* TestClock.adjust("10 seconds");
        return { opened: tabsOf(w) - tabs, row: yield* w.row };
      })
    );
    const { opened, row } = ok(result);
    assert.equal(opened, 0);
    assert.notEqual(row?.kept_sign_in, undefined);
    const after = `${endSignIn.id}#after`;
    assert.ok(!w.h.events.some(({ action }) => action === after));
  }
});

/** The shop's sign-in host, which gives whoever comes a cookie of its own. */
const answers = (idp: string, html: string) => () =>
  new Response(html, { headers: { "set-cookie": `idp=${idp}; Path=/` } });

test("a check that cannot tell keeps what the site's sign-in host held, whatever a visitor gets there", async () => {
  const w = world();
  const cookies = () =>
    w.h.unconfirmed
      .get(key)
      ?.session.cookies.filter(({ name }) => name === "idp")
      .map(({ value }) => value);
  const kept = ok(
    await w.h.run(
      Effect.gen(function* visitor() {
        w.site.provider = answers("real", "Hello");
        yield* call(register, { ...shop, origins: [app, provider] });
        yield* w.signedInOnce();
        const before = cookies();
        yield* TestClock.adjust("1 minute");
        w.site.provider = answers("visitors", SHOWS.form);
        const checked = yield* checkKept(w);
        return { after: cookies(), before, checked };
      })
    )
  );
  assert.equal(kept.checked.kept_check, "unclear");
  assert.deepEqual(kept.before, ["real"]);
  assert.deepEqual(kept.after, ["real"]);
});

test("a store that fails is said to whoever pressed Check, not called unclear", async () => {
  const w = world();
  let failed = 0;
  const checked = ok(
    await w.h.run(
      Effect.gen(function* pressed() {
        yield* both(w);
        yield* TestClock.adjust("1 minute");
        w.site.shows = SHOWS.member;
        w.hooks.down = ({ functionId, payload }) => {
          const fails =
            failed === 0 && functionId === stateSwap.id && connects(payload);
          failed += fails ? 1 : 0;
          return fails;
        };
        return yield* w.passing(
          "the check",
          Effect.flip(call(check, { ...who, kept: true }))
        );
      })
    )
  );
  assert.equal(failed, 1);
  assert.equal(checked._tag, "SiteUnavailable");
});

test("a yes that a new sign-in keeps out says nothing against the account to a check nobody pressed for it", async () => {
  const w = world();
  const result = ok(
    await w.h.run(
      Effect.gen(function* lapsed() {
        yield* both(w);
        yield* TestClock.adjust("1 minute");
        // The account's own session is over: the check goes on to the kept one, which waits.
        w.expired.add("first");
        let asked = 0;
        const gate = Promise.withResolvers<boolean>();
        w.hooks.onAccount = async () => {
          asked += 1;
          if (asked === 2) {
            await gate.promise;
          }
        };
        const running = yield* Effect.forkChild(
          Effect.result(call(check, who))
        );
        yield* w.wait(
          "the kept one to be asked about",
          w.row,
          (row) => row?.kept_sign_in?.checking === true && asked >= 2
        );
        w.site.shows = SHOWS.member;
        yield* w.passing("the tab", call(signIn, { ...who, again: true }));
        gate.resolve(true);
        const answer = yield* w.passing("the check", Fiber.join(running));
        return { answer, row: yield* w.row };
      })
    )
  );
  assert.ok(result.answer._tag === "Failure", JSON.stringify(result.answer));
  assert.equal(result.answer.failure._tag, "SiteUnavailable");
  assert.notEqual(result.row?.kept_sign_in, undefined);
  assert.equal(result.row?.state, "signing_in");
});

test("a no to the kept sign-in, with no browser for the account's own session, leaves that to the hourly job", async () => {
  const w = world();
  const rows = ok(
    await w.h.run(
      Effect.gen(function* refused() {
        w.site.shows = SHOWS.member;
        yield* w.registered;
        yield* w.signedInOnce();
        yield* TestClock.adjust("1 minute");
        w.site.shows = SHOWS.captcha;
        yield* w.passing("a check", call(check, who));
        w.site.shows = SHOWS.unsure;
        w.site.sid = "second";
        yield* w.signedInOnce();
        yield* TestClock.adjust("1 minute");
        w.site.shows = SHOWS.form;
        // The browser goes away once the kept one is being asked about.
        w.hooks.onAccount = async () => {
          await Promise.resolve();
          w.hooks.noTab = true;
        };
        const checked = yield* checkKept(w);
        delete w.hooks.onAccount;
        w.hooks.noTab = false;
        w.site.shows = SHOWS.member;
        yield* w.sweep;
        return { back: yield* w.row, checked };
      })
    )
  );
  assert.equal(rows.checked.kept_check, "dropped");
  assert.equal(rows.checked.why, "not_confirmed");
  assert.equal(rows.back?.state, "connected");
  assert.equal(own(w), "first");
});

test("a site that is busy says nothing against the account's own session, which the hourly job tries again", async () => {
  const w = world();
  const rows = ok(
    await w.h.run(
      Effect.gen(function* busy() {
        yield* call(register, {
          ...shop,
          apis: [],
          signed_in: { endpoint: "/account" },
        });
        yield* w.signedInOnce();
        assert.equal((yield* w.row)?.state, "connected");
        yield* TestClock.adjust("1 minute");
        w.site.status = 503;
        yield* w.passing("a check", Effect.exit(call(check, who)));
        w.site.sid = "second";
        yield* w.signedInOnce(true);
        const before = yield* w.row;
        yield* TestClock.adjust("1 minute");
        // A no to the kept one, and then the site is busy.
        w.site.status = 401;
        w.site.shows = SHOWS.form;
        w.hooks.onAccount = async () => {
          await Promise.resolve();
          w.hooks.onAccount = async () => {
            await Promise.resolve();
            w.site.status = 503;
          };
        };
        const checked = yield* checkKept(w);
        delete w.hooks.onAccount;
        w.site.status = 200;
        w.site.shows = SHOWS.member;
        yield* w.sweep;
        return { back: yield* w.row, before, checked };
      })
    )
  );
  assert.equal(rows.before?.why, "not_confirmed");
  assert.equal(rows.checked.kept_check, "dropped");
  assert.equal(rows.checked.why, "not_confirmed");
  assert.equal(rows.back?.state, "connected");
  assert.equal(own(w), "first");
});
