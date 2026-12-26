// Cancel on a website sign-in of an account that was there before: the sign-in ends, the account is
// what it was, and nobody is told that the sign-in failed, though web-sessions announces the end
// before it answers.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Fiber, Schema } from "effect";
import type { Layer, Types } from "effect";
import { TestClock } from "effect/testing";
import { CurrentInvocation, implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { AccountRecord, services } from "../src/accounts.ts";
import { accountAttemptLive } from "../src/attempts.ts";
import {
  functionsList,
  webAccountsList,
  webEndSignIn,
  webForget,
  webSignIn,
  workersList,
} from "../src/callees.ts";
import type { WebState } from "../src/callees.ts";
import type { Service } from "../src/contracts.ts";
import { listAccountsLive } from "../src/functions.ts";
import { applyWebState, reasonOf } from "../src/web-accounts.ts";
import { webCancelLive } from "../src/web-cancel.ts";
import { reconcileWebAccounts } from "../src/web-reconcile.ts";
import {
  keepWaitingWebAccount,
  webSessionLive,
} from "../src/web-session-custody.ts";
import { webSignInLive } from "../src/web-sign-in.ts";
import { makeWorld, open } from "./harness.ts";

const network: Service = {
  api: { base_url: "https://network.example.com" },
  auth: { site: "network", type: "web_session" },
  id: "network",
  name: "Network",
};
const who = { account: "me", site: "network" };
const at = { account: "me", service: "network" };

const FIRST = "2026-01-01T00:00:00Z";
const SECOND = "2026-01-02T00:00:00Z";
const THIRD = "2026-01-03T00:00:00Z";

const works: WebState = { ...who, checked_at: FIRST, state: "connected" };
const needs = (why: string): WebState => ({
  ...who,
  checked_at: FIRST,
  state: "needs_person",
  why,
});

type Answer = "ended" | "fails" | "left";

/**
 * web-sessions with one account, as its list, sign-in and end answer: an account shows `signing_in`
 * while a sign-in is open, also one that works; one that is ended leaves the account as it was with no
 * result (`sign_ins` is only there with one); the list says so before the end is answered.
 */
class Keeper {
  /** The account without its open sign-in. */
  now: WebState;
  active: string | null = null;
  results: NonNullable<WebState["sign_ins"]> = [];
  ends: Answer = "ended";
  hasEnd = true;
  /** Whether it had the account before the sign-in: one it makes then was never checked. */
  hasRecord = true;
  /** How often its list still answers, and what it does after that. */
  listFor = Number.POSITIVE_INFINITY;
  noList: Effect.Effect<never> = Effect.die(new Error("no answer"));
  readonly asked: string[] = [];
  readonly forgotten: string[] = [];
  /** Runs once the sign-in is over there, before that is answered. */
  beforeAnswer: Effect.Effect<void> = Effect.void;
  private tries = 0;

  constructor(now: WebState) {
    this.now = now;
  }

  /** Opens one, in the place of the one that is open. */
  open() {
    if (this.active !== null) {
      this.over("needs_person");
    }
    this.tries += 1;
    this.active = `try-${this.tries}`;
    return this.active;
  }

  /** The open sign-in is over with a result, as when the person finished it or another replaced it. */
  over(result: "connected" | "needs_person") {
    const id = this.active;
    assert.ok(id !== null);
    this.active = null;
    this.results = [
      ...this.results,
      result === "connected"
        ? { id, state: result }
        : { id, state: result, why: "sign_in_incomplete" },
    ];
  }

  listed(): WebState {
    const { active, now, results } = this;
    const listed: Types.Mutable<WebState> = { ...now, active_sign_in: active };
    if (results.length > 0) {
      listed.sign_ins = results;
    }
    if (active !== null) {
      delete listed.why;
      if (!this.hasRecord) {
        delete listed.checked_at;
      }
      listed.active_tab = `tab-${active}`;
      listed.state = "signing_in";
    }
    return listed;
  }

  private end(id: string) {
    this.asked.push(id);
    if (this.ends === "ended" && this.active === id) {
      this.active = null;
      return true;
    }
    return false;
  }

  layer(): Layer.Layer<never, never, IIIWorker> {
    const served = [webAccountsList.id, webSignIn.id, webForget.id];
    if (this.hasEnd) {
      served.push(webEndSignIn.id);
    }
    return serve(
      implement(functionsList, () =>
        Effect.succeed({
          functions: served.map((id) => ({
            function_id: id,
            worker_name: "web-sessions",
          })),
        })
      ),
      implement(workersList, () =>
        Effect.succeed({
          workers: [{ name: "web-sessions", status: "connected" }],
        })
      ),
      implement(webAccountsList, () =>
        Effect.suspend(() => {
          this.listFor -= 1;
          return this.listFor < 0
            ? this.noList
            : Effect.succeed({ accounts: [this.listed()] });
        })
      ),
      implement(webSignIn, () =>
        Effect.sync(() => {
          const id = this.open();
          return {
            sign_in_id: id,
            state: "signing_in" as const,
            tab: `tab-${id}`,
          };
        })
      ),
      implement(webEndSignIn, ({ sign_in: id }) =>
        Effect.suspend(() => {
          const ended = this.end(id);
          return Effect.andThen(
            this.beforeAnswer,
            Effect.suspend(() =>
              this.ends === "fails"
                ? Effect.die(new Error("no answer"))
                : Effect.succeed({ ended })
            )
          );
        })
      ),
      implement(webForget, ({ account }) =>
        Effect.sync(() => {
          this.forgotten.push(account);
          return { forgotten: true };
        })
      )
    );
  }
}

/** Run as this worker's call. */
const asCaller =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::web-sessions::session",
      invocationId: "test",
      observer: undefined,
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

/** The account's session is placed, as a sign-in's first save has it. */
const placed = webSessionLive.handler(who).pipe(asCaller("web-sessions"));

/** As web-sessions' event has connect read its list, and as every scheduled check does. */
const read = reconcileWebAccounts("network");

/** A sign-in that finished: its session saved, and the event read. */
const saves = Effect.asVoid(Effect.andThen(placed, read));

/** The account on connect's own page. */
const row = listAccountsLive.handler({}).pipe(
  asCaller("browser:tab"),
  Effect.map(({ accounts }) => accounts[0])
);

const openId = row.pipe(Effect.map((account) => account?.signing_in?.id));
const cancel = (signIn: string) =>
  webCancelLive.handler({ ...at, sign_in: signIn });
const howIs = (attempt: string) => accountAttemptLive.handler({ attempt });

/** An account that was there before, as web-sessions has it, and Sign in again pressed for it. */
const signsInAgain = (keeper: Keeper, hasSession = true) =>
  Effect.gen(function* again() {
    yield* services.set(network.id, network);
    yield* keepWaitingWebAccount(network, "network", "me", true);
    if (hasSession) {
      yield* placed;
    }
    yield* read;
    const before = yield* row;
    const { attempt, sign_in: named } = yield* webSignInLive.handler({
      ...at,
      again: true,
    });
    yield* read;
    const signIn = keeper.active;
    assert.ok(signIn !== null);
    assert.equal(yield* openId, signIn);
    // The page can end it before it has read the list.
    assert.equal(named, signIn);
    return { attempt, before, signIn };
  });

/** What connect's own functions run on. */
type Env = Effect.Services<Parameters<ReturnType<typeof open>["run"]>[0]>;

/** Runs `effect` beside `keeper` in a connect of its own, and says what was announced. */
const beside = async <A, E>(
  keeper: Keeper,
  effect: (world: ReturnType<typeof makeWorld>) => Effect.Effect<A, E, Env>
) => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(effect(world).pipe(Effect.provide(keeper.layer())));
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

for (const [
  what,
  now,
  { after = now, hasRecord = true, hasSession = true },
] of [
  ["that is connected", works, {}],
  ["that needs its person", needs("signed_out"), {}],
  [
    "that never had a session but was there before",
    needs("never_signed_in"),
    { hasSession: false },
  ],
  ["that has an unconfirmed sign-in kept", needs("not_confirmed"), {}],
  [
    "that is connected with a check that failed",
    { ...works, check_missed: { since: SECOND } },
    {},
  ],
  [
    "whose sign-in before that one was cut off by a restart",
    needs("signed_out"),
    { after: { ...needs("sign_in_incomplete"), checked_at: SECOND } },
  ],
  [
    "web-sessions has no record of",
    needs("signed_out"),
    {
      after: { ...needs("never_signed_in"), checked_at: SECOND },
      hasRecord: false,
    },
  ],
] satisfies readonly (readonly [
  string,
  WebState,
  { after?: WebState; hasRecord?: boolean; hasSession?: boolean },
])[]) {
  test(`Cancel keeps an account ${what} as it was, and nothing ever says that the sign-in did not finish`, async () => {
    const keeper = new Keeper(now);
    keeper.hasRecord = hasRecord;
    await beside(keeper, (world) =>
      Effect.gen(function* cancels() {
        const { attempt, before, signIn } = yield* signsInAgain(
          keeper,
          hasSession
        );
        // Only when web-sessions last looked may be newer.
        const same =
          after === now
            ? before
            : { ...before, proved_at: SECOND, web_checked_at: SECOND };
        const told = world.events.length;
        const secrets = new Map(world.secrets);
        const isOver = yield* Deferred.make<true>();
        const answers = yield* Deferred.make<true>();
        keeper.beforeAnswer = Effect.gen(function* held() {
          keeper.now = after;
          yield* Deferred.succeed(isOver, true);
          yield* Deferred.await(answers);
        });
        const pressed = yield* Effect.forkChild(cancel(signIn));
        yield* Deferred.await(isOver);
        // The event: read while Cancel holds the suite, and web-sessions has not answered yet.
        yield* read;
        assert.equal((yield* row)?.status, before?.status);
        assert.equal((yield* row)?.reason, before?.reason);
        assert.deepEqual(yield* howIs(attempt), {
          service: "network",
          state: "waiting",
        });
        yield* Deferred.succeed(answers, true);
        assert.deepEqual(yield* Fiber.join(pressed), { cancelled: true });
        for (const _later of ["the event again", "a scheduled check"]) {
          assert.deepEqual(yield* row, same);
          yield* read;
        }
        assert.deepEqual(yield* row, same);
        assert.deepEqual(yield* howIs(attempt), {
          cancelled: true,
          service: "",
          state: "gone",
        });
        // A later check finds what the one before did: nobody waited for that.
        keeper.now = { ...now, checked_at: THIRD };
        yield* read;
        assert.equal((yield* row)?.reason, before?.reason);
        assert.deepEqual(world.events.slice(told), []);
        assert.deepEqual(world.secrets, secrets);
        assert.deepEqual(keeper.forgotten, []);
      })
    );
  });
}

test("Cancel on the second try after a sign-in that a restart cut off gives no new reason, with the first try's own result listed", async () => {
  const keeper = new Keeper(needs("signed_out"));
  await beside(keeper, (world) =>
    Effect.gen(function* triesTwice() {
      const { before, signIn: first } = yield* signsInAgain(keeper);
      const { attempt } = yield* webSignInLive.handler({ ...at, again: true });
      yield* read;
      const second = yield* openId;
      assert.ok(second !== undefined && second !== first);
      const told = world.events.length;
      keeper.now = { ...needs("sign_in_incomplete"), checked_at: SECOND };
      assert.deepEqual(yield* cancel(second), { cancelled: true });
      assert.deepEqual(
        keeper.listed().sign_ins?.map(({ id, state }) => [id, state]),
        [[first, "needs_person"]]
      );
      yield* read;
      assert.equal((yield* row)?.reason, before?.reason);
      assert.equal(yield* openId, undefined);
      assert.equal((yield* howIs(attempt)).state, "gone");
      assert.deepEqual(world.events.slice(told), []);
    })
  );
});

test("a sign-in that fails after a cancelled one is told, also once its own result is no longer listed", async () => {
  const keeper = new Keeper(needs("signed_out"));
  await beside(keeper, (world) =>
    Effect.gen(function* failsLater() {
      const { before, signIn } = yield* signsInAgain(keeper);
      yield* cancel(signIn);
      const told = world.events.length;
      keeper.now = { ...needs("sign_in_incomplete"), checked_at: THIRD };
      yield* read;
      assert.notEqual((yield* row)?.reason, before?.reason);
      assert.deepEqual(
        world.events.slice(told).map(({ status }) => status),
        ["needs_sign_in"]
      );
    })
  );
});

/** What was announced since, as the person is told of it. */
const toldSince = (
  world: Pick<ReturnType<typeof makeWorld>, "events">,
  told: number
) => world.events.slice(told).map(({ reason, status }) => [status, reason]);

test("a try that failed before the cancelled one is told with its reason, though its event was lost", async () => {
  const keeper = new Keeper(needs("signed_out"));
  await beside(keeper, (world) =>
    Effect.gen(function* failedFirst() {
      const { before } = yield* signsInAgain(keeper);
      const told = world.events.length;
      keeper.over("needs_person");
      keeper.now = { ...needs("captcha"), checked_at: SECOND };
      yield* webSignInLive.handler({ ...at, again: true });
      const second = yield* openId;
      assert.ok(second !== undefined);
      assert.deepEqual(yield* cancel(second), { cancelled: true });
      const { reason } = (yield* row) ?? {};
      assert.notEqual(reason, before?.reason);
      assert.equal(reason, reasonOf("captcha").text);
      assert.deepEqual(toldSince(world, told), [["needs_sign_in", reason]]);
    })
  );
});

test("a sign-in kept as not confirmed after a Cancel nobody answered says so, also once its result is no longer listed", async () => {
  const keeper = new Keeper(needs("signed_out"));
  keeper.ends = "fails";
  await beside(keeper, () =>
    Effect.gen(function* notConfirmed() {
      const { signIn } = yield* signsInAgain(keeper);
      assert.deepEqual(yield* cancel(signIn), { cancelled: false });
      keeper.active = null;
      keeper.now = { ...needs("not_confirmed"), checked_at: SECOND };
      yield* read;
      assert.equal((yield* row)?.reason, reasonOf("not_confirmed").text);
    })
  );
});

for (const ends of ["ended", "fails"] as const) {
  test(`a sign-in that fails before connect read what a Cancel ${ends === "ended" ? "did" : "nobody answered did"} says the same on the row as in the notice`, async () => {
    const keeper = new Keeper(needs("signed_out"));
    keeper.ends = ends;
    await beside(keeper, (world) =>
      Effect.gen(function* failsUnread() {
        const { before, signIn } = yield* signsInAgain(keeper);
        const told = world.events.length;
        keeper.listFor = 0;
        assert.deepEqual(yield* cancel(signIn), {
          cancelled: ends === "ended",
        });
        keeper.active = null;
        yield* webSignInLive.handler({ ...at, again: true });
        keeper.over("needs_person");
        keeper.now = { ...needs("sign_in_incomplete"), checked_at: THIRD };
        keeper.listFor = Number.POSITIVE_INFINITY;
        yield* read;
        const { reason } = (yield* row) ?? {};
        assert.notEqual(reason, before?.reason);
        assert.equal(reason, reasonOf("sign_in_incomplete").text);
        assert.deepEqual(toldSince(world, told), [["needs_sign_in", reason]]);
      })
    );
  });
}

test("an account nobody cancelled gets the reason connect knows in place of the general one, from the same check", async () => {
  const keeper = new Keeper(needs("a_reason_from_a_newer_web_sessions"));
  await beside(keeper, () =>
    Effect.gen(function* better() {
      yield* services.set(network.id, network);
      yield* keepWaitingWebAccount(network, "network", "me", true);
      yield* read;
      assert.equal((yield* row)?.reason, reasonOf(undefined).text);
      keeper.now = needs("captcha");
      yield* read;
      assert.equal((yield* row)?.reason, reasonOf("captcha").text);
    })
  );
});

test("a connect that starts again still says why the account needed its person before", async () => {
  const keeper = new Keeper(needs("signed_out"));
  const world = makeWorld();
  const here = open(world);
  const first = await here.run(
    Effect.gen(function* cancels() {
      const { before, signIn } = yield* signsInAgain(keeper);
      keeper.now = { ...needs("sign_in_incomplete"), checked_at: SECOND };
      yield* cancel(signIn);
      return before;
    }).pipe(Effect.provide(keeper.layer()))
  );
  await here.close();
  assert.ok(Exit.isSuccess(first), String(first));
  world.changeAccount("network", "me", (stored) => ({
    ...stored,
    // As after a start again: nothing in memory is about this account.
    account_id: "00000000-0000-4000-8000-000000000000",
  }));
  const told = world.events.length;
  const later = open(world);
  const second = await later.run(
    Effect.andThen(read, row).pipe(Effect.provide(keeper.layer()))
  );
  await later.close();
  assert.ok(Exit.isSuccess(second), String(second));
  assert.equal(second.value?.reason, first.value?.reason);
  assert.deepEqual(world.events.slice(told), []);
});

for (const [what, change] of [
  [
    "leaves it, as while it asks the site",
    (keeper: Keeper) => {
      keeper.ends = "left";
    },
  ],
  [
    "does not answer",
    (keeper: Keeper) => {
      keeper.ends = "fails";
    },
  ],
  [
    "is too old to end one",
    (keeper: Keeper) => {
      keeper.hasEnd = false;
    },
  ],
] as const) {
  for (const now of [works, needs("signed_out")]) {
    test(`a sign-in web-sessions ${what} goes on for an account that is ${now.state}, and can still finish`, async () => {
      const keeper = new Keeper(now);
      change(keeper);
      await beside(keeper, (world) =>
        Effect.gen(function* goesOn() {
          const { attempt, signIn } = yield* signsInAgain(keeper);
          const told = world.events.length;
          assert.deepEqual(yield* cancel(signIn), { cancelled: false });
          yield* read;
          assert.equal(yield* openId, signIn);
          assert.deepEqual(yield* howIs(attempt), {
            service: "network",
            state: "waiting",
          });
          assert.deepEqual(world.events.slice(told), []);
          keeper.over("connected");
          keeper.now = { ...works, checked_at: SECOND };
          yield* read;
          assert.equal((yield* row)?.status, "connected");
          assert.equal(yield* openId, undefined);
          assert.deepEqual(yield* howIs(attempt), {
            account: "me",
            service: "network",
            state: "done",
          });
          assert.deepEqual(
            world.events.slice(told).map(({ status }) => status),
            ["connected"]
          );
        })
      );
    });
  }
}

for (const now of [works, needs("signed_out")]) {
  for (const when of ["before", "after"] as const) {
    test(`an end whose answer was lost, seen ${when} connect gave up on it, is no failure of an account that is ${now.state}`, async () => {
      const keeper = new Keeper(now);
      keeper.ends = "fails";
      await beside(keeper, (world) =>
        Effect.gen(function* lost() {
          const { attempt, before, signIn } = yield* signsInAgain(keeper);
          const told = world.events.length;
          const ends = Effect.sync(() => {
            keeper.active = null;
          });
          keeper.beforeAnswer = when === "before" ? ends : Effect.void;
          assert.deepEqual(yield* cancel(signIn), {
            cancelled: when === "before",
          });
          yield* ends;
          yield* read;
          assert.deepEqual(yield* row, before);
          assert.deepEqual(world.events.slice(told), []);
          assert.equal((yield* howIs(attempt)).state, "gone");
        })
      );
    });
  }
}

for (const now of [works, needs("signed_out")]) {
  test(`a sign-in that went through after a Cancel nobody answered connects an account that is ${now.state}, though its result is no longer listed`, async () => {
    const keeper = new Keeper(now);
    keeper.ends = "fails";
    await beside(keeper, (world) =>
      Effect.gen(function* wentThrough() {
        const { attempt, signIn } = yield* signsInAgain(keeper);
        const told = world.events.length;
        assert.deepEqual(yield* cancel(signIn), { cancelled: false });
        keeper.active = null;
        keeper.now = { ...works, checked_at: SECOND };
        yield* read;
        yield* read;
        assert.equal((yield* row)?.status, "connected");
        assert.equal(yield* openId, undefined);
        assert.deepEqual(
          world.events.slice(told).map(({ status }) => status),
          ["connected"]
        );
        assert.notDeepEqual(yield* howIs(attempt), {
          cancelled: true,
          service: "",
          state: "gone",
        });
      })
    );
  });
}

test("a Cancel that is cut short leaves nothing unread", async () => {
  const keeper = new Keeper(needs("signed_out"));
  await beside(keeper, (world) =>
    Effect.gen(function* cutShort() {
      const { attempt, before, signIn } = yield* signsInAgain(keeper);
      const told = world.events.length;
      const isAsked = yield* Deferred.make<true>();
      keeper.beforeAnswer = Effect.andThen(
        Deferred.succeed(isAsked, true),
        Effect.never
      );
      const pressed = yield* Effect.forkChild(cancel(signIn));
      yield* Deferred.await(isAsked);
      yield* Fiber.interrupt(pressed);
      yield* read;
      assert.deepEqual(yield* row, before);
      assert.equal((yield* howIs(attempt)).state, "gone");
      assert.deepEqual(world.events.slice(told), []);
    })
  );
});

test("a sign-in started after a Cancel nobody answered is still waited for once that one is seen to be over", async () => {
  const keeper = new Keeper(works);
  keeper.ends = "fails";
  await beside(keeper, (world) =>
    Effect.gen(function* startsAnother() {
      const { signIn } = yield* signsInAgain(keeper);
      yield* cancel(signIn);
      keeper.active = null;
      yield* webSignInLive.handler({ ...at, again: true });
      yield* read;
      const waited = world
        .records("connect.accounts")
        .map((record) => Schema.decodeUnknownSync(AccountRecord)(record));
      assert.deepEqual(
        waited.map(({ web_open: shown, web_pending: pending }) => [
          shown?.id,
          pending,
        ]),
        [[keeper.active, keeper.active]]
      );
      assert.notEqual(keeper.active, signIn);
    })
  );
});

test("a web-sessions that answers nothing holds Cancel for less than half of the page's minute", async () => {
  const keeper = new Keeper(works);
  await beside(keeper, () =>
    Effect.gen(function* hangs() {
      const { signIn } = yield* signsInAgain(keeper);
      const isAsked = yield* Deferred.make<true>();
      keeper.listFor = 0;
      keeper.noList = Effect.never;
      keeper.beforeAnswer = Effect.andThen(
        Deferred.succeed(isAsked, true),
        Effect.never
      );
      const pressed = yield* Effect.forkChild(cancel(signIn));
      yield* Deferred.await(isAsked);
      yield* TestClock.adjust("15 seconds");
      yield* TestClock.adjust("10 seconds");
      const answer = pressed.pollUnsafe();
      yield* Fiber.interrupt(pressed);
      assert.deepEqual(answer, Exit.succeed({ cancelled: false }));
      assert.equal(yield* openId, signIn);
    }).pipe(Effect.provide(TestClock.layer()))
  );
});

test("a sign-in that went through as Cancel was pressed connects the account, which says so", async () => {
  const keeper = new Keeper(needs("signed_out"));
  await beside(keeper, (world) =>
    Effect.gen(function* tooLate() {
      const { attempt, signIn } = yield* signsInAgain(keeper);
      const told = world.events.length;
      keeper.ends = "left";
      // Its session is saved and announced while Cancel waits: a keeper takes no lock of the suite.
      const context = yield* Effect.context<Effect.Services<typeof saves>>();
      keeper.beforeAnswer = saves.pipe(
        Effect.provideContext(context),
        Effect.orDie
      );
      keeper.over("connected");
      keeper.now = { ...works, checked_at: SECOND };
      assert.deepEqual(yield* cancel(signIn), { cancelled: false });
      assert.equal((yield* row)?.status, "connected");
      assert.equal(yield* openId, undefined);
      assert.equal((yield* howIs(attempt)).state, "done");
      assert.deepEqual(
        world.events.slice(told).map(({ status }) => status),
        ["connected"]
      );
    })
  );
});

for (const replaced of [true, false]) {
  test(`a sign-in started ${replaced ? "in its place" : "once it had ended"} meanwhile stays open`, async () => {
    const keeper = new Keeper(works);
    await beside(keeper, (world) =>
      Effect.gen(function* meanwhile() {
        const { signIn } = yield* signsInAgain(keeper);
        const told = world.events.length;
        const isOver = yield* Deferred.make<true>();
        const answers = yield* Deferred.make<true>();
        keeper.ends = replaced ? "left" : "ended";
        keeper.beforeAnswer = Effect.gen(function* held() {
          keeper.open();
          // Only what connect keeps itself says which is open from here on.
          keeper.listFor = 1;
          yield* Deferred.succeed(isOver, true);
          yield* Deferred.await(answers);
        });
        const pressed = yield* Effect.forkChild(cancel(signIn));
        yield* Deferred.await(isOver);
        const newer = keeper.active;
        yield* read;
        assert.equal(yield* openId, newer, "read as ever");
        yield* Deferred.succeed(answers, true);
        assert.deepEqual(yield* Fiber.join(pressed), { cancelled: !replaced });
        assert.equal(yield* openId, newer);
        keeper.listFor = Number.POSITIVE_INFINITY;
        yield* read;
        assert.equal(yield* openId, newer);
        assert.equal((yield* row)?.status, "connected");
        assert.deepEqual(world.events.slice(told), []);
      })
    );
  });
}

test("a Cancel for another sign-in than the open one asks nothing of web-sessions", async () => {
  const keeper = new Keeper(works);
  await beside(keeper, () =>
    Effect.gen(function* wrong() {
      const { signIn } = yield* signsInAgain(keeper);
      assert.deepEqual(yield* cancel("another"), { cancelled: false });
      assert.deepEqual(keeper.asked, []);
      assert.equal(yield* openId, signIn);
    })
  );
});

test("of two windows that cancel at once one ends it, and the account stays", async () => {
  const keeper = new Keeper(works);
  await beside(keeper, () =>
    Effect.gen(function* twice() {
      const { before, signIn } = yield* signsInAgain(keeper);
      const answers = yield* Effect.all([cancel(signIn), cancel(signIn)], {
        concurrency: "unbounded",
      });
      assert.equal(answers.filter(({ cancelled }) => cancelled).length, 1);
      assert.deepEqual(keeper.asked, [signIn]);
      assert.deepEqual(yield* row, before);
    })
  );
});

test("a list from before the end neither opens the sign-in again nor waits for it", async () => {
  const keeper = new Keeper(needs("signed_out"));
  await beside(keeper, (world) =>
    Effect.gen(function* late() {
      const { before, signIn } = yield* signsInAgain(keeper);
      const told = world.events.length;
      const old = keeper.listed();
      assert.equal(old.active_sign_in, signIn);
      yield* cancel(signIn);
      yield* applyWebState(old, new Map(), new Map());
      assert.deepEqual(yield* row, before);
      // Its next check finds what the last one did: nobody waited for an answer.
      keeper.now = { ...needs("signed_out"), checked_at: THIRD };
      yield* read;
      assert.deepEqual(world.events.slice(told), []);
    })
  );
});

test("Cancel on a sign-in of an account removed meanwhile makes none again", async () => {
  const keeper = new Keeper(works);
  await beside(keeper, (world) =>
    Effect.gen(function* removed() {
      const { signIn } = yield* signsInAgain(keeper);
      keeper.beforeAnswer = Effect.sync(() => {
        world.changeAccount("network", "me", () => {});
      });
      yield* cancel(signIn);
      assert.equal(yield* row, undefined);
    })
  );
});

for (const [what, now] of [
  ["that is connected", works],
  ["that waits on it", needs("not_confirmed")],
] as const) {
  test(`Cancel of a newer sign-in says what is true of the kept one, on an account ${what}`, async () => {
    const since = FIRST;
    const keeper = new Keeper({ ...now, kept_sign_in: { since } });
    await beside(keeper, () =>
      Effect.gen(function* cancels() {
        const { signIn } = yield* signsInAgain(keeper);
        const kept = row.pipe(Effect.map((account) => account?.kept_sign_in));
        assert.deepEqual(yield* kept, { since });
        const isOver = yield* Deferred.make<true>();
        const answers = yield* Deferred.make<true>();
        keeper.beforeAnswer = Effect.gen(function* held() {
          yield* Deferred.succeed(isOver, true);
          yield* Deferred.await(answers);
        });
        const pressed = yield* Effect.forkChild(cancel(signIn));
        yield* Deferred.await(isOver);
        // While Cancel waits for its answer, a check of the kept one begins, and it is dropped.
        keeper.now = { ...now, kept_sign_in: { checking: true, since } };
        yield* read;
        assert.deepEqual(yield* kept, { checking: true, since });
        keeper.now = now;
        yield* read;
        assert.equal(yield* kept, undefined);
        // Another one is kept by the time it is over.
        keeper.now = { ...now, kept_sign_in: { since: SECOND } };
        yield* Deferred.succeed(answers, true);
        assert.deepEqual(yield* Fiber.join(pressed), { cancelled: true });
        yield* read;
        assert.deepEqual(yield* kept, { since: SECOND });
        assert.equal(yield* openId, undefined);
      })
    );
  });
}
