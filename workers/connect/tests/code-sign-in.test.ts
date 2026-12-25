// A sign-in by code started on its row on Connections (connect::accounts::code-sign-in) for the
// services that show a code of their own, Plex's PIN and Amazon's device: what the row is given,
// where the provider's tab goes back to, and that an approved sign-in is saved whole.
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { Deferred, Effect, Exit, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { CallFailed, implement, serve, waitFor } from "iii-effect";
import { stateSwap } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import {
  accountsOf,
  findAccount,
  services,
  suiteOf,
  updateAccount,
} from "../src/accounts.ts";
import { accountAttemptLive, Attempts } from "../src/attempts.ts";
import { checkFirst } from "../src/check.ts";
import { codeSignInLive } from "../src/code-sign-in.ts";
import { attemptEnded } from "../src/contracts.ts";
import { nextFirstCheck } from "../src/first-checks.ts";
import { callbackPageLive } from "../src/routes.ts";
import { nameOf, say, sayingOf } from "../src/said.ts";
import { whileSaving } from "../src/saving-sign-in.ts";
import { listServicesLive } from "../src/services.ts";
import { POLL_SECONDS, PUBLIC_CODE } from "./amazon-stand-in.ts";
import {
  as,
  OWNER,
  SERVICE,
  setUp as setUpAmazon,
  settled,
} from "./amazon-world.ts";
import { posted } from "./attempt-checks.ts";
import { inScope, makeWorld, open, PUBLIC_URL } from "./harness.ts";
import type { Intercept, World } from "./harness.ts";
import { CODE, describePin, startPinStandIn } from "./pin-stand-in.ts";

type InWorld = Layer.Success<World["layer"]>;

const MAIN = "https://console.example.com/";
const OTHER = "https://other.example.com/";
const consoles = [MAIN, OTHER];

const pin = async <A, E>(
  effect: (made: {
    readonly plex: ReturnType<typeof describePin>;
    readonly stand: Awaited<ReturnType<typeof startPinStandIn>>;
  }) => Effect.Effect<A, E, InWorld>,
  intercept?: Intercept,
  /** Every account event's status, in order. */
  news: string[] = []
) => {
  const stand = await startPinStandIn();
  const world = makeWorld({ consoles }, intercept);
  const { close, run } = open(world);
  onTestFinished(async () => {
    await close();
    await stand.close();
  });
  const plex = describePin(stand.url);
  const exit = await run(
    services.set(plex.id, plex).pipe(Effect.andThen(effect({ plex, stand })))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  news.push(...world.events.map(({ status }) => status));
  return exit.value;
};

const ended = (attempt: string) =>
  Effect.gen(function* endedAt() {
    const { read } = yield* Attempts;
    yield* waitFor(
      "the sign-in to end",
      read(attempt).pipe(Effect.map(({ state }) => state !== "waiting")),
      { within: "10 seconds" }
    );
    return yield* accountAttemptLive.handler({ attempt });
  });

/** The console page still open: asked for news of an attempt, it reads how it stands. */
const openPage = serve(
  implement(attemptEnded, (event) =>
    accountAttemptLive.handler(event).pipe(Effect.as(event))
  )
);

const back = (attempt: string) =>
  callbackPageLive.handler({ headers: {}, query_params: { attempt } });

test("Plex's row gets the code and a link that sends the person back to it, not to a page of connect's", async () => {
  await pin(({ plex, stand }) =>
    Effect.gen(function* onRow() {
      const { services: listed } = yield* listServicesLive.handler({});
      assert.equal(listed[0]?.sign_in_by_code, true);
      const started = yield* codeSignInLive.handler({
        account: "home",
        console: OTHER,
        service: plex.id,
      });
      assert.equal(started.account, "home");
      assert.equal(started.code, CODE);
      assert.equal(started.use, "if_asked");
      assert.ok(
        started.link.includes(
          encodeURIComponent(
            `${PUBLIC_URL}/connect/callback?attempt=${started.attempt}`
          )
        ),
        started.link
      );
      // The same row again shows the code that waits. Connect's own page has one of its own, since
      // the service sends the person back to one of the two.
      const again = yield* codeSignInLive.handler({
        account: "home",
        console: MAIN,
        service: plex.id,
      });
      assert.equal(again.attempt, started.attempt);
      // Asked for last in the main console: its tab goes there.
      const { headers } = yield* back(started.attempt);
      assert.equal(
        headers.location,
        `${MAIN}#/connect-accounts/${plex.id}/${started.attempt}`
      );
      // One that is not listed changes nothing: the tab still goes to the listed one.
      yield* codeSignInLive.handler({
        account: "home",
        console: "https://evil.example.com/",
        service: plex.id,
      });
      const kept = yield* back(started.attempt);
      assert.equal(kept.headers.location, headers.location);
      yield* posted({ account: "home", service: plex.id });
      assert.equal(
        stand.seen.filter(({ what }) => what.startsWith("POST")).length,
        2
      );
      // Only the row's own code: the other one goes on waiting.
      stand.confirmedOne.add(0);
      assert.deepEqual(yield* ended(started.attempt), {
        account: "home",
        service: plex.id,
        state: "done",
      });
    })
  );
});

/** A code on the row and one on connect's own page wait for one new account: each one's attempt. */
const twoCodes = (service: string) =>
  Effect.gen(function* waiting() {
    const row = yield* codeSignInLive.handler({
      account: "home",
      console: MAIN,
      service,
    });
    const own = yield* posted({ account: "home", service });
    return { own: own.attempt, row: row.attempt };
  });

for (const first of ["the row's", "connect's own"] as const) {
  test(`of two codes for one new account, both confirmed by one person, the later is connected too: ${first} first`, async () => {
    const news: string[] = [];
    await pin(
      ({ plex, stand }) =>
        Effect.gen(function* bothConfirmed() {
          const { own, row } = yield* twoCodes(plex.id);
          const [early, late] = first === "the row's" ? [0, 1] : [1, 0];
          const attempts = [row, own];
          stand.confirmedOne.add(early);
          yield* ended(attempts[early] ?? "");
          // Plex's accounts are kept under its suite, not under the service.
          const before = yield* accountsOf(suiteOf(plex));
          assert.equal(before.length, 1);
          stand.confirmedOne.add(late);
          assert.deepEqual(yield* ended(attempts[late] ?? ""), {
            account: "home",
            service: plex.id,
            state: "done",
          });
          assert.deepEqual(yield* accountsOf(suiteOf(plex)), before);
        }),
      undefined,
      news
    );
    assert.deepEqual(news, ["connected"], "said once");
  });
}

test("the later of two codes has an account checked that its service refused since the first", async () => {
  await pin(({ plex, stand }) =>
    Effect.gen(function* refusedMeanwhile() {
      const suite = suiteOf(plex);
      const { own, row } = yield* twoCodes(plex.id);
      stand.confirmedOne.add(0);
      yield* ended(row);
      const record = yield* findAccount(suite, "home");
      yield* updateAccount(record, (current) => ({
        ...current,
        last_error: sayingOf(say("check.refused", { service: nameOf(plex) })),
      }));
      stand.confirmedOne.add(1);
      yield* ended(own);
      // The code just confirmed is not kept: only a check says whether the account works again.
      const { last_error: said } = yield* findAccount(suite, "home");
      assert.equal(said?.id, "check.refused");
      const named = yield* nextFirstCheck;
      assert.deepEqual(named, { account: "home", service: suite });
      yield* checkFirst(named);
      const after = yield* findAccount(suite, "home");
      assert.equal(after.last_error, undefined);
    })
  );
});

test("of two codes for one new account confirmed at the same moment, both are connected", async () => {
  // The first to write the account waits there until the other knows whose code it has, and then
  // for as long as the other gets on.
  const both = Deferred.makeUnsafe<null>();
  let held = false;
  const intercept: Intercept = (asked, proceed) => {
    if (
      held ||
      asked.functionId !== stateSwap.id ||
      !JSON.stringify(asked.payload).includes('"scope":"connect.accounts"')
    ) {
      return proceed;
    }
    held = true;
    return Deferred.await(both).pipe(
      Effect.andThen(
        Effect.promise(async () => {
          await setImmediate();
        }).pipe(Effect.repeat({ times: 50 }))
      ),
      Effect.andThen(proceed)
    );
  };
  await pin(
    ({ plex, stand }) =>
      Effect.gen(function* atOnce() {
        const { own, row } = yield* twoCodes(plex.id);
        stand.confirmed = true;
        yield* waitFor(
          "both to know whose code it is",
          Effect.sync(
            () =>
              stand.seen.filter(({ what }) => what === "GET /api/v2/user")
                .length === 2
          ),
          { within: "10 seconds" }
        );
        yield* Deferred.succeed(both, null);
        for (const attempt of [row, own]) {
          const { state } = yield* ended(attempt);
          assert.equal(state, "done");
        }
        assert.ok(held);
      }),
    intercept
  );
});

test("of two codes for one new account, the later confirmed by someone else fails and changes nothing", async () => {
  await pin(({ plex, stand }) =>
    Effect.gen(function* someoneElse() {
      const { own, row } = yield* twoCodes(plex.id);
      stand.confirmedOne.add(1);
      yield* ended(own);
      const before = yield* accountsOf(suiteOf(plex));
      assert.equal(before.length, 1);
      stand.person = { username: "another", uuid: "plex-person-2" };
      stand.confirmedOne.add(0);
      const late = yield* ended(row);
      assert.ok(late.state === "failed");
      assert.equal(late.reason.key, "sign-in.account-changed");
      assert.deepEqual(yield* accountsOf(suiteOf(plex)), before);
    })
  );
});

test("Plex's tab that comes back before connect has the answer closes, or goes to its console", async () => {
  await pin(({ plex }) =>
    Effect.gen(function* early() {
      const { attempt } = yield* codeSignInLive.handler({
        account: "home",
        console: OTHER,
        service: plex.id,
      });
      const closed = yield* back(attempt).pipe(Effect.provide(openPage));
      assert.match(closed.body, /window\.close\(\)/u);
      const gone = yield* back(attempt);
      assert.equal(
        gone.headers.location,
        `${OTHER}#/connect-accounts/${plex.id}/${attempt}`
      );
      const status = yield* accountAttemptLive.handler({ attempt });
      assert.equal(status.state, "waiting");
    })
  );
});

test("a console that is not listed is never where the tab goes", async () => {
  await pin(({ plex }) =>
    Effect.gen(function* unlisted() {
      const { attempt } = yield* codeSignInLive.handler({
        account: "home",
        console: "https://evil.example.com/",
        service: plex.id,
      });
      const page = yield* back(attempt);
      assert.equal(page.headers.location, `${MAIN}#/connect-accounts`);
    })
  );
});

test("an account that is saved is connected, though its default could not be kept", async () => {
  await pin(
    ({ plex, stand }) =>
      Effect.gen(function* noDefault() {
        const { attempt } = yield* codeSignInLive.handler({
          account: "home",
          service: plex.id,
        });
        stand.confirmed = true;
        const status = yield* ended(attempt);
        assert.equal(status.state, "done", JSON.stringify(status));
      }),
    ({ payload }, proceed) =>
      inScope("connect.defaults")(payload)
        ? Effect.die(new Error("state is away"))
        : proceed
  );
});

test("a save that crashed is logged by its kind, never by what the failure said", async () => {
  const stand = await startPinStandIn();
  const logged: string[] = [];
  const away = { yes: false };
  const { close, run } = open(
    makeWorld(
      {
        onLog: (_level, message) => {
          logged.push(message);
        },
      },
      ({ payload }, proceed) =>
        away.yes && inScope("connect.accounts")(payload)
          ? Effect.die(
              new CallFailed({
                code: "TIMEOUT",
                functionId: "state::get",
                message: "planted-words",
              })
            )
          : proceed
    )
  );
  onTestFinished(async () => {
    await close();
    await stand.close();
  });
  const plex = describePin(stand.url);
  const exit = await run(
    Effect.gen(function* crashes() {
      yield* services.set(plex.id, plex);
      const { attempt } = yield* codeSignInLive.handler({
        account: "home",
        service: plex.id,
      });
      away.yes = true;
      stand.confirmed = true;
      const status = yield* ended(attempt);
      assert.ok(status.state === "failed", JSON.stringify(status));
      assert.equal(status.reason.key, "pin-sign-in.not-saved");
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const log = logged.join("\n");
  assert.match(log, /crashed while it was saved: CallFailed \(TIMEOUT\)/u);
  assert.doesNotMatch(log, /planted-words/u);
});

test("Audible's row gets Amazon's code and page to enter it at, and connects", async () => {
  const { run, service, stand } = await setUpAmazon({ consoles });
  stand.pending = 1;
  const exit = await run(
    Effect.gen(function* amazon() {
      yield* listServicesLive.handler({});
      yield* services.set(service.id, service).pipe(as(OWNER));
      const started = yield* codeSignInLive.handler({
        account: "us",
        service: SERVICE,
      });
      assert.equal(started.code, PUBLIC_CODE);
      assert.equal(started.use, "enter");
      assert.match(started.link, /^https:\/\/www\..*\/a\/code$/u);
      yield* settled(started.attempt);
      const status = yield* accountAttemptLive.handler({
        attempt: started.attempt,
      });
      assert.equal(status.state, "done", JSON.stringify(status));
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a sign-in approved in time is saved whole, and its result kept, however long that takes", async () => {
  await pin(() =>
    Effect.gen(function* slow() {
      const attempts = yield* Attempts;
      const progress = yield* attempts.start("plex", 60_000, undefined, {
        timeout: say("sign-in.expired"),
      });
      const attempt = { expiresAt: 60_000, progress };
      const saving = yield* whileSaving(
        attempt,
        Effect.sleep("5 minutes").pipe(Effect.andThen(progress.done("home")))
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("2 minutes");
      const during = yield* attempts.read(progress.id);
      assert.equal(during.state, "waiting");
      // Kept while it saves, for whoever reads it by its id.
      assert.equal(attempt.expiresAt, Number.POSITIVE_INFINITY);
      yield* TestClock.adjust("3 minutes");
      yield* Fiber.join(saving);
      assert.equal((yield* attempts.read(progress.id)).state, "done");
      assert.equal(attempt.expiresAt, 15 * 60_000);
    }).pipe(Effect.provide(TestClock.layer()))
  );
});

test("a page that had read the code as run out does not count as open once the sign-in is approved", async () => {
  await pin(() =>
    Effect.gen(function* outweighed() {
      const attempts = yield* Attempts;
      const progress = yield* attempts.start("plex", 60_000, undefined, {
        timeout: say("sign-in.expired"),
      });
      yield* TestClock.adjust("61 seconds");
      assert.equal((yield* attempts.read(progress.id)).state, "failed");
      yield* progress.approved;
      yield* progress.done("home");
      const followed = yield* attempts
        .followed(progress.id, Effect.void)
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("3 seconds");
      assert.equal(yield* Fiber.join(followed), false);
    }).pipe(Effect.provide(TestClock.layer()))
  );
});

/** Holds the account's write back until `release`: a save that takes its time. */
const slowSave = () => {
  const saving = Effect.runSync(Deferred.make<true>());
  const release = Effect.runSync(Deferred.make<true>());
  const intercept: Intercept = ({ functionId, payload }, proceed) =>
    functionId === stateSwap.id && inScope("connect.accounts")(payload)
      ? Deferred.succeed(saving, true).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.andThen(proceed)
        )
      : proceed;
  /** The code has long run out when the save ends: the row waited, and says connected. */
  const outlasts = (attempt: string) =>
    Effect.gen(function* outlasting() {
      yield* Deferred.await(saving);
      yield* TestClock.adjust("20 minutes");
      const during = yield* accountAttemptLive.handler({ attempt });
      assert.equal(during.state, "waiting", JSON.stringify(during));
      yield* Deferred.succeed(release, true);
      let status = yield* accountAttemptLive.handler({ attempt });
      while (status.state === "waiting") {
        yield* Effect.yieldNow;
        status = yield* accountAttemptLive.handler({ attempt });
      }
      assert.equal(status.state, "done", JSON.stringify(status));
    });
  return { intercept, outlasts };
};

test("Plex's account confirmed in time is saved though its save outlasts the code", async () => {
  const { intercept, outlasts } = slowSave();
  const stand = await startPinStandIn();
  const world = makeWorld({ consoles }, intercept);
  onTestFinished(stand.close);
  const plex = describePin(stand.url);
  await Effect.runPromise(
    Effect.gen(function* late() {
      yield* services.set(plex.id, plex);
      const { attempt } = yield* codeSignInLive.handler({
        account: "home",
        service: plex.id,
      });
      stand.confirmed = true;
      yield* TestClock.adjust("1 second");
      yield* outlasts(attempt);
    }).pipe(
      Effect.provide(world.layer.pipe(Layer.provideMerge(TestClock.layer())))
    )
  );
});

/** An Amazon sign-in started on Audible's row, its code entered at the first ask. */
const audible = async (
  intercept: Intercept,
  then: (attempt: string) => Effect.Effect<void, unknown, InWorld>
) => {
  const { run, service, stand } = await setUpAmazon({ consoles }, intercept);
  stand.pending = 0;
  const exit = await run(
    Effect.gen(function* entered() {
      yield* services.set(service.id, service);
      const { attempt } = yield* codeSignInLive.handler({
        account: "us",
        service: SERVICE,
      });
      yield* TestClock.adjust(`${POLL_SECONDS} seconds`);
      yield* then(attempt);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
};

test("Audible's account confirmed in time is saved though its save outlasts the code", async () => {
  const { intercept, outlasts } = slowSave();
  await audible(intercept, outlasts);
});

test("Audible's account that is saved is connected, though its default could not be kept", async () => {
  await audible(
    ({ payload }, proceed) =>
      inScope("connect.defaults")(payload)
        ? Effect.die(new Error("state is away"))
        : proceed,
    (attempt) =>
      Effect.gen(function* noDefault() {
        yield* settled(attempt);
        const status = yield* accountAttemptLive.handler({ attempt });
        assert.equal(status.state, "done", JSON.stringify(status));
      })
  );
});
