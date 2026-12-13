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
import { call, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { checkPlays, onAccountChanged } from "../src/contracts.ts";
import { makeFollower } from "../src/follow.ts";
import { makePolling } from "../src/poll.ts";
import { settings } from "../src/settings.ts";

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
  sign_in_url: "http://127.0.0.1:3111/connect",
  status: "connected",
};

/** Lets the forked loop and its calls run, without moving the clock. */
const settle = Effect.yieldNow.pipe(Effect.repeat({ times: 49 }));

/** The follower on a test worker: what it calls, when it looks, and every line it logs. */
/** What connect says when an account of the server's changes. */
const fire = (status: string) =>
  call(onAccountChanged, {
    input: { account: "home", service: "plex", status },
  }).pipe(Effect.orDie);

const follower = () => {
  const accounts: Account[] = [];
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
    // The person's server does not answer.
    implement(connectRequest, () =>
      Effect.fail(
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
  return { accounts, called, logged, looks, pass, run };
};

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
  const infos = logged.filter(({ level }) => level === "Info");
  assert.deepEqual(
    infos.map(({ message }) => message),
    [`following plays on the Plex server every ${POLL_SECONDS} seconds`]
  );
  const warnings = logged.filter(({ level }) => level === "Warn");
  assert.equal(warnings.length, looks.length);
  assert.ok(
    warnings.every(({ message }) =>
      message.startsWith("the Plex server could not be checked")
    )
  );
});
