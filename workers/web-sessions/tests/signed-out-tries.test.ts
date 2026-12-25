// An account its site may have called signed out wrongly: looked at again a few times by itself,
// only where the site's description says so, without typing or pressing anything, and without the
// person seeing any of it unless the account works again.
import assert from "node:assert/strict";

import { Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { stateSwap } from "iii-effect/state";
import { test } from "vitest";

import { changed, signIn } from "../src/contracts.ts";
import { saveAccount } from "../src/records.ts";
import { registrationContract } from "../src/site-shape.ts";
import {
  connected,
  DOWN,
  goesAway,
  hours,
  keptMisses,
  ok,
  routeDropsAt,
  told,
  visits,
} from "./hours-pass.ts";
import type { World } from "./hours-pass.ts";
import { key, shop, SHOWS, who, world } from "./unconfirmed-world.ts";

const mayPass = { ...shop, signed_out_may_pass: true as const };

/** A connected account the site called signed out at the hourly check, just now. */
const calledOut = (w: World, site: typeof shop = mayPass) =>
  Effect.gen(function* setUp() {
    yield* connected(w);
    yield* w.describe(site);
    w.site.shows = SHOWS.form;
    yield* hours(w, 12);
    const row = yield* w.row;
    assert.equal(row?.why, "signed_out");
    return row;
  });

/** The account as listed, without what it says of looks still to come. */
const plain = (row: Effect.Success<World["row"]>) => {
  assert.ok(row !== undefined, "the account is listed");
  const { looks_again: _looks, ...rest } = row;
  return rest;
};

/** What each change event since says of looks still to come. */
const eventsOf = (w: World) => {
  const said: boolean[] = [];
  const Looks = Schema.Struct({ looks_again: Schema.Literal(true) });
  w.hooks.onCall = ({ functionId, payload }) => {
    if (functionId === changed.id) {
      said.push(Schema.is(Looks)(payload));
    }
  };
  return said;
};

test("four tries over a day, each pause twice the last, leave the account as it was, and only the last is announced", async () => {
  const w = world();
  const r = ok(
    await w.h.run(
      Effect.gen(function* trying() {
        const row = yield* calledOut(w);
        const announced = told(w);
        const opened = yield* hours(w, 23);
        const before = { row: yield* w.row, told: told(w) - announced };
        opened.push(...(yield* hours(w, 25)).map((hour) => 23 + hour));
        return {
          after: yield* w.row,
          before,
          opened,
          row,
          told: told(w) - announced,
        };
      })
    )
  );
  assert.deepEqual(r.opened, [2, 5, 11, 24]);
  assert.equal(r.row?.looks_again, true);
  assert.deepEqual(r.before, { row: r.row, told: 0 });
  assert.deepEqual(r.after, plain(r.row), "no look is left");
  assert.equal(r.told, 1);
  assert.deepEqual(w.h.browser.typedValues(), []);
});

test("the events say it too: looks to come as the site calls the account signed out, none with the last", async () => {
  const w = world();
  w.h.change({ signed_out_tries: 2, signed_out_tries_hours: 9 });
  const said = ok(
    await w.h.run(
      Effect.gen(function* telling() {
        yield* connected(w);
        yield* w.describe(mayPass);
        w.site.shows = SHOWS.form;
        const events = eventsOf(w);
        yield* hours(w, 12);
        const first = [...events];
        // The last one gets no answer.
        yield* hours(w, 5);
        goesAway(w);
        assert.deepEqual(yield* hours(w, 7), [4]);
        return { all: events, first };
      })
    )
  );
  assert.deepEqual(said.first, [true]);
  assert.deepEqual(said.all, [true, false]);
});

test("a site whose description does not say so is left to the person", async () => {
  const w = world();
  const r = ok(
    await w.h.run(
      Effect.gen(function* leftAlone() {
        const row = yield* calledOut(w, shop);
        return { opened: yield* hours(w, 26), row };
      })
    )
  );
  assert.deepEqual(r.opened, []);
  assert.equal(r.row?.looks_again, undefined);
});

test("a try that finds the account signed in connects it again and leaves nothing behind", async () => {
  const w = world();
  const r = ok(
    await w.h.run(
      Effect.gen(function* back() {
        yield* calledOut(w);
        const announced = told(w);
        yield* hours(w, 2);
        w.site.shows = SHOWS.member;
        const opened = yield* hours(w, 4);
        return {
          kept: yield* keptMisses,
          opened,
          row: yield* w.row,
          told: told(w) - announced,
        };
      })
    )
  );
  assert.deepEqual(r.opened, [3]);
  assert.equal(r.row?.state, "connected");
  assert.equal(r.row.looks_again, undefined);
  assert.equal(r.told, 1);
  assert.deepEqual(r.kept, []);
});

for (const shows of ["captcha", "code", "identity"] as const) {
  test(`a try that meets a page showing ${shows} is the last, and changes nothing else`, async () => {
    const w = world();
    const r = ok(
      await w.h.run(
        Effect.gen(function* asked() {
          const row = yield* calledOut(w);
          w.site.shows = SHOWS[shows];
          const announced = told(w);
          const opened = yield* hours(w, 26);
          return {
            after: yield* w.row,
            opened,
            row,
            told: told(w) - announced,
          };
        })
      )
    );
    assert.deepEqual(r.opened, [2]);
    assert.deepEqual(r.after, plain(r.row));
    assert.equal(r.told, 1);
    assert.deepEqual(w.h.browser.typedValues(), []);
  });
}

test("a site that does not answer uses up a try and nothing else", async () => {
  const w = world();
  const r = ok(
    await w.h.run(
      Effect.gen(function* away() {
        const row = yield* calledOut(w);
        goesAway(w);
        return { opened: yield* hours(w, 30), row, after: yield* w.row };
      })
    )
  );
  assert.deepEqual(r.opened, [2, 5, 11, 24]);
  assert.deepEqual(r.after, plain(r.row));
});

for (const [when, tries] of [
  ["while the person's sign-in is open, none is made", 0],
  ["with no sign-in open, the same half hour brings one", 1],
] as const) {
  test(when, async () => {
    const w = world(40);
    w.h.change({ signed_out_tries_hours: 1 });
    const visited = ok(
      await w.h.run(
        Effect.gen(function* halfAnHour() {
          yield* calledOut(w);
          if (tries === 0) {
            yield* w.passing("the tab", call(signIn, who));
          }
          const before = visits(w);
          yield* TestClock.adjust("31 minutes");
          yield* w.sweep;
          return visits(w) - before;
        })
      )
    );
    assert.equal(visited, tries);
  });
}

test("a route that is not available uses up no try", async () => {
  const w = world();
  const r = ok(
    await w.h.run(
      Effect.gen(function* unrouted() {
        yield* calledOut(w);
        w.h.change({ routes: DOWN });
        const down = yield* hours(w, 30);
        w.h.change({ routes: {} });
        // It goes down as the first try is counted, before its tab opens.
        routeDropsAt(w, stateSwap.id, "web-sessions.missed");
        const during = yield* hours(w, 1);
        const kept = yield* keptMisses;
        const row = yield* w.row;
        w.h.change({ routes: {} });
        return { down, during, kept, row, up: yield* hours(w, 30) };
      })
    )
  );
  assert.deepEqual([...r.down, ...r.during], []);
  assert.deepEqual(r.kept, []);
  assert.equal(r.row?.looks_again, true);
  assert.equal(r.up.length, 4);
});

for (const [meanwhile, act] of [
  ["another hourly job tried it", "job"],
  ["its person began to sign in", "sign-in"],
] as const) {
  test(`a job that comes to an account after ${meanwhile} makes no try of its own`, async () => {
    const w = world();
    const reached = Promise.withResolvers<boolean>();
    const answer = Promise.withResolvers<undefined>();
    const mine = () =>
      w.sent.filter(
        ({ cookie, path }) => cookie === "sid=first" && path === "/account"
      ).length;
    const tried = ok(
      await w.h.run(
        Effect.gen(function* overlapping() {
          const row = yield* calledOut(w);
          // Another account, which the job comes to first, and whose answer takes its time.
          const session = w.h.kept.get(key);
          assert.ok(row !== undefined && session !== undefined);
          const {
            active_sign_in: _none,
            sign_ins: _results,
            ...rec
          } = plain(row);
          yield* saveAccount({ ...rec, account: "other" });
          w.h.kept.set("stand-in/other", {
            ...session,
            cookies: session.cookies.map((c) => ({ ...c, value: "other" })),
          });
          w.hooks.onAccount = async () => {
            delete w.hooks.onAccount;
            reached.resolve(true);
            await answer.promise;
          };
          yield* TestClock.adjust("2 hours");
          const before = mine();
          const first = yield* Effect.forkChild(w.sweep);
          yield* Effect.promise(async () => await reached.promise);
          yield* act === "job"
            ? w.sweep
            : w.passing("the tab", call(signIn, who)).pipe(Effect.asVoid);
          answer.resolve(undefined);
          yield* Fiber.join(first);
          return mine() - before;
        })
      )
    );
    assert.equal(tried, act === "job" ? 1 : 0);
  });
}

test("a try is counted before the site is opened, so one a restart cuts off is not made over and over, and the last is still said to come while it is made", async () => {
  const w = world();
  w.h.change({ signed_out_tries: 1, signed_out_tries_hours: 2 });
  const reached = Promise.withResolvers<boolean>();
  const answer = Promise.withResolvers<undefined>();
  const { after, during, kept } = ok(
    await w.h.run(
      Effect.gen(function* counting() {
        yield* calledOut(w);
        yield* TestClock.adjust("2 hours");
        w.hooks.onAccount = async () => {
          reached.resolve(true);
          await answer.promise;
        };
        const job = yield* Effect.forkChild(w.sweep);
        yield* Effect.promise(async () => await reached.promise);
        const counted = yield* keptMisses;
        const looked = yield* w.row;
        answer.resolve(undefined);
        yield* Fiber.join(job);
        return { after: yield* w.row, during: looked, kept: counted };
      })
    )
  );
  assert.partialDeepStrictEqual(kept, [{ count: 1 }]);
  assert.equal(during?.looks_again, true);
  assert.equal(after?.looks_again, undefined);
});

test("an account with a sign-in kept as not confirmed is not tried this way too", async () => {
  const w = world();
  const r = ok(
    await w.h.run(
      Effect.gen(function* kept() {
        yield* connected(w);
        yield* w.describe(mayPass);
        w.site.shows = SHOWS.unsure;
        w.site.sid = "second";
        yield* w.signedInOnce(true);
        // Its own session is over, and nothing can tell of the kept one.
        w.expired.add("first");
        yield* hours(w, 13);
        return { opened: yield* hours(w, 26), row: yield* w.row };
      })
    )
  );
  assert.equal(r.row?.why, "not_confirmed");
  assert.ok(w.h.kept.has(key) && w.h.unconfirmed.has(key));
  assert.deepEqual(r.opened, []);
});

test("how many tries, and over how long, are settings", async () => {
  for (const [settings, expected] of [
    [{ signed_out_tries: 0 }, []],
    [{ signed_out_tries: 2, signed_out_tries_hours: 9 }, [3, 9]],
    [{ signed_out_tries: 3, signed_out_tries_hours: 1 }, [1, 2, 3]],
  ] as const) {
    const w = world();
    w.h.change(settings);
    // oxlint-disable-next-line no-await-in-loop -- one world after the other
    const result = await w.h.run(
      Effect.gen(function* tries() {
        const row = yield* calledOut(w);
        return { looks: row?.looks_again, opened: yield* hours(w, 12) };
      })
    );
    const { looks, opened } = ok(result);
    assert.deepEqual(opened, expected, JSON.stringify(settings));
    assert.equal(looks === true, expected.length > 0);
  }
});

test("the option asks for no newer contract, so an older web-sessions takes the site", () => {
  assert.equal(registrationContract(mayPass), registrationContract(shop));
});
