// A restart of connect, or of the engine, while the person is at the provider's page: their answer
// still finishes the sign-in, once. A restart here is the same world opened again: its state and its
// token store stay, everything connect held in memory is gone.
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { Clock, Effect, Exit, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { implement, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { accountsOf, services } from "../src/accounts.ts";
import { accountAttemptLive } from "../src/attempts.ts";
import { consolesFrom } from "../src/consoles.ts";
import { attemptEnded } from "../src/contracts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { addClientLive } from "../src/oauth-client-functions.ts";
import { callbackPageLive } from "../src/routes.ts";
import { signInTabLive } from "../src/sign-in-tab.ts";
import { landed } from "./attempt-checks.ts";
import { makeWorld, open } from "./harness.ts";
import type { World } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
provider.person = { email: "ada@example.com", id: "u-1" };

const CONSOLE = "https://console.example.com";
const { consoles } = consolesFrom(CONSOLE);

const part = (id: string, suite: string): OAuthService => ({
  ...provider.service,
  auth: {
    ...provider.service.auth,
    client: { type: "operator" },
    scopes: [id],
  },
  id,
  name: id,
  suite: { id: suite, name: suite },
});
const mail = part("mail", "google");
const sleep = part("sleep", "google-health");

/** No page is open to ask how a sign-in ended. */
const noPage = serve(implement(attemptEnded, Effect.succeed));

/** Runs `what` in the world as connect started anew, `later` after now, and stops connect again. */
const from =
  (world: World) =>
  async <A, E>(
    what: Effect.Effect<A, E, Layer.Success<World["layer"]>>,
    later = 0
  ) => {
    const { close, run } = open(world);
    const exit = await run(
      Effect.gen(function* started() {
        const now = yield* Clock.currentTimeMillis;
        return yield* Effect.gen(function* at() {
          yield* TestClock.setTime(now + later);
          return yield* what;
        }).pipe(Effect.provide(Layer.provideMerge(noPage, TestClock.layer())));
      })
    );
    await close();
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };

/** Whoever runs the engine sets Google's app up, once. */
const setUp = Effect.gen(function* setUp() {
  yield* services.set(mail.id, mail);
  yield* services.set(sleep.id, sleep);
  yield* addClientLive.handler({
    client_id: "the-app",
    name: "The app",
    suite: "google",
  });
});

/** Presses Connect on the page for mail and what else is named: the provider's first page. */
const press = (also: readonly string[] = []) =>
  Effect.gen(function* pressed() {
    const input = { service: mail.id, services: [mail.id, ...also] };
    const review = yield* signInTabLive.handler(input);
    assert.ok("confirm" in review);
    const started = yield* signInTabLive.handler({
      ...input,
      confirm: review.confirm,
      console: CONSOLE,
    });
    assert.ok("url" in started);
    return started;
  });

const answer = (url: string) => {
  const sent = provider.consent(url);
  return {
    send: callbackPageLive.handler({ headers: {}, query_params: sent }),
    sent,
  };
};

/** What the person's browser ends at, once no page asked how it ended. */
const ends = (
  send: typeof callbackPageLive.handler extends (...input: never) => infer A
    ? A
    : never
) =>
  Effect.gen(function* follows() {
    const following = yield* send.pipe(
      Effect.flatMap(landed),
      Effect.forkChild
    );
    // The provider answers in real time, and only then does the wait for a page begin.
    while (following.pollUnsafe() === undefined) {
      yield* TestClock.adjust("100 millis");
      yield* Effect.promise(async () => {
        await setImmediate();
      });
    }
    return yield* Fiber.join(following);
  });

const connected = Effect.map(accountsOf(), (all) =>
  all.map((record) => `${record.service}/${record.account} ${record.status}`)
);

test("an answer that comes after a restart connects the account, and the tab goes back to its console", async () => {
  const after = from(makeWorld({ consoles }));
  const { attempt, url } = await after(Effect.andThen(setUp, press()));
  const back = await after(
    Effect.gen(function* finishes() {
      const page = yield* ends(answer(url).send);
      assert.deepEqual(yield* connected, ["google/main connected"]);
      assert.equal(
        (yield* accountAttemptLive.handler({ attempt })).state,
        "done"
      );
      return page;
    }),
    180_000
  );
  assert.equal(
    back.headers.location,
    `${CONSOLE}/#/connect-accounts/${mail.id}/${attempt}`
  );
});

test("a page that stayed open goes on asking how it stands: waiting, then ran out", async () => {
  const world = makeWorld({ consoles });
  const after = from(world);
  const { attempt, url } = await after(Effect.andThen(setUp, press()));
  const status = accountAttemptLive.handler({ attempt });
  assert.deepEqual(await after(status, 60_000), {
    service: mail.id,
    state: "waiting",
  });
  const late = await after(status, 11 * 60_000);
  assert.ok(late.state === "failed");
  assert.equal(late.reason.key, "sign-in.expired");
  // Used up, it is not said to wait any more.
  await after(answer(url).send);
  const gone = { service: "", state: "gone" };
  assert.deepEqual(await after(status), gone);
  assert.deepEqual(
    await after(accountAttemptLive.handler({ attempt: "unknown" })),
    gone
  );
});

test("a sign-in is used once: its answer again after another restart changes nothing", async () => {
  const world = makeWorld({ consoles });
  const after = from(world);
  const { url } = await after(Effect.andThen(setUp, press()));
  const { send } = answer(url);
  await after(send);
  assert.deepEqual(world.records("connect.sign-ins"), []);
  const asked = provider.tokenRequests;
  const page = await after(send.pipe(Effect.flatMap(landed)));
  assert.match(page.body, /took too long or was already finished/u);
  assert.equal(provider.tokenRequests, asked);
});

test("two answers at once after a restart finish it once", async () => {
  const after = from(makeWorld());
  const { url } = await after(Effect.andThen(setUp, press()));
  const { send } = answer(url);
  const asked = provider.tokenRequests;
  await after(Effect.all([send, send], { concurrency: "unbounded" }));
  assert.equal(provider.tokenRequests, asked + 1);
  assert.deepEqual(await after(connected), ["google/main connected"]);
});

test("a press goes on to its next page after a restart between two, for the same person", async () => {
  const after = from(makeWorld({ consoles }));
  const { attempt, url } = await after(
    Effect.andThen(setUp, press([sleep.id]))
  );
  const step = await after(answer(url).send.pipe(Effect.flatMap(landed)));
  const next = step.headers.refresh?.split("; url=")[1] ?? "";
  assert.equal(new URL(next).searchParams.get("scope"), "sleep");
  const page = await after(ends(answer(next).send));
  assert.equal(
    page.headers.location,
    `${CONSOLE}/#/connect-accounts/${mail.id}/${attempt}`
  );
  const accounts = await after(connected);
  assert.deepEqual(accounts.toSorted(), [
    "google-health/main connected",
    "google/main connected",
  ]);
});

test("one that ran out says so and is one press from starting again", async () => {
  const world = makeWorld({ consoles });
  const after = from(world);
  const { attempt, url } = await after(Effect.andThen(setUp, press()));
  const { send } = answer(url);
  // Its console is known: the row there says that it ran out.
  const page = await after(
    Effect.gen(function* tooLate() {
      const shown = yield* ends(send);
      const status = yield* accountAttemptLive.handler({ attempt });
      assert.ok(status.state === "failed");
      assert.equal(status.reason.key, "sign-in.expired");
      return shown;
    }),
    11 * 60_000
  );
  assert.equal(
    page.headers.location,
    `${CONSOLE}/#/connect-accounts/${mail.id}/${attempt}`
  );
  assert.deepEqual(await after(connected), []);
  // Not known any more: connect's own page has the button.
  const own = await after(send.pipe(Effect.flatMap(landed)));
  assert.ok(
    own.body.includes(
      `<a class="button" href="${CONSOLE}/#/connect-accounts">Try again</a>`
    ),
    own.body
  );
});

test("what is kept tells nobody who reads it the sign-in, and goes when nobody comes back", async () => {
  const world = makeWorld();
  const after = from(world);
  const { attempt, url } = await after(Effect.andThen(setUp, press()));
  const kept = JSON.stringify(world.records("connect.sign-ins"));
  const state = new URL(url).searchParams.get("state") ?? "";
  assert.ok(state.length > 20);
  for (const secret of [state, attempt, "verifier", "the-app", "google"]) {
    assert.ok(!kept.includes(secret), secret);
  }
  await after(press(), 2 * 60 * 60_000);
  assert.equal(world.records("connect.sign-ins").length, 1);
});

test("a state worker that keeps nothing costs only the restart", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* finishes() {
      yield* setUp;
      const { url } = yield* press();
      world.lose("connect.sign-ins");
      yield* answer(url).send;
      return yield* connected;
    })
  );
  assert.deepEqual(exit, Exit.succeed(["google/main connected"]));
});
