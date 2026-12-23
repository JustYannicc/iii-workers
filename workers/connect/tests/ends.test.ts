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
import { accountEnds, stepEnds } from "../src/ends.ts";
import { aboutNow, lineFor, tellPerson } from "../src/notices.ts";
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
    lineFor({ service: "x", status: "needs_sign_in" }, "ASVZ"),
    "ASVZ is signed out. Sign in again."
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

/** A world whose notify worker keeps what it was asked to say, or cannot be reached. */
const told = () => {
  const said: { title: string; body: string }[] = [];
  const reach = { up: true };
  const notify = serve(
    implement(notifyPerson, ({ body, title }) =>
      reach.up
        ? Effect.sync(() => {
            said.push({ body, title });
            return {};
          })
        : Effect.die(new Error("no way to reach the person"))
    )
  );
  const world = makeWorld();
  const { close, run } = open(world);
  onTestFinished(close);
  const look = tellPerson((id) => (id === "music" ? "Music" : "Desk")).pipe(
    Effect.provide(Layer.fresh(notify))
  );
  return { look, reach, run, said };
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
      reach.up = false;
      assert.equal(yield* look, 0);
      reach.up = true;
      assert.equal(yield* look, 1);
      assert.match(said[1]?.body ?? "", /^Desk \([^)]+\) is signed out\./u);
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
