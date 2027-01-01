// Which answers let a waiting tool call continue, and what can change while it waits.
import "iii-effect/private";
import assert from "node:assert/strict";

import { Deferred, Effect } from "effect";
import { stateSet, stateTake } from "iii-effect/state";
import { test } from "vitest";

import { keyOf } from "../src/accounts.ts";
import { toolReply } from "../src/testing/tool-server.ts";
import { askedDigest } from "../src/tool-questions.ts";
import { makeWaiting } from "../src/tool-waiting.ts";
import {
  asking,
  asksFirst,
  failed,
  gate,
  isAsked,
  question,
  send,
  went,
  withKey,
} from "./questions-world.ts";
import {
  ACCOUNT,
  changeAccount,
  FIRST,
  notes,
  signInOf,
} from "./tool-world.ts";

const withoutKey = withKey();

test("the switch alone cannot enable questions", async () => {
  withoutKey();
  const made = asking({ answer: () => question(1) });
  assert.equal(failed(await made.run([send("a")]))._tag, "ToolRefused");
  assert.deepEqual(
    made.server.seen.map(({ forms }) => forms),
    [false]
  );
  assert.equal(made.gate.asked.length, 0);
});

test.for([
  [
    "Für Ada",
    "7a347528179a5b5c41e954e95454a400871712ca1bc9286730a8e3f5d048d10b",
  ],
  [
    "First line\nSecond line",
    "25ea789725e66a97986089811b10b01d020740970bf44acf0fa635cd7ab68feb",
  ],
] as const)(
  "the digest of the form is stable for %s",
  ([preview, expected]) => {
    const input = {
      function_id: "notes::tidy",
      namespace: "default",
      service: "Notes",
      account: "work",
      title: "Send?",
      preview,
      choices: [
        { value: "yes", label: "Once", allows: true },
        { value: "no", label: "Stop", allows: false },
      ],
      request: "send\n{}",
      request_digest: "0".repeat(64),
      done_before: 1,
      expires_at: 1_800_000_000_000,
    };
    assert.equal(askedDigest(input), expected);
    assert.equal(
      askedDigest({ ...input, done_before: 2, expires_at: 1 }),
      expected
    );
    assert.notEqual(askedDigest({ ...input, title: "Delete?" }), expected);
    assert.notEqual(
      askedDigest({ ...input, choices: input.choices.toReversed() }),
      expected
    );
    assert.notEqual(
      askedDigest({ ...input, request_digest: "1".repeat(64) }),
      expected
    );
    const extended = { ...input, detail: "another field" };
    assert.notEqual(askedDigest(extended), expected);
  }
);

/** Try the answer on its own call and separately while asking for an earlier result. */
const stopsBoth = async (change: (made: ReturnType<typeof asking>) => void) => {
  const attempt = async (earlier: boolean) => {
    const done: string[] = [];
    const made = asking({ answer: asksFirst(done) });
    const steps = earlier ? [send("a"), send("b")] : [send("b")];
    isAsked(await made.run(steps));
    if (earlier) {
      made.gate.answer("yes");
      isAsked(await made.run(steps));
      assert.deepEqual(done, ["a"]);
    }
    const sent = made.server.seen.length;
    change(made);
    made.gate.answer("yes");
    const refused = failed(await made.run([send(earlier ? "a" : "b")]));
    assert.equal(refused._tag, "ToolRefused");
    assert.ok("by" in refused && refused.by === "question");
    assert.equal(made.server.seen.length, sent);
    assert.deepEqual(done, earlier ? ["a"] : []);
  };
  await Promise.all([attempt(false), attempt(true)]);
};

test("an answer without the question digest stops the call", async () => {
  await stopsBoth(({ gate: guard }) => {
    guard.state.omitDigest = true;
  });
});

test("an answer for a different question stops the call", async () => {
  await stopsBoth(({ gate: guard }) => {
    guard.state.otherDigest = true;
  });
});

test("an expired choice stops the call", async () => {
  await stopsBoth(({ gate: guard }) => {
    guard.state.timeOffset = -30_000;
    guard.state.duration = 10_000;
  });
});

test("removing the account while the answer is on its way stops the call", async () => {
  await stopsBoth(({ gate: guard, state }) => {
    guard.state.duringTake = Effect.sync(() => {
      state(stateTake.id, {
        key: keyOf("notes", ACCOUNT),
        scope: "connect.accounts",
      });
    });
  });
});

test("a version one answer stops the call", async () => {
  await stopsBoth(({ gate: guard }) => {
    guard.state.legacy = true;
  });
});

test.for([
  ["another expiry", { expiryOffset: -1 }],
  ["more than ten minutes", { duration: 600_001 }],
  ["a choice outlasting the question", { shortenBy: 86_100_000, extend: 1 }],
  ["a time before the question", { timeOffset: -120_000 }],
  ["a future time", { timeOffset: 120_000 }],
  ["a time past the end", { shortenBy: 86_370_000, timeOffset: 45_000 }],
] as const)(
  "an answer with %s stops before the next send",
  async ([, change]) => {
    const made = asking({ answer: asksFirst([]) });
    Object.assign(made.gate.state, change);
    isAsked(await made.run([send("a")]));
    made.gate.answer("yes");
    assert.equal(failed(await made.run([send("a")]))._tag, "ToolRefused");
    assert.equal(made.server.seen.length, 1);
  }
);

test("an earlier expiry and a small difference between clocks are accepted", async () => {
  const made = asking({ answer: asksFirst([]) });
  made.gate.state.shortenBy = 60_000;
  made.gate.state.timeOffset = -60_000;
  isAsked(await made.run([send("a")]));
  made.gate.answer("yes");
  went(await made.run([send("a")]));
});

test("a choice for the first wording does not cover a different form after a restart", async () => {
  const guard = gate();
  guard.state.reuseNumber = true;
  const first = asking({ answer: asksFirst([]) }, guard);
  isAsked(await first.run([send("a")]));
  const later = asking(
    { answer: () => question(2, { yes: "Allow this instead", no: "No" }) },
    guard
  );
  isAsked(await later.run([send("a")]));
  assert.equal(guard.asked.length, 1);
  guard.answer("yes");
  assert.equal(failed(await later.run([send("a")]))._tag, "ToolRefused");
  assert.equal(later.server.seen.length, 1);
});

test("an updated question replaces the first number and its unused choice", async () => {
  const done: string[] = [];
  const made = asking({
    answer: (seen, nth) =>
      seen.answered === undefined && nth > 1
        ? question(nth, { yes: "Allow now", no: "Stop" })
        : asksFirst(done)(seen, nth),
  });
  isAsked(await made.run([send("a")]));
  made.gate.answer("yes");
  made.gate.state.rightRun = false;
  isAsked(await made.run([send("a")]));
  const numbers = made.gate.asked.map(({ number }) => number);
  assert.equal(new Set(numbers).size, 2);
  made.gate.state.rightRun = true;
  made.gate.answer("yes");
  went(await made.run([send("a")]));
  assert.deepEqual(made.gate.tried, numbers);
  assert.deepEqual(made.server.seen.at(-1)?.answered, {
    state: "state-2",
    value: "yes",
  });
  assert.deepEqual(done, ["a"]);
});

test("an old number cannot be reused for a different choice", async () => {
  const made = asking({
    answer: (_, nth) =>
      question(nth, { yes: nth === 1 ? "Once" : "Continue", no: "Stop" }),
  });
  isAsked(await made.run([send("a")]));
  made.gate.state.reuseNumber = true;
  assert.equal(failed(await made.run([send("a")]))._tag, "ToolRefused");
  assert.equal(made.gate.asked.length, 1);
});

test("a form with no known one-call approval stops without asking", async () => {
  const made = asking({
    answer: () => question(1, { always: "Always", no: "Stop" }),
  });
  assert.equal(failed(await made.run([send("a")]))._tag, "ToolRefused");
  assert.equal(made.gate.asked.length, 0);
});

test.for([
  "account",
  "status",
  "service",
  "registration",
  "sign-in",
  "question",
] as const)(
  "the call stops if its %s changes while the answer is on the way",
  async (what) => {
    const waiting = makeWaiting();
    let signIn = signInOf(FIRST);
    const made = asking({
      answer: asksFirst([]),
      waiting,
      signInNow: () => signIn,
    });
    isAsked(await made.run([send("a")]));
    made.gate.answer("yes");
    made.gate.state.duringTake =
      what === "question"
        ? waiting.sweep((numbers) => Effect.succeedSome(numbers))
        : Effect.sync(() => {
            if (what === "sign-in") {
              signIn = signInOf(FIRST, { id: "two" });
            } else if (what === "registration") {
              made.state(stateSet.id, {
                key: notes.id,
                scope: "connect.services",
                value: { ...notes, name: "Other" },
              });
            } else if (what === "status") {
              changeAccount(made.state, { status: "needs_sign_in" });
            } else if (what === "service") {
              changeAccount(made.state, { on: {} });
            } else {
              changeAccount(made.state, {
                account_id: "00000000-0000-4000-8000-000000000002",
              });
            }
          });
    assert.equal(failed(await made.run([send("a")]))._tag, "ToolRefused");
    assert.equal(made.server.seen.length, 1);
  }
);

test("an earlier result stays private if the service is switched off while the answer arrives", async () => {
  const done: string[] = [];
  const made = asking({ answer: asksFirst(done) });
  const steps = [send("a"), send("b")];
  isAsked(await made.run(steps));
  made.gate.answer("yes");
  isAsked(await made.run(steps));
  made.gate.answer("yes");
  made.gate.state.duringTake = Effect.sync(() => {
    changeAccount(made.state, { on: {} });
  });
  assert.equal(failed(await made.run([send("a")]))._tag, "ToolRefused");
  assert.deepEqual(done, ["a"]);
  assert.equal(made.server.seen.length, 3);
});

const limited = (most: number) => {
  const { tools } = notes.api;
  assert.ok(tools !== undefined);
  return {
    ...notes,
    api: { ...notes.api, tools: { ...tools, day: { most, time_zone: "UTC" } } },
  };
};

test("one call spends the last place while another waits for its answer", async () => {
  const made = asking({ answer: asksFirst([]), service: limited(2) });
  isAsked(await made.run([send("a")]));
  made.gate.answer("yes");
  const taking = Deferred.makeUnsafe<true>();
  const resume = Deferred.makeUnsafe<true>();
  made.gate.state.duringTake = Deferred.succeed(taking, true).pipe(
    Effect.andThen(Deferred.await(resume)),
    Effect.asVoid
  );
  const result = made.run([send("a")]);
  await Effect.runPromise(Deferred.await(taking));
  isAsked(await made.run([send("b")]));
  await Effect.runPromise(Deferred.succeed(resume, true));
  const refused = failed(await result);
  assert.equal(refused._tag, "ToolRefused");
  assert.ok("by" in refused && refused.by === "limit");
  assert.equal(made.server.seen.length, 2);
});

test("a second send after renewal also needs room in the day's count", async () => {
  const made = asking({
    answer: () => toolReply.http(401),
    service: limited(1),
  });
  const refused = failed(await made.run([send("a")]));
  assert.equal(refused._tag, "ToolRefused");
  assert.ok("by" in refused && refused.by === "limit");
  assert.equal(made.server.seen.length, 1);
});
