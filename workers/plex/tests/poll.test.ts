// When the follower looks, on Effect's TestClock: nothing at all without a connected Plex server
// account, then every poll_seconds once connect says one was linked, backing off while the server
// does not answer, and nothing again once it is removed. No engine, no connect, no Plex.
import assert from "node:assert/strict";

import {
  getAccount,
  listAccounts,
  request as connectRequest,
  ServiceUnavailable,
} from "connect/contracts";
import type { Account } from "connect/contracts";
import { Effect, Layer, Logger } from "effect";
import { TestClock } from "effect/testing";
import { call, CallFailed, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { checkPlays, onAccountChanged } from "../src/contracts.ts";
import { makeFollower } from "../src/follow.ts";
import { makePolling } from "../src/poll.ts";
import { settings } from "../src/settings.ts";
import { HOME } from "./servers.ts";

const POLL_SECONDS = 30;
// Every time a look is due at is a multiple of this.
const STEP_SECONDS = 30;

const home: Account = {
  account: "home",
  connected_at: "2026-01-01T00:00:00.000Z",
  default: true,
  identity: { id: "1", name: "someone" },
  labels: [],
  scopes: [],
  service: "plex",
  services: ["plex"],
  sign_in_url: "http://127.0.0.1:3111/connect/start?service=plex",
  status: "connected",
};

/** Lets the forked loop and its calls run, without moving the clock. */
const settle = Effect.yieldNow.pipe(Effect.repeat({ times: 49 }));

/** What connect says when an account of the server's changes. */
const fire = (status: string) =>
  call(onAccountChanged, {
    input: { account: "home", service: "plex", status },
  }).pipe(Effect.orDie);

/** The follower on a test worker: what it calls, when it looks, and every line it logs. */
const follower = () => {
  const accounts: Account[] = [];
  // Whether connect and the person's server answer; neither does until a test says so.
  const up = { connect: true, server: false };
  const called: string[] = [];
  const looks: number[] = [];
  const logged: { readonly level: string; readonly message: string }[] = [];
  let now = 0;

  const { checkLive } = makeFollower();
  const { accountChangedLive, polling } = makePolling();
  const standIns = serve(
    implement(listAccounts, () =>
      Effect.sync(() => ({ accounts: [...accounts] }))
    ),
    implement(getAccount, () => Effect.succeed(home)),
    // plex.tv lists one server; a server that answers has nothing playing and no history.
    implement(connectRequest, (input) =>
      up.server
        ? Effect.succeed({
            account: "home",
            body: input.target === undefined ? [HOME] : { MediaContainer: {} },
            content_type: "application/json",
            headers: {},
            labels: [],
            status: 200,
          })
        : Effect.fail(
            new ServiceUnavailable({ reason: "no answer", service: "plex" })
          )
    )
  );
  const capture = Logger.layer([
    Logger.make(({ logLevel, message }) => {
      logged.push({ level: logLevel, message: String(message) });
    }),
  ]);
  const live = polling.pipe(
    Layer.provideMerge(serve(checkLive, accountChangedLive)),
    Layer.provideMerge(standIns),
    Layer.provide(
      settings.of({
        account: "",
        catch_up_hours: 24,
        poll_seconds: POLL_SECONDS,
        server: "",
        users: [],
      })
    ),
    Layer.provideMerge(
      testLayer({
        intercept: (made, proceed) => {
          // serve's own look at what the engine registered asks nobody.
          if (!made.functionId.startsWith("engine::")) {
            called.push(made.functionId);
          }
          if (made.functionId === checkPlays.id) {
            looks.push(now);
          }
          if (made.functionId === listAccounts.id && !up.connect) {
            return Effect.fail(
              new CallFailed({
                code: "function_not_found",
                functionId: made.functionId,
                message: "connect is not running",
              })
            );
          }
          return proceed;
        },
      })
    ),
    Layer.provideMerge(capture),
    Layer.provideMerge(TestClock.layer())
  );

  /** Moves the clock `seconds` forward, a step at a time, letting each due timer run. */
  const pass = (seconds: number) =>
    Effect.gen(function* passing() {
      for (let moved = 0; moved < seconds; moved += STEP_SECONDS) {
        now += STEP_SECONDS;
        yield* TestClock.adjust(`${STEP_SECONDS} seconds`);
        yield* settle;
      }
    });
  const run = async (
    effect: Effect.Effect<void, never, IIIWorker | TestClock.TestClock>
  ) => {
    await Effect.runPromise(
      Effect.gen(function* within() {
        yield* settle;
        yield* effect;
      }).pipe(Effect.provide(live))
    );
  };
  return { accounts, called, logged, looks, pass, run, up };
};

/** The lines logged at `level`. */
const said = (
  logged: readonly { readonly level: string; readonly message: string }[],
  level: string
) => logged.flatMap((line) => (line.level === level ? [line.message] : []));

test("with no Plex server account connected, the follower asks the server nothing and logs nothing over many intervals", async () => {
  const { called, logged, pass, run } = follower();
  await run(pass(POLL_SECONDS * 10));
  // connect is asked once at start whether an account is connected; nothing after.
  assert.deepEqual(called, [listAccounts.id]);
  assert.deepEqual(logged, []);
});

test("a linked account starts following with one info line, a server that does not answer is looked at less often up to 30 minutes, and removing it stops the looks", async () => {
  const { accounts, logged, looks, pass, run } = follower();
  await run(
    Effect.gen(function* linked() {
      yield* pass(POLL_SECONDS * 3);
      accounts.push(home);
      const answer = yield* fire("connected");
      assert.deepEqual(answer, { following: true });
      yield* settle;
      // Doubling from 30 seconds: 60, 120, 240, 480, 960, then 1920 held to 1800, and 1800.
      yield* pass(60 + 120 + 240 + 480 + 960 + 1800 + 1800);
      accounts.length = 0;
      const after = yield* fire("removed");
      assert.deepEqual(after, { following: false });
      yield* pass(3600);
    })
  );
  const start = POLL_SECONDS * 3;
  assert.deepEqual(
    looks.map((at) => at - start),
    [0, 60, 180, 420, 900, 1860, 3660, 5460]
  );
  assert.deepEqual(said(logged, "Info"), [
    `following plays on the Plex server every ${POLL_SECONDS} seconds`,
  ]);
  // Eight looks failed the same way: said once.
  assert.deepEqual(said(logged, "Warn"), [
    "checking the Plex server failed: plex could not be reached, and the saved sign-in was kept: no answer",
  ]);
});

test("a server that answers again is said once, and failing again is said again", async () => {
  const { accounts, logged, pass, run, up } = follower();
  await run(
    Effect.gen(function* recovering() {
      accounts.push(home);
      yield* fire("connected");
      yield* settle;
      // Looks at 0, 60 and 180 fail; the one at 420 finds the server back.
      yield* pass(180);
      up.server = true;
      yield* pass(240 + POLL_SECONDS * 3);
      up.server = false;
      yield* pass(POLL_SECONDS * 3);
    })
  );
  assert.deepEqual(said(logged, "Info"), [
    `following plays on the Plex server every ${POLL_SECONDS} seconds`,
    "checking the Plex server works again",
  ]);
  assert.equal(said(logged, "Warn").length, 2);
});

test("connect not answering at start is said once over every retry, and once when it answers", async () => {
  const { logged, pass, run, up } = follower();
  up.connect = false;
  await run(
    Effect.gen(function* connectAway() {
      // Retries at 2, 4, 8, 16, 32 and 64 seconds, then 128: all fail the same way.
      yield* pass(240);
      up.connect = true;
      yield* pass(300);
    })
  );
  assert.deepEqual(said(logged, "Warn"), [
    "asking connect for the Plex account failed: connect is not running",
  ]);
  assert.deepEqual(said(logged, "Info"), [
    "asking connect for the Plex account works again",
  ]);
});
