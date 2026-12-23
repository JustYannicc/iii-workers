// When a sign-in stops for good, and what the person is told of it: the days that count, a refresh
// token kept from resting too long, and one message per round that reaches them once.
import assert from "node:assert/strict";

import { Effect, Exit, Layer } from "effect";
import { TestClock } from "effect/testing";
import { implement, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { findAccount, needsSignIn, services } from "../src/accounts.ts";
import { notifyPerson } from "../src/callees.ts";
import { checkAll } from "../src/check.ts";
import type { OAuthService } from "../src/contracts.ts";
import { accountEnds, refreshEnd, stepEnds } from "../src/ends.ts";
import {
  removeAccountLive,
  renameAccountLive,
  requestLive,
} from "../src/functions.ts";
import { aboutNow, lineFor, tellPerson } from "../src/notices.ts";
import { NowhereToTell } from "../src/nowhere-to-tell.ts";
import { say } from "../src/said.ts";
import { accountsIncludingSteps } from "../src/steps-accounts.ts";
import { connect, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const DAY = 86_400_000;
const START = Date.parse("2026-12-01T00:00:00.000Z");
const day = (days: number) => new Date(START + days * DAY).toISOString();
const since = {
  began_at: day(0),
  connected_at: day(-300),
  status: "connected",
} as const;

const halfYear = (days: number) =>
  accountEnds(since, [{ lasts: { days: 180 } }], START + days * DAY);

test("a sign-in that lasts 180 days is told of in its last 14, counted from the sign-in", () => {
  assert.deepEqual(halfYear(165), { at: day(180), latest: false, soon: false });
  assert.deepEqual(halfYear(166), { at: day(180), latest: false, soon: true });
  // It still works past the day, so the day was wrong and says nothing.
  assert.equal(halfYear(181), undefined);
});

test("a short sign-in is told of in its last quarter, not from the first day", () => {
  const said = { ...since, refresh_ends_at: day(7) };
  assert.equal(accountEnds(said, [], START + 5 * DAY)?.soon, false);
  assert.equal(accountEnds(said, [], START + 5.5 * DAY)?.soon, true);
});

test("of several ends the earliest still to come counts", () => {
  const lasts = { at_most: true, days: 90, until: "2027-02-28" } as const;
  const at = accountEnds(since, [{ lasts }], START);
  assert.equal(at?.at, "2027-02-28T00:00:00.000Z");
  assert.equal(at.latest, true);
});

test("nothing ends that no one gives an end, nor an account already signed out", () => {
  assert.equal(accountEnds(since, [{}], START), undefined);
  assert.equal(
    accountEnds(
      { ...since, status: "needs_sign_in" },
      [{ lasts: { days: 1 } }],
      START
    ),
    undefined
  );
});

test("a linked phone that stays away ends unless its app is opened", () => {
  const away = { connected_at: day(0), ends_at: day(14), status: "connected" };
  assert.deepEqual(
    stepEnds({ ...away, status: "connected" }, START + 12 * DAY),
    { at: day(14), latest: false, open_app: true, soon: true }
  );
});

test("each line says what stops, when, and what keeps it", () => {
  const row = { service: "x", status: "connected" } as const;
  const ends = { at: day(14), latest: false, soon: true };
  assert.equal(
    lineFor({ ...row, display_name: "ada", ends }, "Spotify"),
    "Spotify (ada) ends on 15 December. Renew it before then."
  );
  assert.equal(
    lineFor({ ...row, ends: { ...ends, latest: true } }, "npm"),
    "npm ends by 15 December. Renew it before then."
  );
  assert.equal(
    lineFor({ ...row, ends: { ...ends, open_app: true } }, "WhatsApp"),
    "WhatsApp stops around 15 December. Open WhatsApp on your phone to keep it."
  );
  assert.equal(
    lineFor(
      {
        because: { key: "k", text: "npm refused the key." },
        service: "x",
        status: "needs_sign_in",
      },
      "npm"
    ),
    "npm needs you. npm refused the key."
  );
});

test("someone told two weeks ahead is told once more on the last day", () => {
  const ends = { at: day(14), latest: false, soon: true };
  const row = { ends, service: "x", status: "connected" } as const;
  const before = { about: "ends", seen_at: START, told_at: START } as const;
  assert.equal(aboutNow(row, before, START + 12 * DAY), "ends");
  assert.equal(aboutNow(row, before, START + 13.5 * DAY), "last_day");
  assert.equal(aboutNow(row, undefined, START + 13.5 * DAY), "ends");
});

const provider = await startProvider();
const named = (id: string, name: string): OAuthService => ({
  ...provider.service,
  id,
  name,
});
const music = { ...named("music", "Music"), lasts: { days: 180 } };
const desk = named("desk", "Desk");

/** Whether the message arrives, has nowhere to go, or arrives while its answer is lost. */
interface Reach {
  answer: "sent" | "nowhere" | "lost";
}

/** A world whose notify worker keeps what it was asked to say, or cannot be reached. */
const told = () => {
  const said: { title: string; body: string }[] = [];
  const reach: Reach = { answer: "sent" };
  const notify = serve(
    implement(notifyPerson, ({ body, title }) =>
      Effect.gen(function* telling() {
        if (reach.answer === "nowhere") {
          return yield* new NowhereToTell();
        }
        said.push({ body, title });
        // It arrived, and the answer that says so did not.
        return reach.answer === "lost"
          ? yield* Effect.die(new Error("the answer was lost"))
          : {};
      })
    )
  );
  const world = makeWorld();
  const { close, run } = open(world);
  onTestFinished(close);
  const look = tellPerson((id) => (id === "music" ? "Music" : "Desk")).pipe(
    Effect.provide(Layer.fresh(notify))
  );
  return { look, reach, run, said, world };
};

test("the person is told once, in one message, and again only after it worked", async () => {
  const { look, reach, run, said } = told();
  const exit = await run(
    Effect.gen(function* telling() {
      yield* TestClock.setTime(START);
      yield* services.set(music.id, music);
      yield* services.set(desk.id, desk);
      yield* connect(provider, "main", music);
      yield* connect(provider, "work", desk);
      assert.equal(yield* look, 0);

      yield* TestClock.adjust("170 days");
      const record = yield* findAccount(desk.id, "work");
      yield* needsSignIn(record, "Desk", say("credentials.stopped-working"));
      // Signed out only this moment: it may come back by itself, so only the end is told.
      assert.equal(yield* look, 1);
      assert.match(said[0]?.body ?? "", /^Music \([^)]+\) ends on 30 May\./u);

      yield* TestClock.adjust("10 minutes");
      // What could not be sent is not taken as told.
      reach.answer = "nowhere";
      assert.equal(yield* look, 0);
      reach.answer = "sent";
      assert.equal(yield* look, 1);
      assert.match(
        said[1]?.body ?? "",
        /^Desk \([^)]+\) needs you\. The saved sign-in stopped working\./u
      );
      yield* TestClock.adjust("1 day");
      assert.equal(yield* look, 0);

      // Back, and gone again the same week: known already. A week on it is news again.
      yield* connect(provider, "work", desk);
      assert.equal(yield* look, 0);
      const soon = yield* findAccount(desk.id, "work");
      yield* needsSignIn(soon, "Desk", say("credentials.stopped-working"));
      yield* TestClock.adjust("1 day");
      assert.equal(yield* look, 0);
      yield* connect(provider, "work", desk);
      yield* look;
      yield* TestClock.adjust("6 days");
      assert.equal(yield* look, 0);
      const again = yield* findAccount(desk.id, "work");
      yield* needsSignIn(again, "Desk", say("credentials.stopped-working"));
      yield* look;
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 1);
      assert.equal(said.length, 3);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("signing in again starts the days anew, and a renewal does not", async () => {
  const { run } = told();
  const exit = await run(
    Effect.gen(function* counting() {
      yield* TestClock.setTime(START);
      yield* services.set(music.id, music);
      yield* connect(provider, "main", music);
      yield* TestClock.adjust("30 days");
      yield* checkAll(true);
      const [renewed] = yield* accountsIncludingSteps("music");
      assert.equal(renewed?.ends?.at, day(180));
      yield* connect(provider, "main", music);
      const [anew] = yield* accountsIncludingSteps("music");
      assert.equal(anew?.ends?.at, day(210));
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a refresh token never rests longer than a week, whatever the access token's life", async () => {
  const { run } = told();
  provider.lifetime = 60 * 86_400;
  onTestFinished(() => {
    provider.lifetime = 3600;
  });
  const exit = await run(
    Effect.gen(function* resting() {
      yield* TestClock.setTime(START);
      yield* services.set(desk.id, desk);
      yield* connect(provider, "main", desk);
      const before = provider.refreshRequests;
      yield* TestClock.adjust("6 days");
      yield* checkAll(true);
      assert.equal(provider.refreshRequests, before);
      yield* TestClock.adjust("2 days");
      yield* checkAll(true);
      assert.equal(provider.refreshRequests, before + 1);
      yield* TestClock.adjust("1 day");
      yield* checkAll(true);
      assert.equal(provider.refreshRequests, before + 1);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a refresh token whose every renewal starts its life anew has no end", () => {
  const first = refreshEnd({}, START + 7 * DAY, false);
  assert.deepEqual(first, { refresh_ends_at: day(7) });
  const rolled = refreshEnd(first, START + 8 * DAY, false);
  assert.deepEqual(rolled, { refresh_rolls: true });
  assert.deepEqual(refreshEnd(rolled, START + 9 * DAY, false), rolled);
  // One that counts down to the same day keeps it, give or take the seconds of an answer.
  assert.deepEqual(refreshEnd(first, START + 7 * DAY + 2000, true), {
    refresh_ends_at: new Date(START + 7 * DAY + 2000).toISOString(),
  });
  // Kept without a word of its life, or replaced by one nothing is said of.
  assert.deepEqual(refreshEnd(first, undefined, true), first);
  assert.deepEqual(refreshEnd(first, undefined, false), {});
});

test("a time that is none ends nothing", () => {
  const odd = { connected_at: day(0), ends_at: "2026-99-99T00:00:00Z" };
  assert.equal(stepEnds({ ...odd, status: "connected" }, START), undefined);
});

const needsYou = (key: string) =>
  aboutNow(
    { because: { key, text: "" }, service: "x", status: "needs_sign_in" },
    undefined,
    START
  );

test("nobody is told of what they were just doing on the page themselves", () => {
  for (const key of [
    "functions.not-removed",
    "steps.sign-out-unanswered",
    "web-accounts.reason.never-signed-in",
    "web-accounts.reason.not-confirmed",
    "web-accounts.reason.sign-in-incomplete",
  ]) {
    assert.equal(needsYou(key), undefined, key);
  }
  assert.equal(needsYou("web-accounts.reason.other"), "signed_out");
  assert.equal(needsYou("steps.report.sign-in-again"), "signed_out");
});

/** Desk connected as work, and signed out long enough to be told of. */
const signedOut = Effect.gen(function* signingOut() {
  yield* TestClock.setTime(START);
  yield* services.set(desk.id, desk);
  yield* connect(provider, "work", desk);
  const record = yield* findAccount(desk.id, "work");
  yield* needsSignIn(record, "Desk", say("credentials.stopped-working"));
});

test("a message whose answer was lost is sent once more a day later, and never again", async () => {
  const { look, reach, run, said } = told();
  reach.answer = "lost";
  const exit = await run(
    Effect.gen(function* losing() {
      yield* signedOut;
      yield* look;
      yield* Effect.repeat(
        TestClock.adjust("10 minutes").pipe(Effect.andThen(look)),
        { times: 12 }
      );
      assert.equal(said.length, 1);
      yield* TestClock.adjust("1 day");
      yield* look;
      assert.equal(said.length, 2);
      yield* TestClock.adjust("3 days");
      yield* look;
      assert.equal(said.length, 2);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("two looks at once send one message", async () => {
  const { look, run, said } = told();
  const exit = await run(
    Effect.gen(function* together() {
      yield* signedOut;
      yield* look;
      yield* TestClock.adjust("10 minutes");
      yield* Effect.all([look, look], { concurrency: 2 });
      assert.equal(said.length, 1);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("what was told follows an account to its new name, and goes with a removed one", async () => {
  const { look, run, said, world } = told();
  const exit = await run(
    Effect.gen(function* renaming() {
      yield* signedOut;
      yield* look;
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 1);
      yield* renameAccountLive.handler({
        account: "work",
        service: desk.id,
        to: "office",
      });
      yield* TestClock.adjust("1 hour");
      assert.equal(yield* look, 0);
      assert.equal(said.length, 1);
      assert.equal(world.records("connect.told").length, 1);
      yield* removeAccountLive.handler({ account: "office", service: desk.id });
      assert.deepEqual(world.records("connect.told"), []);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

/** Desk with a thirty-day access token, checked on the eighth day while renewing breaks. */
const checkedEarly = async (breaks: () => void) => {
  const { run } = told();
  provider.lifetime = 30 * 86_400;
  onTestFinished(() => {
    provider.lifetime = 3600;
    provider.refusesRenewals = false;
    provider.down = false;
  });
  const exit = await run(
    Effect.gen(function* renewingEarly() {
      yield* TestClock.setTime(START);
      yield* services.set(desk.id, desk);
      yield* connect(provider, "main", desk);
      yield* TestClock.adjust("8 days");
      breaks();
      const { checked } = yield* checkAll(true);
      const [row] = yield* accountsIncludingSteps(desk.id);
      const answer = yield* requestLive.handler({
        account: "main",
        method: "GET",
        path: "/api/items",
        service: desk.id,
      });
      return { checked, row, status: answer.status };
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

test("a refused early renewal leaves the account working, and says when it really stops", async () => {
  const { checked, row, status } = await checkedEarly(() => {
    provider.refusesRenewals = true;
  });
  assert.deepEqual(checked, ["desk:main"]);
  assert.equal(row?.status, "connected");
  assert.equal(status, 200);
  assert.equal(row.ends?.at, day(30));
});

test("an early renewal that reaches nobody changes nothing", async () => {
  const { checked, row, status } = await checkedEarly(() => {
    provider.down = true;
  });
  assert.deepEqual(checked, ["desk:main"]);
  assert.equal(row?.status, "connected");
  assert.equal(status, 200);
  assert.equal(row.ends, undefined);
});
