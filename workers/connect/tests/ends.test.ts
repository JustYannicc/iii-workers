// When a sign-in stops for good, and what the person is told of it: the days that count, a refresh
// token kept from resting too long, and one message per round that reaches them once.
import assert from "node:assert/strict";

import type { Duration } from "effect";
import { Effect, Exit, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { CallFailed, implement, serve } from "iii-effect";
import { queueStatus } from "iii-effect-adapters/device-notice";
import { onTestFinished, test } from "vitest";

import {
  findAccount,
  needsSignIn,
  saveAccount,
  services,
} from "../src/accounts.ts";
import { notifyPerson, withdrawNotice } from "../src/callees.ts";
import { checkAll } from "../src/check.ts";
import { whyNotEndsEarly } from "../src/connecting.ts";
import type { OAuthService } from "../src/contracts.ts";
import { accountEnds, refreshEnd, stepEnds } from "../src/ends.ts";
import {
  removeAccountLive,
  renameAccountLive,
  requestLive,
} from "../src/functions.ts";
import { DISCARDED, Grant } from "../src/grant.ts";
import { suites } from "../src/kit.ts";
import { tellLowLimits } from "../src/limit-notices.ts";
import {
  endNow,
  lineFor,
  signedOutNow,
  tellPerson,
  uncheckedLine,
  uncheckedNow,
} from "../src/notices.ts";
import { NowhereToTell } from "../src/nowhere-to-tell.ts";
import { say } from "../src/said.ts";
import { settings } from "../src/settings.ts";
import { accountsIncludingSteps } from "../src/steps-accounts.ts";
import { tokenName } from "../src/token-store.ts";
import { connect, inScope, makeWorld, open } from "./harness.ts";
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

test("a website sign-in of a few hours is told of at once; one that connect may still renew is not", () => {
  const said = { ...since, refresh_ends_at: day(0.5) };
  const web = { ...said, web_session_at: "secret://web" };
  assert.equal(accountEnds(web, [], START)?.soon, true);
  assert.equal(accountEnds(said, [], START)?.soon, false);
  const weeks = { ...web, refresh_ends_at: day(28) };
  assert.equal(accountEnds(weeks, [], START + 20 * DAY)?.soon, false);
});

test("of several ends the earliest still to come counts", () => {
  const lasts = { at_most: true, days: 90, until: "2027-02-28" } as const;
  const at = accountEnds(since, [{ lasts }], START);
  assert.equal(at?.at, "2027-02-28T00:00:00.000Z");
  assert.equal(at.latest, true);
});

test("a day that ends every token is told once, whenever the token was given", () => {
  const lasts = {
    at_most: true,
    days: 90,
    instead: "From then on it takes another kind.",
    until: "2027-02-28",
  } as const;
  const last = Date.parse(lasts.until);
  const given = (daysBefore: number, now: number) =>
    accountEnds(
      { ...since, began_at: new Date(last - daysBefore * DAY).toISOString() },
      [{ lasts }],
      now
    );
  // One given the day before is told no other way than one given weeks before.
  const soon = given(1, last - DAY / 2);
  assert.deepEqual(soon, {
    at: "2027-02-28T00:00:00.000Z",
    final: true,
    instead: lasts.instead,
    latest: true,
    soon: true,
  });
  assert.equal(given(60, last - 13 * DAY)?.soon, true);
  assert.equal(given(60, last - 15 * DAY)?.soon, false);
  assert.equal(
    lineFor({ ends: soon, service: "npm", status: "connected" }, "npm"),
    "npm ends on 28 February, and so does a new one. From then on it takes another kind."
  );
  // Given anew, it is no news.
  const row = { ends: soon, service: "npm", status: "connected" } as const;
  const told = { at: last, seen_at: last - 14 * DAY, told_at: last - 14 * DAY };
  assert.equal(endNow(row, told, last - 10 * DAY), told);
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
    "Spotify (ada) ends on 15 December. Sign in again before then."
  );
  assert.equal(
    lineFor({ ...row, by_key: true, ends: { ...ends, latest: true } }, "npm"),
    "npm ends by 15 December. Paste a new key before then."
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
  assert.equal(
    lineFor({ ...row, display_name: "Spotify 2", ends }, "Spotify"),
    "Spotify 2 ends on 15 December. Sign in again before then."
  );
});

test("someone told two weeks ahead is told once more on the last day", () => {
  const ends = { at: day(14), latest: false, soon: true };
  const row = { ends, service: "x", status: "connected" } as const;
  const at = START + 14 * DAY;
  const before = { at, seen_at: START, told_at: START };
  assert.equal(endNow(row, before, START + 12 * DAY), before);
  const last = START + 13.5 * DAY;
  assert.deepEqual(endNow(row, before, last), {
    at,
    last_day: true,
    seen_at: last,
  });
  assert.deepEqual(endNow(row, undefined, last), { at, seen_at: last });
  // A new sign-in that ends on another day is told of anew.
  const later = { ...before, at: START };
  assert.deepEqual(endNow(row, later, last), { at, seen_at: last });
});

const provider = await startProvider();
const named = (id: string, name: string): OAuthService => ({
  ...provider.service,
  id,
  name,
});
const music = { ...named("music", "Music"), lasts: { days: 180 } };
const desk = named("desk", "Desk");

/** Whether the message arrives, surely does not, or arrives while its answer is lost. */
interface Reach {
  answer:
    | "sent"
    | "nowhere"
    | "refused"
    | "not_yet"
    | "not_begun"
    | "too_fast"
    | "no_messages"
    | "lost"
    | "lost_deeper"
    | "unknown"
    | "unwritten"
    | "pending"
    | "expired";
  /** Runs while a notice is on its way. */
  onTold: () => Effect.Effect<unknown>;
  /** notify is away when a notice is taken back. */
  keepsNotices: boolean;
  /** Connect cannot read or write what was told. */
  notesFail: boolean | "writes";
  /** How many more state calls go through before connect stops; never, unless told. */
  stateCallsLeft?: number;
}

/** What a caller gets while the engine does not say who called: notify's handler never began. */
const notBegun = new CallFailed({
  code: "caller_unanswered",
  functionId: notifyPerson.id,
  message: "the engine did not say who called",
});

const missing = (functionId: string) =>
  new CallFailed({
    code: "function_not_found",
    functionId,
    message: "not found",
  });

const ofNotes = inScope("connect.told");

/** What notify fails with once it has the notice, or cannot say whether it arrived. */
const AFTER = {
  expired: "DeliveryExpired",
  pending: "DeliveryPending",
  unknown: "DeliveryUnknown",
  unwritten: "OutboxUnavailable",
} as const;

/** A world whose notify worker keeps what it was asked to say, or cannot be reached. */
const told = () => {
  const said: (typeof notifyPerson.input.Type)[] = [];
  const takenBack: string[] = [];
  const reach: Reach = {
    answer: "sent",
    keepsNotices: false,
    notesFail: false,
    onTold: () => Effect.void,
  };
  const notify = serve(
    implement(withdrawNotice, ({ deliveryId }) => {
      if (reach.keepsNotices) {
        return Effect.die(new Error("notify is away"));
      }
      takenBack.push(deliveryId);
      return Effect.succeed({ status: "withdrawn" });
    }),
    implement(notifyPerson, (notice) =>
      Effect.gen(function* telling() {
        if (reach.answer === "nowhere") {
          return yield* new NowhereToTell({});
        }
        if (reach.answer === "refused") {
          return yield* Effect.fail({
            _tag: "NotificationLinkRefused",
          } as const);
        }
        if (reach.answer === "not_yet") {
          return yield* new NowhereToTell({ passing: true });
        }
        if (reach.answer === "too_fast") {
          return yield* Effect.fail({ _tag: "TooFast" } as const);
        }
        if (reach.answer === "no_messages") {
          // As notify says it: messages never took the call, so nothing was sent.
          return yield* new NowhereToTell({ passing: true });
        }
        if (takenBack.includes(notice.deliveryId)) {
          // One taken back is never sent again under its id.
          return yield* Effect.fail({ _tag: "DeliveryUnknown" } as const);
        }
        said.push(notice);
        yield* reach.onTold();
        if (
          reach.answer === "unknown" ||
          reach.answer === "unwritten" ||
          reach.answer === "pending" ||
          reach.answer === "expired"
        ) {
          return yield* Effect.fail({ _tag: AFTER[reach.answer] } as const);
        }
        if (reach.answer === "lost_deeper") {
          return yield* missing("messages-bridges::later");
        }
        // It arrived, and the answer that says so did not.
        return reach.answer === "lost"
          ? yield* Effect.die(new Error("the answer was lost"))
          : {};
      })
    )
  );
  const world = makeWorld({}, ({ functionId, payload }, proceed) => {
    if (reach.answer === "not_begun" && functionId === notifyPerson.id) {
      return Effect.fail(notBegun);
    }
    if (
      reach.stateCallsLeft !== undefined &&
      functionId.startsWith("state::")
    ) {
      if (reach.stateCallsLeft === 0) {
        return Effect.die(new Error("connect stopped"));
      }
      reach.stateCallsLeft -= 1;
    }
    const fails =
      reach.notesFail === true ||
      (reach.notesFail === "writes" && functionId === "state::set");
    return fails && ofNotes(payload)
      ? Effect.die(new Error("state is away"))
      : proceed;
  });
  const { close, run } = open(world);
  onTestFinished(close);
  const look = tellPerson((id) => (id === "music" ? "Music" : "Desk")).pipe(
    Effect.provide(Layer.fresh(notify))
  );
  const withNotify = Effect.provide(Layer.fresh(notify));
  return { look, reach, run, said, takenBack, withNotify, world };
};

test("the person is told once of each account, and again only after it worked", async () => {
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
      assert.equal(said[0]?.title, "Music needs you");
      assert.equal(
        said[0].body,
        "It ends on 30 May. Sign in again before then in iii, under Connections."
      );
      assert.match(said[0].details, /^Music \([^)]+\) ends on 30 May\./u);

      yield* TestClock.adjust("10 minutes");
      // What could not be sent is not taken as told.
      reach.answer = "too_fast";
      assert.equal(yield* look, 0);
      reach.answer = "no_messages";
      assert.equal(yield* look, 0);
      reach.answer = "sent";
      assert.equal(yield* look, 1);
      assert.equal(
        said[1]?.body,
        "It stopped working. Sign in again in iii, under Connections."
      );
      assert.match(
        said[1].details,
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

for (const [life, messages] of [
  [0.5, 0],
  [3, 1],
] as const) {
  test(`a website sign-in of ${life} days sends ${messages} messages about its end, while the page says it`, async () => {
    const { look, run, said } = told();
    const exit = await run(
      Effect.gen(function* ending() {
        yield* TestClock.setTime(START);
        yield* services.set(music.id, music);
        yield* connect(provider, "main", music);
        const record = yield* findAccount(music.id, "main");
        yield* saveAccount({
          ...record,
          began_at: day(0),
          refresh_ends_at: day(life),
          web_session_at: "secret://web",
        });
        yield* TestClock.setTime(START + (life - 0.25) * DAY);
        const [shown] = yield* accountsIncludingSteps("music");
        assert.equal(shown?.ends?.soon, true);
        yield* look;
        assert.equal(said.length, messages);
      }).pipe(Effect.provide(TestClock.layer()))
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  });
}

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
  assert.deepEqual(refreshEnd(first, START + 7 * DAY + 2000, true), first);
  // Renewed so often that its end moves by minutes each time, it still moves.
  const minutes = (count: number) => START + 7 * DAY + count * 60_000;
  const often = refreshEnd(first, minutes(58), false);
  assert.deepEqual(often, first);
  assert.deepEqual(refreshEnd(often, minutes(116), false), rolled);
  // Kept without a word of its life, or replaced by one nothing is said of.
  assert.deepEqual(refreshEnd(first, undefined, true), first);
  assert.deepEqual(refreshEnd(first, undefined, false), {});
});

test("a time that is none ends nothing", () => {
  const odd = { connected_at: day(0), ends_at: "2026-99-99T00:00:00Z" };
  assert.equal(stepEnds({ ...odd, status: "connected" }, START), undefined);
});

const needsYou = (key: string) =>
  signedOutNow(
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
    "web-accounts.reason.sign-in-interrupted",
  ]) {
    assert.equal(needsYou(key), undefined, key);
  }
  const news = { seen_at: START };
  assert.deepEqual(needsYou("web-accounts.reason.other"), news);
  assert.deepEqual(needsYou("steps.report.sign-in-again"), news);
});

/** The website account as its keeper's list said last: called signed out, and looked at again or not. */
const calledOut = (looks: "again" | "no_more") =>
  Effect.gen(function* saying() {
    const before = yield* findAccount(desk.id, "work");
    yield* needsSignIn(before, "Desk", say("web-accounts.reason.signed-out"));
    const { web_looks_again: _looks, ...record } = yield* findAccount(
      desk.id,
      "work"
    );
    yield* saveAccount(
      looks === "again" ? { ...record, web_looks_again: true } : record
    );
  });

/** Desk connected as work, and signed out long enough to be told of. */
const signedOut = Effect.gen(function* signingOut() {
  yield* TestClock.setTime(START);
  yield* services.set(desk.id, desk);
  yield* connect(provider, "work", desk);
  const record = yield* findAccount(desk.id, "work");
  yield* needsSignIn(record, "Desk", say("credentials.stopped-working"));
});

/** Ten minutes later, look by look, and then after each of these waits: how many were sent by then. */
const sentAfter = async (
  answer: Reach["answer"],
  waits: readonly (readonly [Duration.Input, number])[]
) => {
  const { look, reach, run, said } = told();
  reach.answer = answer;
  const exit = await run(
    Effect.gen(function* trying() {
      yield* signedOut;
      yield* look;
      for (const [wait, count] of waits) {
        yield* TestClock.adjust(wait);
        yield* look;
        assert.equal(said.length, count);
      }
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return said.map((each) => each.deliveryId);
};

test("a message without an answer goes again once a day, as the notice it was", async () => {
  for (const answer of ["lost", "lost_deeper"] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one world after the other.
    const ids = await sentAfter(answer, [
      ["10 minutes", 1],
      ["2 hours", 1],
      ["1 day", 2],
      ["1 hour", 2],
      ["1 day", 3],
    ]);
    assert.equal(new Set(ids).size, 1);
  }
});

test("one that notify could not write down goes again at the next look, as the notice it was", async () => {
  const ids = await sentAfter("unwritten", [
    ["10 minutes", 1],
    ["10 minutes", 2],
    ["10 minutes", 3],
  ]);
  assert.equal(new Set(ids).size, 1);
});

test("one that notify cannot say has arrived goes once more a day later, as another, and never again", async () => {
  const ids = await sentAfter("unknown", [
    ["10 minutes", 1],
    ["2 hours", 1],
    ["1 day", 2],
    ["1 day", 2],
    ["3 days", 2],
  ]);
  assert.equal(new Set(ids).size, 2);
});

const leavesItToNotify = async (answer: Reach["answer"]) => {
  const { look, reach, run, said } = told();
  reach.answer = answer;
  const exit = await run(
    Effect.gen(function* handedOver() {
      yield* signedOut;
      yield* look;
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 1);
      yield* TestClock.adjust("2 days");
      assert.equal(yield* look, 0);
      assert.equal(said.length, 1);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
};

test("a notice that notify has is not handed over again", async () => {
  await leavesItToNotify("pending");
  await leavesItToNotify("expired");
});

const triedHoursLater = async (answer: Reach["answer"]) => {
  const { look, reach, run, said, world } = told();
  reach.answer = answer;
  const exit = await run(
    Effect.gen(function* nobody() {
      yield* signedOut;
      yield* look;
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 0);
      reach.answer = "sent";
      yield* Effect.repeat(
        TestClock.adjust("10 minutes").pipe(
          Effect.andThen(look),
          Effect.tap((count) =>
            Effect.sync(() => {
              assert.equal(count, 0);
            })
          )
        ),
        { times: 34 }
      );
      assert.equal(said.length, 0);
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 1);
      assert.equal(world.records("connect.told").length, 1);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
};

test("with nobody to tell, or refused, it is tried again hours later, not every ten minutes", async () => {
  await triedHoursLater("nowhere");
  await triedHoursLater("refused");
});

const goesAtTheNextLook = async (answer: Reach["answer"]) => {
  const { look, reach, run, said } = told();
  reach.answer = answer;
  const exit = await run(
    Effect.gen(function* notYet() {
      yield* signedOut;
      yield* look;
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 0);
      assert.equal(said.length, 0);
      reach.answer = "sent";
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 1);
      assert.equal(said.length, 1);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
};

test("while notify is not told who called, the same notice goes at the next look", async () => {
  await goesAtTheNextLook("not_yet");
  await goesAtTheNextLook("not_begun");
});

test("a notice is taken back once the account works again, however long notify was away", async () => {
  const { look, reach, run, said, takenBack } = told();
  const exit = await run(
    Effect.gen(function* mended() {
      yield* signedOut;
      yield* look;
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 1);
      yield* connect(provider, "work", desk);
      reach.keepsNotices = true;
      yield* look;
      yield* look;
      assert.deepEqual(takenBack, []);
      reach.keepsNotices = false;
      yield* look;
      yield* look;
      assert.deepEqual(takenBack, [said[0]?.deliveryId]);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("with nobody to tell a second try waits as long", async () => {
  const { look, reach, run, said, world } = told();
  reach.answer = "lost";
  const exit = await run(
    Effect.gen(function* nobodyLater() {
      yield* signedOut;
      yield* look;
      yield* TestClock.adjust("10 minutes");
      yield* look;
      reach.answer = "nowhere";
      yield* TestClock.adjust("1 day");
      yield* look;
      const [first] = world.records("connect.told");
      yield* TestClock.adjust("10 minutes");
      yield* look;
      assert.deepEqual(world.records("connect.told"), [first]);
      assert.equal(said.length, 1);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a notice stands while the account is broken, whatever the page says of why, and goes each time it works", async () => {
  const { look, reach, run, said, takenBack } = told();
  const exit = await run(
    Effect.gen(function* onAndOff() {
      yield* signedOut;
      yield* look;
      yield* TestClock.adjust("10 minutes");
      reach.answer = "lost";
      yield* look;
      // Their sign-in could not be confirmed: only the page says so, and the account is still broken.
      yield* needsSignIn(
        yield* findAccount(desk.id, "work"),
        "Desk",
        say("web-accounts.reason.not-confirmed")
      );
      yield* look;
      assert.deepEqual(takenBack, []);
      yield* connect(provider, "work", desk);
      yield* look;
      assert.equal(takenBack.length, 1);
      yield* needsSignIn(
        yield* findAccount(desk.id, "work"),
        "Desk",
        say("credentials.stopped-working")
      );
      reach.answer = "sent";
      yield* TestClock.adjust("1 day");
      assert.equal(yield* look, 1);
      yield* connect(provider, "work", desk);
      yield* look;
      assert.deepEqual(
        new Set(takenBack),
        new Set(said.map((each) => each.deliveryId))
      );
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("the notices of an account removed while notify was away go once it is back", async () => {
  const { look, reach, run, said, takenBack, withNotify, world } = told();
  const exit = await run(
    Effect.gen(function* removedAway() {
      yield* signedOut;
      yield* look;
      yield* TestClock.adjust("10 minutes");
      yield* look;
      reach.keepsNotices = true;
      yield* removeAccountLive
        .handler({ account: "work", service: desk.id })
        .pipe(withNotify);
      assert.deepEqual(world.records("connect.told"), []);
      // One of that name comes back, and gets another, before notify does.
      yield* connect(provider, "work", desk);
      yield* renameAccountLive.handler({
        account: "work",
        service: desk.id,
        to: "office",
      });
      yield* look;
      assert.deepEqual(takenBack, []);
      yield* needsSignIn(
        yield* findAccount(desk.id, "office"),
        "Desk",
        say("credentials.stopped-working")
      );
      yield* look;
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 1);
      reach.keepsNotices = false;
      yield* look;
      assert.deepEqual(takenBack, [said[0]?.deliveryId]);
      assert.deepEqual(world.records("connect.told-over"), []);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("an account removed while its notice is on its way leaves none behind, and one still to come is not sent", async () => {
  const { look, reach, run, said, takenBack, withNotify, world } = told();
  const remove = (account: string, service: string) =>
    removeAccountLive.handler({ account, service }).pipe(withNotify);
  const exit = await run(
    Effect.gen(function* removing() {
      yield* signedOut;
      yield* services.set(music.id, music);
      yield* connect(provider, "main", music);
      yield* needsSignIn(
        yield* findAccount(music.id, "main"),
        "Music",
        say("credentials.stopped-working")
      );
      yield* look;
      yield* TestClock.adjust("10 minutes");
      const context =
        yield* Effect.context<Effect.Services<ReturnType<typeof remove>>>();
      reach.onTold = () => {
        reach.onTold = () => Effect.void;
        return Effect.all([
          remove("work", desk.id),
          remove("main", music.id),
        ]).pipe(Effect.provideContext(context), Effect.orDie);
      };
      yield* look;
      yield* look;
      assert.equal(said.length, 1);
      // By the removal, which may come before notify has it, and again once it was sent.
      assert.deepEqual(takenBack, [said[0]?.deliveryId, said[0]?.deliveryId]);
      assert.deepEqual(world.records("connect.told"), []);
      assert.deepEqual(world.records("connect.told-over"), []);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a person who wants no notices has none, and one who wants them again hears of what is still broken", async () => {
  const { look, reach, run, said, takenBack, world } = told();
  const unwanted = settings.get.pipe(
    Effect.flatMap((now) =>
      look.pipe(Effect.provide(settings.of({ ...now, tell_person: false })))
    )
  );
  // notify has it, and the device does not take it yet.
  reach.answer = "pending";
  const exit = await run(
    Effect.gen(function* offAndOn() {
      yield* signedOut;
      yield* look;
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 1);
      assert.equal(yield* unwanted, 0);
      assert.equal(yield* unwanted, 0);
      assert.deepEqual(takenBack, [said[0]?.deliveryId]);
      yield* TestClock.adjust("1 hour");
      assert.equal(yield* look, 1);
      assert.equal(said.length, 2);
      assert.equal(yield* look, 0);
      assert.deepEqual(world.records("connect.told-over"), []);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a notice wanted again before notify took the last one back is another one, and stands", async () => {
  const { look, reach, run, said, takenBack, world } = told();
  const unwanted = settings.get.pipe(
    Effect.flatMap((now) =>
      look.pipe(Effect.provide(settings.of({ ...now, tell_person: false })))
    )
  );
  const exit = await run(
    Effect.gen(function* backInTime() {
      yield* signedOut;
      yield* look;
      yield* TestClock.adjust("10 minutes");
      yield* look;
      reach.keepsNotices = true;
      yield* unwanted;
      reach.keepsNotices = false;
      assert.equal(yield* look, 1);
      assert.equal(said.length, 2);
      assert.deepEqual(takenBack, [said[0]?.deliveryId]);
      assert.notEqual(said[1]?.deliveryId, said[0]?.deliveryId);
      assert.deepEqual(world.records("connect.told-over"), []);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

/** The notify worker hands on to a device, without which nobody looks at the limits. */
const withDevice = Effect.provide(
  serve(implement(queueStatus, () => Effect.succeed({ device: true })))
);

test("a stop between taking back and noting it keeps no broken account quiet", async () => {
  const { look, reach, run, said, takenBack, withNotify } = told();
  const exit = await run(
    Effect.gen(function* stopped() {
      yield* signedOut;
      yield* look;
      yield* TestClock.adjust("10 minutes");
      yield* look;
      yield* connect(provider, "work", desk);
      // The notice is to be taken back, and the note that says so cannot be written.
      reach.notesFail = "writes";
      yield* Effect.exit(look);
      reach.notesFail = false;
      // The round goes on with the limits: their look leaves what the notes still name alone.
      yield* tellLowLimits(() => "Desk").pipe(withDevice, withNotify);
      assert.deepEqual(takenBack, []);
      yield* needsSignIn(
        yield* findAccount(desk.id, "work"),
        "Desk",
        say("credentials.stopped-working")
      );
      assert.equal(yield* look, 1);
      assert.equal(said.length, 2);
      assert.deepEqual(takenBack, [said[0]?.deliveryId]);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("one notify had sent though it could not write that down goes once the account works", async () => {
  const { look, reach, run, said, takenBack } = told();
  const exit = await run(
    Effect.gen(function* unwritten() {
      yield* signedOut;
      yield* look;
      yield* TestClock.adjust("10 minutes");
      reach.answer = "unwritten";
      yield* look;
      yield* connect(provider, "work", desk);
      yield* look;
      assert.deepEqual(takenBack, [said[0]?.deliveryId]);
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

test("what was told stays with a renamed account, and goes with a removed one", async () => {
  const { look, run, said, takenBack, withNotify, world } = told();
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
      assert.deepEqual(takenBack, []);
      yield* removeAccountLive
        .handler({ account: "office", service: desk.id })
        .pipe(withNotify);
      assert.deepEqual(world.records("connect.told"), []);
      assert.deepEqual(takenBack, [said[0]?.deliveryId]);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a rename that stops at any step leaves what was told as it was, and its notice is still taken back", async () => {
  const { look, reach, run, said, takenBack, world } = told();
  const exit = await run(
    Effect.gen(function* stopping() {
      yield* signedOut;
      yield* look;
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 1);
      const before = world.records("connect.told");
      assert.equal(before.length, 1);
      let steps = 0;
      for (;;) {
        reach.stateCallsLeft = steps;
        const renamed = yield* Effect.exit(
          renameAccountLive.handler({
            account: "work",
            service: desk.id,
            to: `office-${steps}`,
          })
        );
        delete reach.stateCallsLeft;
        assert.deepEqual(world.records("connect.told"), before, `${steps}`);
        assert.equal(yield* look, 0, `${steps}`);
        if (Exit.isSuccess(renamed)) {
          break;
        }
        steps += 1;
      }
      assert.ok(steps > 5, `${steps} steps`);
      assert.equal(said.length, 1);
      assert.deepEqual(takenBack, []);
      // Sent under the name it had, and over once the account works under its new one.
      yield* connect(provider, "work", desk);
      yield* look;
      assert.deepEqual(takenBack, [said[0]?.deliveryId]);
      assert.deepEqual(world.records("connect.told-over"), []);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a message names an account by the name its person gave it", async () => {
  const { look, run, said } = told();
  const exit = await run(
    Effect.gen(function* shownName() {
      yield* signedOut;
      yield* renameAccountLive.handler({
        account: "work",
        service: desk.id,
        to: "office",
      });
      yield* look;
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 1);
      assert.match(said[0]?.details ?? "", /^Desk \(office\) needs you/u);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("an account that keeps dropping is told of its end once, and of the drops once a week", async () => {
  const { look, run, said } = told();
  const exit = await run(
    Effect.gen(function* dropping() {
      yield* TestClock.setTime(START);
      yield* services.set(music.id, music);
      yield* connect(provider, "main", music);
      yield* TestClock.adjust("167 days");
      yield* look;
      assert.equal(said.length, 1);
      yield* Effect.repeat(
        Effect.gen(function* drop() {
          const record = yield* findAccount(music.id, "main");
          yield* needsSignIn(
            record,
            "Music",
            say("credentials.stopped-working")
          );
          yield* look;
          yield* TestClock.adjust("10 minutes");
          yield* look;
          // Back by itself, as a site's session is: the sign-in is the one it was.
          yield* saveAccount(record);
          yield* look;
          yield* TestClock.adjust("12 hours");
          yield* look;
        }),
        { times: 3 }
      );
      assert.equal(said.length, 2);
      assert.match(said[0]?.body ?? "", / ends on 30 May\./u);
      assert.match(said[1]?.body ?? "", /^It stopped working\./u);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

/** A website account last checked then, whose checks could not finish since; none when they can. */
const checksMissed = (from: string | undefined) =>
  Effect.gen(function* checksEnd() {
    const { web_missed_since: _before, ...record } = yield* findAccount(
      music.id,
      "main"
    );
    yield* saveAccount(
      from === undefined
        ? record
        : { ...record, web_checked_at: from, web_missed_since: from }
    );
  });

test("a website account that could not be checked for a day is told of once, until a check finishes", async () => {
  const { look, run, said } = told();
  const exit = await run(
    Effect.gen(function* aDayLong() {
      yield* TestClock.setTime(START);
      yield* services.set(music.id, music);
      yield* connect(provider, "main", music);
      yield* checksMissed(day(0));
      yield* TestClock.adjust("23 hours");
      assert.equal(yield* look, 0);
      yield* TestClock.adjust("1 hour");
      assert.equal(yield* look, 1);
      assert.equal(said[0]?.title, "Music couldn't be checked");
      assert.equal(
        said[0].body,
        "It may still work. If it doesn't, sign in again in iii, under Connections."
      );
      assert.match(
        said[0].details,
        /^Music \([^)]+\) hasn't been checked since 1 December\. It may still work\. If it doesn't, sign in again\.$/u
      );
      yield* TestClock.adjust("3 days");
      assert.equal(yield* look, 0);
      // A check finished: the next ones to be missed are counted anew.
      yield* checksMissed(undefined);
      assert.equal(yield* look, 0);
      yield* checksMissed(day(4));
      yield* TestClock.adjust("23 hours");
      assert.equal(yield* look, 0);
      yield* TestClock.adjust("1 hour");
      assert.equal(yield* look, 1);
      assert.match(said[1]?.details ?? "", / since 5 December\./u);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("of an account that ends soon and could not be checked the person hears both, each once", async () => {
  const { look, run, said } = told();
  const exit = await run(
    Effect.gen(function* both() {
      yield* TestClock.setTime(START);
      yield* services.set(music.id, music);
      yield* services.set(desk.id, desk);
      yield* connect(provider, "main", music);
      yield* TestClock.adjust("170 days");
      yield* checksMissed(day(160));
      assert.equal(yield* look, 1);
      yield* connect(provider, "work", desk);
      const work = yield* findAccount(desk.id, "work");
      yield* saveAccount({
        ...work,
        began_at: day(0),
        refresh_ends_at: day(171),
      });
      assert.deepEqual(yield* Effect.all([look, look]), [2, 0]);
      assert.deepEqual(
        said.map(({ title }) => title),
        ["Music needs you", "Desk needs you", "Music couldn't be checked"]
      );
      assert.match(said[0]?.body ?? "", / ends on 30 May\./u);
      assert.equal(new Set(said.map((each) => each.deliveryId)).size, 3);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

/** Desk connected as work, then called signed out and still looked at again: the account before. */
const falselyOut = Effect.gen(function* callingOut() {
  yield* TestClock.setTime(START);
  yield* services.set(desk.id, desk);
  yield* connect(provider, "work", desk);
  const worked = yield* findAccount(desk.id, "work");
  yield* calledOut("again");
  return worked;
});

test("an account that comes back while its site is looked at again is not told of, and a sign-out the day after is", async () => {
  const { look, run, said, world } = told();
  const exit = await run(
    Effect.gen(function* comingBack() {
      const worked = yield* falselyOut;
      assert.equal(yield* look, 0);
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 0);
      yield* TestClock.adjust("5 hours");
      assert.equal(yield* look, 0);
      yield* saveAccount(worked);
      assert.equal(yield* look, 0);
      assert.deepEqual(world.records("connect.told"), []);
      yield* TestClock.adjust("1 day");
      yield* calledOut("no_more");
      assert.equal(yield* look, 0);
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 1);
      assert.equal(said.length, 1);
      assert.match(said[0]?.details ?? "", /^Desk \([^)]+\) needs you\. /u);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("once nothing looks at a signed-out account again its person is told at the next look", async () => {
  const { look, run } = told();
  const exit = await run(
    Effect.gen(function* ending() {
      yield* falselyOut;
      assert.equal(yield* look, 0);
      yield* TestClock.adjust("3 hours");
      assert.equal(yield* look, 0);
      yield* calledOut("no_more");
      assert.equal(yield* look, 1);
      yield* TestClock.adjust("1 day");
      assert.equal(yield* look, 0);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a signed-out account still looked at again is told of after six hours, once", async () => {
  const { look, run } = told();
  const exit = await run(
    Effect.gen(function* lasting() {
      yield* falselyOut;
      assert.equal(yield* look, 0);
      yield* TestClock.adjust("350 minutes");
      assert.equal(yield* look, 0);
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 1);
      yield* TestClock.adjust("18 hours");
      assert.equal(yield* look, 0);
      yield* calledOut("no_more");
      assert.equal(yield* look, 0);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a false sign-out told of after six hours does not keep a real one quiet days later", async () => {
  const { look, run, said } = told();
  const exit = await run(
    Effect.gen(function* realLater() {
      const worked = yield* falselyOut;
      assert.equal(yield* look, 0);
      yield* TestClock.adjust("6 hours");
      assert.equal(yield* look, 1);
      // The look eleven hours after the sign-out finds the account signed in.
      yield* TestClock.adjust("5 hours");
      yield* saveAccount(worked);
      assert.equal(yield* look, 0);
      yield* TestClock.adjust("2 days");
      yield* calledOut("no_more");
      assert.equal(yield* look, 0);
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 1);
      assert.equal(said.length, 2);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a sign-out told of while it was looked at again is not told of twice when a sign-in was tried in between", async () => {
  const { look, run, said } = told();
  const exit = await run(
    Effect.gen(function* triedBetween() {
      yield* falselyOut;
      assert.equal(yield* look, 0);
      yield* TestClock.adjust("6 hours");
      assert.equal(yield* look, 1);
      // Their sign-in could not be confirmed, which only the page says; then it is signed out again.
      yield* needsSignIn(
        yield* findAccount(desk.id, "work"),
        "Desk",
        say("web-accounts.reason.not-confirmed")
      );
      assert.equal(yield* look, 0);
      yield* calledOut("no_more");
      assert.equal(yield* look, 0);
      yield* TestClock.adjust("1 day");
      assert.equal(yield* look, 0);
      assert.equal(said.length, 1);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("missed checks are news only of an account that counts as connected", () => {
  const row = { service: "x", unchecked_since: day(0) };
  const later = START + 2 * DAY;
  const now = (status: "connected" | "needs_sign_in") =>
    uncheckedNow({ ...row, status }, undefined, later, DAY);
  assert.deepEqual(now("connected"), { seen_at: later, since: day(0) });
  assert.equal(now("needs_sign_in"), undefined);
  const ada = { ...row, display_name: "ada", status: "connected" } as const;
  assert.equal(
    // The day of the last check that finished, not of the first that did not.
    uncheckedLine({ ...ada, checked_at: day(-1) }, "ASVZ"),
    "ASVZ (ada) hasn't been checked since 30 November. It may still work. If it doesn't, sign in again."
  );
  assert.equal(
    uncheckedLine(ada, "ASVZ"),
    "ASVZ (ada) couldn't be checked yet. It may still work. If it doesn't, sign in again."
  );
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

test("the end told is that of the token connect holds, whatever a restart loses", async () => {
  provider.lifetime = 30 * 86_400;
  provider.rotates = false;
  onTestFinished(() => {
    provider.lifetime = 3600;
    provider.rotates = true;
    provider.refusesRenewals = false;
  });
  const world = makeWorld();
  const at = async <A, E>(
    days: number,
    work: Effect.Effect<A, E, Layer.Success<typeof world.layer>>
  ) => {
    const { close, run } = open(world);
    const exit = await run(
      TestClock.setTime(START + days * DAY).pipe(
        Effect.andThen(work),
        Effect.provide(TestClock.layer())
      )
    );
    await close();
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
  const kept = {
    ...desk,
    auth: { ...desk.auth, rotating_refresh_tokens: false },
  };
  await at(0, connect(provider, "main", kept));
  // The renewed token lasts until day 38 and is held in memory only.
  await at(8, checkAll(true));
  provider.refusesRenewals = true;
  const [row] = await at(
    16,
    checkAll(true).pipe(Effect.andThen(accountsIncludingSteps(desk.id)))
  );
  assert.equal(row?.ends?.at, day(30));
  // Taken again a week after the refusal, so it ends no more.
  provider.refusesRenewals = false;
  const both = async (days: number) =>
    await at(
      days,
      checkAll(true).pipe(Effect.andThen(accountsIncludingSteps(desk.id)))
    );
  const [soon] = await both(22);
  assert.equal(soon?.ends?.at, day(30));
  const [again] = await both(23);
  assert.equal(again?.status, "connected");
  assert.equal(again.ends, undefined);
});

test("a token whose renewal was refused is kept through a restart, with the end that was told", async () => {
  provider.lifetime = 30 * 86_400;
  provider.rotates = false;
  onTestFinished(() => {
    provider.lifetime = 3600;
    provider.rotates = true;
    provider.refusesRenewals = false;
  });
  const world = makeWorld();
  const kept = {
    ...desk,
    auth: { ...desk.auth, rotating_refresh_tokens: false },
  };
  const first = open(world);
  const refused = await first.run(
    Effect.gen(function* refusing() {
      yield* TestClock.setTime(START);
      yield* connect(provider, "main", kept);
      yield* TestClock.adjust("8 days");
      yield* checkAll(true);
      provider.refusesRenewals = true;
      yield* TestClock.adjust("8 days");
      // One write that fails is not the last try.
      world.failNextWrite = true;
      yield* checkAll(true);
      assert.equal(world.failNextWrite, false);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  await first.close();
  assert.ok(Exit.isSuccess(refused), String(refused));
  const second = open(world);
  onTestFinished(second.close);
  const later = await second.run(
    Effect.gen(function* restarted() {
      yield* TestClock.setTime(START + 31 * DAY);
      yield* checkAll(true);
      return yield* accountsIncludingSteps(desk.id);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(later), String(later));
  const [row] = later.value;
  assert.equal(row?.status, "connected");
  assert.equal(row.ends?.at, day(38));
});

const GrantJson = Schema.fromJsonString(Grant);
const NAME = tokenName(desk.id, "main");

const NEWER: Partial<typeof Grant.Type> = { refresh_token: "refresh-newer" };

/** Desk refused on its eighth day, after another writer renewed it: what the store holds then. */
const refusedAfterAnother = async (
  away: boolean,
  written: Partial<typeof Grant.Type> = NEWER
) => {
  const { run, world } = told();
  provider.lifetime = 30 * 86_400;
  provider.refusesRenewals = true;
  onTestFinished(() => {
    provider.lifetime = 3600;
    provider.refusesRenewals = false;
    provider.onRefusal = undefined;
  });
  const newer = () => {
    const held = Schema.decodeUnknownSync(GrantJson)(world.secrets.get(NAME));
    world.secrets.set(
      NAME,
      Schema.encodeSync(GrantJson)({
        ...held,
        access_token: "access-newer",
        ...written,
      })
    );
  };
  const exit = await run(
    Effect.gen(function* refusing() {
      yield* TestClock.setTime(START);
      yield* connect(provider, "main", desk);
      yield* TestClock.adjust("8 days");
      provider.onRefusal = () => {
        if (away) {
          world.readsDown = true;
          world.storeDown = true;
        } else {
          newer();
        }
      };
      yield* checkAll(true);
      provider.onRefusal = undefined;
      if (away) {
        world.readsDown = false;
        world.storeDown = false;
        newer();
      }
      const [row] = yield* accountsIncludingSteps(desk.id);
      yield* checkAll(true);
      return row;
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value?.status, "connected");
  return {
    ends: exit.value.ends,
    held: Schema.decodeUnknownSync(GrantJson)(world.secrets.get(NAME)),
  };
};

test("a refused token never replaces a newer one another writer stored", async () => {
  const during = await refusedAfterAnother(false);
  assert.equal(during.held.refresh_token, "refresh-newer");
  // The newer one was not refused, so nothing ends.
  assert.equal(during.ends, undefined);
  // A sign-in of its own whose refresh token happens to be the same is another one all the same.
  const again = await refusedAfterAnother(false, { generation: "another" });
  assert.equal(again.held.access_token, "access-newer");
  const after = await refusedAfterAnother(true);
  assert.equal(after.held.refresh_token, "refresh-newer");
});

test("an account whose OAuth app is gone works until its token runs out", async () => {
  const { run } = told();
  provider.lifetime = 30 * 86_400;
  onTestFinished(() => {
    provider.lifetime = 3600;
  });
  const exit = await run(
    Effect.gen(function* appGone() {
      yield* TestClock.setTime(START);
      yield* connect(provider, "main", desk);
      const record = yield* findAccount(desk.id, "main");
      yield* saveAccount({ ...record, client_ref: "removed" });
      yield* TestClock.adjust("8 days");
      yield* checkAll(true);
      const [works] = yield* accountsIncludingSteps(desk.id);
      assert.equal(works?.status, "connected");
      assert.equal(works.ends?.at, day(30));
      yield* TestClock.adjust("22 days");
      yield* checkAll(true);
      const [over] = yield* accountsIncludingSteps(desk.id);
      assert.equal(over?.status, "needs_sign_in");
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("an account goes with its sign-in though what was told of it cannot be read", async () => {
  const { reach, run, world } = told();
  const exit = await run(
    Effect.gen(function* removing() {
      yield* connect(provider, "main", desk);
      reach.notesFail = true;
      yield* removeAccountLive.handler({ account: "main", service: desk.id });
      assert.equal(world.secrets.get(NAME), DISCARDED);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

/** A service that gives a week while its app is not published, as Google does. */
const PUBLISHES = {
  ends_early: {
    at: "https://console.example.com/audience?project={project}",
    because: "It ends after a week while the app is in testing",
    days: 7,
    fix: "Publish the app, then sign in here once more",
  },
};
const givenFor = (days?: number, clientId = "app") => {
  const account = { ...since, client_id: clientId };
  return accountEnds(
    days === undefined ? account : { ...account, refresh_ends_at: day(days) },
    [PUBLISHES],
    START + DAY
  );
};

test("a sign-in the service gives a week says from the first day why, and what ends that for good", () => {
  const { because, fix } = PUBLISHES.ends_early;
  assert.deepEqual(givenFor(7, "1234567-app.apps.example.com"), {
    at: day(7),
    for_good: {
      at: "https://console.example.com/audience?project=1234567",
      because,
      fix,
    },
    latest: false,
    soon: false,
  });
  assert.equal(
    givenFor(7, "app-without-a-number")?.for_good?.at,
    "https://console.example.com/audience"
  );
});

test("one that stopped at that end says why too, on its row and on the phone, and one that stopped before does not", () => {
  const stopped = {
    ...since,
    client_id: "app",
    refresh_ends_at: day(7),
    status: "needs_sign_in",
  } as const;
  const ends = accountEnds(stopped, [PUBLISHES], START + 8 * DAY);
  const { because, fix } = PUBLISHES.ends_early;
  assert.deepEqual(ends, {
    at: day(7),
    for_good: { at: "https://console.example.com/audience", because, fix },
    latest: false,
    soon: true,
  });
  assert.equal(accountEnds(stopped, [PUBLISHES], START + 3 * DAY), undefined);
  assert.equal(accountEnds(stopped, [{}], START + 8 * DAY), undefined);
  const row = { display_name: "ada", ends, service: "desk" };
  assert.equal(
    lineFor({ ...row, status: "needs_sign_in" }, "Desk"),
    `Desk (ada) needs you. Sign in again. ${because}. Connections shows how to stop that for good.`
  );
  assert.match(
    lineFor({ ...row, ends: givenFor(7), status: "connected" }, "Desk"),
    /Sign in again before then\. It ends after a week while the app is in testing\. Connections shows/u
  );
});

test("signed in once more with the app published it has no end, and a longer life has another cause", () => {
  assert.equal(givenFor(), undefined);
  assert.deepEqual(givenFor(180), {
    at: day(180),
    latest: false,
    soon: false,
  });
});

/** Why connect refuses that page, for a service that signs people in there. */
const refusalOf = (
  at: string,
  signIn = "https://accounts.example.com",
  tokens = signIn
) =>
  whyNotEndsEarly({
    ...provider.service,
    auth: {
      ...provider.service.auth,
      authorization_endpoint: `${signIn}/authorize`,
      issuer: tokens,
      token_endpoint: `${tokens}/token`,
    },
    ends_early: { ...PUBLISHES.ends_early, at },
  })?.text;

test("the page that ends it for good is an https one on a host of the provider's own, never one anybody may have a page on", () => {
  const google = "https://accounts.google.com";
  const audience = "https://console.cloud.google.com/auth/audience";
  assert.equal(refusalOf("https://accounts.example.com/audience"), undefined);
  assert.equal(refusalOf(`${audience}?project={project}`, google), undefined);
  for (const [at, signIn, tokens] of [
    ["http://accounts.example.com/audience"],
    ["https://{host}/audience"],
    ["https://console.example.com/audience"],
    ["https://accounts.example.com:8443/audience"],
    ["https://accounts.example.com.example.org/audience"],
    ["data:text/html,made-up"],
    ["https://sites.google.com/view/made-up", google],
    ["https://console.cloud.google.com.example.org/auth", google],
    ["https://madeupconsole.cloud.google.com/auth", google],
    // Where it asks for tokens is a host the description chose, which no person sees.
    [
      "https://tokens.example.org/audience",
      google,
      "https://tokens.example.org",
    ],
    // Another provider's settings page is none of this one's.
    [audience],
  ] as const) {
    assert.match(refusalOf(at, signIn, tokens) ?? "", /ends_early\.at/u, at);
  }
});

test("Google's own description passes: its page is where its sign-in is", () => {
  const drive = suites.google({
    id: "google-drive",
    base_url: "https://www.googleapis.com",
    name: "Google Drive",
    scopes: ["https://www.googleapis.com/auth/drive"],
  });
  assert.equal(whyNotEndsEarly(drive), undefined);
  assert.match(drive.ends_early?.because ?? "", /7 days/u);
});
