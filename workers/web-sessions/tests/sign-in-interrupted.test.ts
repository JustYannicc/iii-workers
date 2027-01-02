// A tab is still listed but the browser refuses every look into it.
import assert from "node:assert/strict";

import { Clock, Deferred, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { Browser, BrowserFailed } from "../src/browser.ts";
import type { Tab } from "../src/browser.ts";
import { changed, signIn } from "../src/contracts.ts";
import { watchTab } from "../src/sign-in-tab.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { key, SHOWS, who, world } from "./unconfirmed-world.ts";

const seconds = (n: number) =>
  Effect.gen(function* passing() {
    for (let tick = 0; tick < n * 4; tick += 1) {
      yield* TestClock.adjust(250);
    }
  });

const refusal = () => {
  let blocked = false;
  return {
    beforeProbe: async (): Promise<undefined> => {
      await Promise.resolve();
      if (blocked) {
        throw new BrowserFailed({ reason: "unreadable", refused: true });
      }
    },
    refuse: (value = true) => {
      blocked = value;
    },
  };
};

test.each(["waiting", "failed"] as const)(
  "ten seconds of refused looks interrupt a sign-in with the hand-off %s",
  async (handoff) => {
    const looks = refusal();
    const failed = Deferred.makeUnsafe<true>();
    const w = world(15, {
      beforeHandoff: () =>
        handoff === "waiting"
          ? Effect.void
          : Deferred.await(failed).pipe(
              Effect.andThen(Effect.fail(new BrowserFailed({ reason: "lost" })))
            ),
      beforeProbe: looks.beforeProbe,
    });
    w.site.shows = SHOWS.form;
    const changes: unknown[] = [];
    w.hooks.onCall = ({ functionId, payload }) => {
      if (functionId === changed.id) {
        changes.push(payload);
      }
    };
    const result = await w.h.run(
      Effect.gen(function* loseTab() {
        yield* w.registered;
        const started = yield* w.passing("the tab", call(signIn, who));
        yield* seconds(4);
        changes.length = 0;
        looks.refuse();
        yield* Deferred.succeed(failed, true);
        yield* seconds(9);
        assert.equal((yield* w.row)?.active_sign_in, started.sign_in_id);
        yield* seconds(6);
        return { account: yield* w.row, started };
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    const { account, started } = result.success;
    assert.equal(account?.active_sign_in, null);
    assert.equal(account.state, "needs_person");
    assert.equal(account.why, "sign_in_interrupted");
    assert.deepEqual(account.sign_ins, [
      {
        id: started.sign_in_id,
        state: "needs_person",
        why: "sign_in_interrupted",
      },
    ]);
    assert.equal(changes.length, 1);
    assert.equal(w.h.browser.opened.count, 1);
  }
);

test("looks first refused during the check after Continue interrupt the sign-in too", async () => {
  const looks = refusal();
  const w = world(15, { beforeProbe: looks.beforeProbe });
  w.hooks.onAccount = async () => {
    looks.refuse();
    await Promise.resolve();
  };
  const result = await w.h.run(
    Effect.gen(function* duringCheck() {
      yield* w.registered;
      yield* w.passing("the tab", call(signIn, who));
      yield* w.press(1);
      yield* seconds(15);
      return yield* w.row;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success?.why, "sign_in_interrupted");
  assert.equal(w.h.unconfirmed.size, 0);
});

test("one good look between two short runs of failures lets the person finish", async () => {
  const looks = refusal();
  const w = world(15, { beforeProbe: looks.beforeProbe });
  w.site.shows = SHOWS.form;
  const result = await w.h.run(
    Effect.gen(function* recover() {
      yield* w.registered;
      yield* w.passing("the tab", call(signIn, who));
      yield* w.askedTimes(1);
      looks.refuse();
      yield* seconds(8);
      looks.refuse(false);
      yield* seconds(2);
      looks.refuse();
      yield* seconds(8);
      assert.equal((yield* w.row)?.state, "signing_in");
      looks.refuse(false);
      w.site.shows = SHOWS.member;
      yield* w.press(1);
      return yield* w.settled;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success?.state, "connected");
});

type Look = "hangs" | "refused" | "says why" | "works";

/** A watched tab whose looks end as `plan` says, one after the other and then as its last. */
const planned = async (
  plan: readonly Look[],
  listed: Tab["listed"],
  /** Looks before the status is asked for, six seconds apart. */
  before = 0
) =>
  await Effect.runPromise(
    Effect.gen(function* looking() {
      const opened = yield* (yield* Browser).open({
        ttlMs: 600_000,
        visible: true,
      });
      const lost = Effect.fail(
        new BrowserFailed({ reason: "unreadable", refused: true })
      );
      const saysWhy = Effect.fail(new BrowserFailed({ reason: "not now" }));
      let nth = 0;
      const tab = watchTab({
        ...opened,
        listed,
        probe: (...args) =>
          Effect.suspend(() => {
            const look = plan[Math.min(nth, plan.length - 1)];
            nth += 1;
            if (look === "works") {
              return opened.probe(...args);
            }
            if (look === "says why") {
              return saysWhy;
            }
            return look === "hangs"
              ? Effect.sleep("20 seconds").pipe(Effect.andThen(lost))
              : lost;
          }),
      });
      yield* opened.go("about:blank").pipe(Effect.ignore);
      const fiber = yield* Effect.forkChild(
        Effect.gen(function* asks() {
          for (let look = 0; look < before; look += 1) {
            yield* Effect.ignore(tab.probe({}));
            yield* Effect.sleep("6 seconds");
          }
          const interrupted = yield* tab.interrupted;
          const from = yield* Clock.currentTimeMillis;
          const status = yield* tab.status;
          const took = (yield* Clock.currentTimeMillis) - from;
          return { interrupted, status, took };
        })
      );
      yield* seconds(150);
      return yield* Fiber.join(fiber);
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(fakeBrowser().layer, TestClock.layer()))
    )
  );
const there = Effect.succeed(true);
const gone = Effect.succeed(false);
const unknown = Effect.fail(new BrowserFailed({ reason: "no list" }));

test("ten seconds of refusals in a tab that is listed are an interruption", async () => {
  const { interrupted, status } = await planned(["refused"], there, 3);
  assert.deepEqual([interrupted, status], [true, "interrupted"]);
});

test("a look that hangs breaks the run of refusals, and the person keeps the tab", async () => {
  const plan = ["refused", "hangs", "refused", "hangs"] as const;
  const { interrupted, status, took } = await planned(plan, there, 3);
  assert.deepEqual([interrupted, status], [false, "open"]);
  assert.ok(took <= 20_000, `it took ${took} ms`);
});

test("one refusal and then a page that hangs holds nobody up for minutes", async () => {
  const plan = ["refused", "hangs"] as const;
  const { status, took } = await planned(plan, there);
  assert.equal(status, "open");
  assert.ok(took <= 20_000, `it took ${took} ms`);
});

/** How the next look and the browser's list end. */
interface Given {
  list: "fails" | "gone" | "there";
  look: Look;
}

/** A watched tab on the test clock, whose looks and list end as the test sets them. */
const watched = async <A>(
  ask: (given: {
    readonly set: Given;
    readonly tab: ReturnType<typeof watchTab>;
  }) => Effect.Effect<A>
) =>
  await Effect.gen(function* watching() {
    const opened = yield* (yield* Browser).open({
      ttlMs: 600_000,
      visible: true,
    });
    const set: Given = { list: "there", look: "refused" };
    const lost = Effect.fail(
      new BrowserFailed({ reason: "unreadable", refused: true })
    );
    const tab = watchTab({
      ...opened,
      listed: Effect.suspend(() =>
        set.list === "fails" ? lost : Effect.succeed(set.list === "there")
      ),
      probe: (...args) =>
        Effect.suspend(() => {
          if (set.look === "works") {
            return opened.probe(...args);
          }
          return set.look === "hangs"
            ? Effect.sleep("60 seconds").pipe(Effect.andThen(lost))
            : lost;
        }),
    });
    return yield* ask({ set, tab });
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(fakeBrowser().layer, TestClock.layer())),
    Effect.runPromise
  );

test("a refusal after looks that were given up starts to count anew", async () => {
  const seen = await watched(({ set, tab }) =>
    Effect.gen(function* givenUp() {
      yield* Effect.ignore(tab.probe({}));
      set.look = "hangs";
      const first = yield* Effect.forkChild(tab.status);
      yield* seconds(21);
      const hung = yield* Fiber.join(first);
      set.look = "refused";
      yield* Effect.ignore(tab.probe({}));
      return { hung, interrupted: yield* tab.interrupted };
    })
  );
  assert.deepEqual(seen, { hung: "open", interrupted: false });
});

test("a look that worked beside one that hangs keeps the tab, also without a list", async () => {
  const status = await watched(({ set, tab }) =>
    Effect.gen(function* beside() {
      set.look = "hangs";
      const asked = yield* Effect.forkChild(tab.status);
      yield* seconds(5);
      set.look = "works";
      yield* Effect.ignore(tab.probe({}));
      set.list = "fails";
      yield* seconds(21);
      return yield* Fiber.join(asked);
    })
  );
  assert.equal(status, "open");
});

test("a tab closed while the first look hangs is closed, not open", async () => {
  const status = await watched(({ set, tab }) =>
    Effect.gen(function* hanging() {
      set.look = "hangs";
      set.list = "gone";
      const asked = yield* Effect.forkChild(tab.status);
      yield* seconds(21);
      return yield* Fiber.join(asked);
    })
  );
  assert.equal(status, "closed");
});

test("a tab closed while refused looks are counted is closed within three seconds", async () => {
  const seen = await watched(({ set, tab }) =>
    Effect.gen(function* closing() {
      const asked = yield* Effect.forkChild(tab.status);
      yield* seconds(3);
      set.list = "gone";
      yield* seconds(3);
      return asked.pollUnsafe() === undefined
        ? "still asked"
        : yield* Fiber.join(asked);
    })
  );
  assert.equal(seen, "closed");
});

test("a browser that says what stops it now, such as a login the page holds, interrupts nothing", async () => {
  const { interrupted, status } = await planned(["says why"], there, 5);
  assert.deepEqual([interrupted, status], [false, "open"]);
  const mixed = ["refused", "says why", "refused", "says why"] as const;
  const after = await planned(mixed, there, 4);
  assert.deepEqual([after.interrupted, after.status], [false, "open"]);
});

test("a tab that is gone from the list is closed, refused or hanging", async () => {
  for (const look of ["refused", "hangs", "says why"] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one stand-in at a time
    const { interrupted, status } = await planned([look], gone, 3);
    assert.deepEqual([interrupted, status], [false, "closed"]);
  }
});

test("a tab that can be looked at again is open, whatever the list says", async () => {
  const plan = ["refused", "refused", "refused", "works"] as const;
  const { interrupted, status } = await planned(plan, unknown);
  assert.deepEqual([interrupted, status], [false, "open"]);
});

test("without a list nothing is called interrupted while the hand-off waits, and closed after it", async () => {
  const { interrupted, status } = await planned(["refused"], unknown, 3);
  assert.deepEqual([interrupted, status], [false, "closed"]);
});

test("a closed tab still ends as an unfinished sign-in", async () => {
  const w = world();
  w.site.shows = SHOWS.form;
  const result = await w.h.run(
    Effect.gen(function* close() {
      yield* w.registered;
      yield* w.passing("the tab", call(signIn, who));
      yield* w.askedTimes(1);
      w.h.browser.close();
      return yield* w.settled;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success?.why, "sign_in_incomplete");
});

test.each(["connected", "not_confirmed"] as const)(
  "an interrupted retry leaves the previous %s sign-in alone",
  async (previous) => {
    const looks = refusal();
    const w = world(15, { beforeProbe: looks.beforeProbe });
    const connected = previous === "connected";
    w.site.shows = connected ? SHOWS.member : SHOWS.unsure;
    const result = await w.h.run(
      Effect.gen(function* retry() {
        yield* w.registered;
        const before = yield* w.signedInOnce();
        const kept = w.h.unconfirmed.get(key);
        w.site.shows = SHOWS.form;
        w.site.sid = "second";
        yield* w.passing("the retry", call(signIn, { ...who, again: true }));
        yield* w.askedTimes(2);
        looks.refuse();
        yield* seconds(15);
        return { after: yield* w.row, before: before.account, kept };
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    const { after, before, kept } = result.success;
    assert.equal(after?.active_sign_in, null);
    assert.equal(after.sign_ins?.at(-1)?.why, "sign_in_interrupted");
    if (connected) {
      assert.equal(after.state, "connected");
      assert.equal(after.checked_at, before?.checked_at);
      assert.equal(w.h.kept.get(key)?.cookies[0]?.value, "first");
    } else {
      assert.equal(after.why, "not_confirmed");
      assert.ok(kept);
      assert.deepEqual(w.h.unconfirmed.get(key), kept);
    }
  }
);

test("starting again opens a fresh tab without waiting for the old one to close", async () => {
  const looks = refusal();
  const release = Deferred.makeUnsafe<true>();
  const w = world(15, {
    beforeClose: () => Effect.asVoid(Deferred.await(release)),
    beforeProbe: looks.beforeProbe,
  });
  w.site.shows = SHOWS.form;
  const result = await w.h.run(
    Effect.gen(function* restart() {
      yield* w.registered;
      const first = yield* w.passing("the tab", call(signIn, who));
      yield* w.askedTimes(1);
      looks.refuse();
      yield* seconds(15);
      assert.equal((yield* w.row)?.why, "sign_in_interrupted");
      looks.refuse(false);
      const at = yield* w.time;
      const second = yield* w.passing("a new tab", call(signIn, who));
      yield* w.askedTimes(2);
      assert.ok((yield* w.time) - at < 3000);
      assert.ok(first.tab !== undefined && second.tab !== undefined);
      assert.notEqual(first.tab, second.tab);
      assert.ok(w.h.browser.tabs.has(first.tab));
      assert.equal(w.h.browser.openHandOffs(first.tab), 1);
      assert.equal(w.h.browser.openHandOffs(second.tab), 1);
      yield* Deferred.succeed(release, true);
      yield* seconds(1);
      assert.ok(!w.h.browser.tabs.has(first.tab), "the old tab is closed then");
      w.site.shows = SHOWS.member;
      yield* w.press(2);
      return yield* w.settled;
    }).pipe(Effect.ensuring(Deferred.succeed(release, true)))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success?.state, "connected");
});
