// Each failure the package guards against, made to happen: records deleted after their time, a
// set closed once and never on part of it, keys of their own on each visit, leases that expire and
// are respected, one bad record not stopping the sweep, a reminder after a crash, and more.
import assert from "node:assert/strict";

import { Deferred, Effect, Fiber, Option, Schema } from "effect";
import { CallFailed, memoryState } from "iii-effect";
import { test } from "vitest";

import { whileHeld } from "../src/runtime.ts";
import { mailFlow, setFlow } from "./flows.ts";
import {
  boot,
  call,
  effectsOf,
  keysIn,
  newLedger,
  reportedMembers,
  slotOf,
  stored,
  until,
  untilEffect,
  virtualClock,
  write,
} from "./harness.ts";
import type { VirtualClock } from "./harness.ts";

/** A write from one claim to another: a renewal of a set's close. */
const renewal = (payload: unknown) =>
  JSON.stringify(payload).split('"closing"').length > 2;

const lost = (functionId: string) =>
  new CallFailed({
    code: "TIMEOUT",
    functionId,
    message: "the answer was lost",
  });

test("1. ended records are deleted after keepEnded, and a sweep no longer reads them", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const flow = mailFlow({ keepEnded: "200 millis" });
  const app = await boot(flow.layer, { ledger, state });
  try {
    await app.run(flow.start("spam1", { from: "x", text: "spam spam" }));
    await until(
      "it ended",
      () => stored(state, "flow.mail.ended", "spam1") !== undefined
    );
    assert.deepEqual(
      keysIn(state, "flow.mail"),
      [],
      "the moving scope holds only records still moving"
    );
    const endedAt = Number(stored(state, "flow.mail.ended", "spam1")?.endedAt);
    await until(
      "keepEnded has passed for it",
      () => Date.now() > endedAt + 200
    );
    await app.run(call(flow.functions.sweep, {}));
    assert.equal(
      stored(state, "flow.mail.ended", "spam1"),
      undefined,
      "deleted once older than keepEnded"
    );
    assert.equal(
      await app.run(flow.start("spam1", { from: "x", text: "spam spam" })),
      true,
      "after deletion the key is free again"
    );
  } finally {
    await app.close();
  }
});

test("2a. a crash between a set's done and its mark runs done again with the same key: one report", async () => {
  const state = memoryState();
  const ledger = newLedger();
  let dropped = 0;
  const flow = setFlow();
  const app = await boot(flow.layer, {
    // Every attempt to mark the set closed loses its answer, for the first 200 ms of retries.
    intercept: (made, proceed) => {
      const marking =
        made.functionId === "state::compare-and-set" &&
        JSON.stringify(made.payload).includes('"state":"closed"');
      if (marking && dropped < 3) {
        dropped += 1;
        return Effect.fail(lost(made.functionId));
      }
      return proceed;
    },
    ledger,
    state,
  });
  try {
    await app.run(
      flow.startMany("b1", [
        { data: { name: "a" }, key: "b1/a" },
        { data: { name: "b" }, key: "b1/b" },
      ])
    );
    await until(
      "the set reported",
      () => effectsOf(ledger, "report").length === 1,
      () => ledger
    );
    await untilEffect(
      app,
      "the set marked closed",
      Effect.sync(
        () =>
          (
            stored(state, "flow.batch.sets", "b1") as
              | { state?: string }
              | undefined
          )?.state === "closed"
      ).pipe(
        Effect.tap((closed) =>
          closed
            ? Effect.void
            : call(flow.functions.sweep, {}).pipe(Effect.ignore)
        )
      )
    );
    const calls = ledger.effects.filter((entry) => entry.fn === "report");
    assert.ok(calls.length >= 1);
    assert.ok(
      calls.every((entry) => entry.key === "batch/set/b1"),
      "every attempt carries the same key"
    );
    assert.equal(
      effectsOf(ledger, "report").length,
      1,
      "the keyed report took effect once"
    );
  } finally {
    await app.close();
  }
});

test("2b. a done that fails is tried again by the same process, not left claimed", async () => {
  const state = memoryState();
  const ledger = newLedger();
  let failures = 0;
  const flow = setFlow({
    done: () =>
      Effect.suspend(() =>
        (failures += 1) === 1 ? Effect.fail("report service down") : Effect.void
      ),
  });
  const app = await boot(flow.layer, { ledger, state });
  try {
    await app.run(flow.startMany("b2", [{ data: { name: "a" }, key: "b2/a" }]));
    await until("the first done failed", () => failures === 1);
    await untilEffect(
      app,
      "the set reported after its pause",
      Effect.sync(() => effectsOf(ledger, "report").length === 1).pipe(
        Effect.tap((done) =>
          done
            ? Effect.void
            : call(flow.functions.sweep, {}).pipe(Effect.ignore)
        )
      )
    );
  } finally {
    await app.close();
  }
});

test("2c. a member that gives up with no onFail still lets its set close, marked failed", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const flow = setFlow({
    read: (item) =>
      item.name === "bad" ? Effect.fail("unreadable") : Effect.void,
  });
  const app = await boot(flow.layer, { ledger, state });
  try {
    await app.run(
      flow.startMany("b3", [
        { data: { name: "ok" }, key: "b3/ok" },
        { data: { name: "bad" }, key: "b3/bad" },
      ])
    );
    await until(
      "the set reported",
      () => effectsOf(ledger, "report").length === 1,
      () => keysIn(state, "flow.batch")
    );
    const members = reportedMembers(ledger).toSorted();
    assert.deepEqual(members, ["b3/bad:read:failed", "b3/ok:done"]);
  } finally {
    await app.close();
  }
});

test("2d. a start cut off halfway never closes the set on the part written; starting it again finishes it", async () => {
  const state = memoryState();
  const ledger = newLedger();
  let refuse = true;
  const flow = setFlow();
  const app = await boot(flow.layer, {
    intercept: (made, proceed) =>
      refuse &&
      made.functionId === "state::compare-and-set" &&
      slotOf(made.payload)?.scope === "flow.batch" &&
      slotOf(made.payload)?.key === "b4/c"
        ? Effect.fail(lost(made.functionId))
        : proceed,
    ledger,
    state,
  });
  try {
    const items = ["a", "b", "c"].map((name) => ({
      data: { name },
      key: `b4/${name}`,
    }));
    const first = await app.run(flow.startMany("b4", items).pipe(Effect.exit));
    assert.equal(
      first._tag,
      "Failure",
      "the start was cut off at its third member"
    );
    await app.run(call(flow.functions.sweep, {}));
    await until(
      "the members written so far ended",
      () => stored(state, "flow.batch.ended", "b4/b") !== undefined
    );
    await app.run(call(flow.functions.sweep, {}));
    assert.equal(
      effectsOf(ledger, "report").length,
      0,
      "no report on two of three"
    );
    refuse = false;
    await app.run(flow.startMany("b4", items));
    await until(
      "the set reported",
      () => effectsOf(ledger, "report").length === 1
    );
    assert.equal(reportedMembers(ledger).length, 3);
  } finally {
    await app.close();
  }
});

test("2e. a done whose claim was renewed while it ran is marked closed, not run again", async () => {
  const state = memoryState();
  const ledger = newLedger();
  // Renewals every 200 ms and a done of 500 ms. A renewal (a write from one claim to another)
  // lands at once and answers 150 ms later, within its period, so one is in flight when done finishes.
  const flow = setFlow({
    done: () => Effect.sleep("500 millis"),
    leaseFor: "600 millis",
  });
  const app = await boot(flow.layer, {
    intercept: (made, proceed) =>
      made.functionId === "state::compare-and-set" &&
      slotOf(made.payload)?.scope === "flow.batch.sets" &&
      renewal(made.payload)
        ? proceed.pipe(Effect.tap(() => Effect.sleep("150 millis")))
        : proceed,
    ledger,
    state,
  });
  try {
    await app.run(flow.startMany("b5", [{ data: { name: "a" }, key: "b5/a" }]));
    await until(
      "the set reported",
      () => effectsOf(ledger, "report").length === 1
    );
    await untilEffect(
      app,
      "the set marked closed",
      Effect.sync(
        () => stored(state, "flow.batch.sets", "b5")?.state === "closed"
      )
    );
    for (let round = 0; round < 3; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one sweep after another
      await app.run(call(flow.functions.sweep, {}));
    }
    assert.equal(
      ledger.effects.filter((entry) => entry.fn === "report").length,
      1,
      "done ran once"
    );
  } finally {
    await app.close();
  }
});

test("2f. a member whose count was lost is counted by the sweep, and its set closes", async () => {
  const state = memoryState();
  const ledger = newLedger();
  let refuse = true;
  const readOfB = { ended: false };
  const flow = setFlow();
  const app = await boot(flow.layer, {
    // Counting "b6/b" into the set's row fails, as it would with the engine away at that moment.
    intercept: (made, proceed) => {
      const counting =
        made.functionId === "state::compare-and-set" &&
        slotOf(made.payload)?.scope === "flow.batch.sets";
      if (
        refuse &&
        counting &&
        JSON.stringify(made.payload).includes('"b6/b"]')
      ) {
        return Effect.fail(lost(made.functionId));
      }
      if (
        made.functionId === "batch::read" &&
        JSON.stringify(made.payload).includes('"b6/b"')
      ) {
        return proceed.pipe(
          Effect.ensuring(Effect.sync(() => (readOfB.ended = true)))
        );
      }
      return proceed;
    },
    ledger,
    state,
  });
  try {
    await app.run(
      flow.startMany("b6", [
        { data: { name: "a" }, key: "b6/a" },
        { data: { name: "b" }, key: "b6/b" },
      ])
    );
    await until(
      "both members ended",
      () =>
        stored(state, "flow.batch.ended", "b6/a") !== undefined &&
        stored(state, "flow.batch.ended", "b6/b") !== undefined
    );
    // The try that ended b6/b has returned: its count failed for good, past the journal's retries.
    await until("b6/b's try returned", () => readOfB.ended);
    assert.equal(effectsOf(ledger, "report").length, 0);
    refuse = false;
    await app.run(call(flow.functions.sweep, {}));
    await until(
      "the set reported",
      () => effectsOf(ledger, "report").length === 1,
      () => stored(state, "flow.batch.sets", "b6")
    );
  } finally {
    await app.close();
  }
});

test("3. a record that comes back to a question asks again, and a second send has a key of its own", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const flow = mailFlow();
  const app = await boot(flow.layer, { ledger, state });
  try {
    await app.run(flow.start("m", { from: "di", text: "bug", twice: true }));
    await until("the first question", () => ledger.raised.length === 1);
    await app.run(
      call(flow.functions.answer, { choice: "send", key: "mail/m/2" })
    );
    await until(
      "the second question",
      () => ledger.raised.length === 2,
      () => ({ ledger, record: stored(state, "flow.mail", "m") })
    );
    assert.deepEqual(
      ledger.raised.map((item) => item.key),
      ["mail/m/2", "mail/m/4"]
    );
    const stale = await app.run(
      call(flow.functions.answer, { choice: "send", key: "mail/m/2" })
    );
    assert.equal(
      stale.outcome,
      "already answered",
      "an answer to the old question changes nothing"
    );
    await app.run(
      call(flow.functions.answer, { choice: "send", key: "mail/m/4" })
    );
    await until(
      "the second send",
      () => effectsOf(ledger, "send").length === 2,
      () => ledger.effects
    );
    assert.deepEqual(
      effectsOf(ledger, "send").map((entry) => entry.key),
      ["mail/m/send/3", "mail/m/send/5"]
    );
  } finally {
    await app.close();
  }
});

test("4. a live process's lease is respected by another copy, and taken over once that process dies", async () => {
  const state = memoryState();
  const ledger = newLedger();
  let drafts = 0;
  const slow = mailFlow({
    draft: () =>
      Effect.suspend(() => ((drafts += 1) === 1 ? Effect.never : Effect.void)),
  });
  const first = await boot(slow.layer, { ledger, state });
  await first.run(slow.start("m", { from: "ed", text: "bug" }));
  await until("the first try started", () => drafts === 1);
  const second = await boot(slow.layer, { ledger, state });
  try {
    // Sweep from the other copy until the first copy has renewed its lease three times, each
    // renewal pushing its expiry past what the previous one allowed.
    const renewals = new Set<number>();
    await untilEffect(
      second,
      "three renewals of the first copy's lease, the other copy sweeping meanwhile",
      call(slow.functions.sweep, {}).pipe(
        Effect.map(() => {
          const lease = stored(state, "flow.mail", "m")?.lease;
          if (typeof lease === "object" && lease !== null && "until" in lease) {
            renewals.add(Number(lease.until));
          }
          return renewals.size >= 3;
        })
      )
    );
    assert.equal(
      drafts,
      1,
      "the other copy left the record alone while its lease was renewed"
    );
    await first.close();
    await untilEffect(
      second,
      "the second copy took over",
      Effect.sync(() => drafts === 2).pipe(
        Effect.tap((taken) =>
          taken
            ? Effect.void
            : call(slow.functions.sweep, {}).pipe(Effect.ignore)
        )
      )
    );
    await until("the question", () => ledger.raised.length === 1);
  } finally {
    await second.close();
  }
});

test("4b. a try delivered again while the lease is being taken is turned away", async () => {
  const state = memoryState();
  const ledger = newLedger();
  let drafts = 0;
  let slowLease = true;
  const taking = { started: false };
  const flow = mailFlow({ draft: () => Effect.sync(() => (drafts += 1)) });
  const app = await boot(flow.layer, {
    intercept: (made, proceed) =>
      slowLease &&
      made.functionId === "state::compare-and-set" &&
      JSON.stringify(made.payload).includes('"attempts":1')
        ? Effect.sync(() => (taking.started = true)).pipe(
            Effect.andThen(proceed),
            Effect.tap(() => Effect.sleep("150 millis"))
          )
        : proceed,
    ledger,
    state,
  });
  try {
    await app.run(flow.start("m", { from: "fa", text: "bug" }));
    await until("the lease is being taken", () => taking.started);
    const { draft } = flow.functions.stages;
    assert.ok(draft !== undefined);
    const again = await app.run(call(draft, { key: "m", visit: 1 }));
    assert.ok(["not now", "taken"].includes(again.outcome), again.outcome);
    slowLease = false;
    await until("the question", () => ledger.raised.length === 1);
    assert.equal(drafts, 1);
  } finally {
    await app.close();
  }
});

test("5. a record that cannot be read is reported, and the sweep goes on to the others", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const flow = mailFlow();
  write(state, "flow.mail", "junk", { key: "junk", what: "not a record" });
  write(state, "flow.mail", "old", {
    attempts: 0,
    data: { from: 7 },
    enteredAt: 0,
    history: [],
    key: "old",
    stage: "ask",
    v: 1,
    visit: 2,
  });
  const app = await boot(flow.layer, { ledger, state });
  try {
    await app.run(flow.start("good", { from: "gu", text: "bug" }));
    const swept = await app.run(call(flow.functions.sweep, {}));
    assert.deepEqual(swept.unreadable, ["junk"]);
    assert.deepEqual(swept.failed, ["old"]);
    await until("the good mail's question", () =>
      ledger.raised.some((item) => item.key === "mail/good/2")
    );
    assert.match(
      String(stored(state, "flow.mail", "old")?.broken),
      /Expected string/u
    );
  } finally {
    await app.close();
  }
});

test("6. a crash between sending a reminder and marking it sends it again with the same key", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const flow = mailFlow({ remindAfter: "50 millis" });
  // The process "dies" right after the notice went out, before the flow hears back.
  const sent = Promise.withResolvers<undefined>();
  const first = await boot(flow.layer, {
    hooks: {
      after: (fn) =>
        fn === "notify"
          ? Effect.sync(() => {
              sent.resolve(undefined);
            }).pipe(Effect.andThen(Effect.never))
          : Effect.void,
    },
    ledger,
    state,
  });
  const crashed = (async () => {
    await sent.promise;
    await first.close();
  })();
  await first.run(flow.start("m", { from: "gi", text: "bug" }));
  await crashed;
  await until("the reminder went out", () =>
    ledger.effects.some((entry) => entry.fn === "notify")
  );
  await until(
    "the reminder's record was left claimed",
    () => stored(state, "flow.mail", "m")?.reminding !== undefined
  );
  const second = await boot(flow.layer, { ledger, state });
  try {
    await until(
      "the reminder marked",
      () => stored(state, "flow.mail", "m")?.reminded === true,
      () => stored(state, "flow.mail", "m")
    );
    const reminders = ledger.effects.filter((entry) => entry.fn === "notify");
    assert.equal(reminders.length, 2, "sent again after the crash");
    assert.equal(
      reminders[1]?.repeat,
      true,
      "with the same key, so a keyed notice takes effect once"
    );
  } finally {
    await second.close();
  }
});

test("7. list shows what each record waits for", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const flow = mailFlow();
  const app = await boot(flow.layer, { ledger, state });
  try {
    await app.run(flow.start("a", { from: "ha", text: "bug" }));
    await app.run(flow.start("s", { from: "ha", text: "spam" }));
    await until("a waits for the person", () => ledger.raised.length === 1);
    await until(
      "s ended",
      () => stored(state, "flow.mail.ended", "s") !== undefined
    );
    const moving = await app.run(call(flow.functions.list, {}));
    assert.deepEqual(
      moving.records.map((record) => [
        record.key,
        record.stage,
        record.waiting,
      ]),
      [["a", "ask", "person"]]
    );
    const ended = await app.run(call(flow.functions.list, { ended: true }));
    assert.deepEqual(
      ended.records.map((record) => [record.key, record.stage, record.waiting]),
      [["s", "ignored", "ended"]]
    );
  } finally {
    await app.close();
  }
});

test("8. a try whose end could not be written leaves no lease that blocks this process", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const outage = { drafts: 0, on: false, triesEnded: 0 };
  const flow = mailFlow({
    draft: () =>
      Effect.sync(() => {
        outage.drafts += 1;
        // The state worker goes away just as the first try finishes, longer than its retries last.
        outage.on = outage.drafts === 1;
      }),
  });
  const app = await boot(flow.layer, {
    intercept: (made, proceed) => {
      if (outage.on && made.functionId === "state::compare-and-set") {
        return Effect.fail(lost(made.functionId));
      }
      if (made.functionId === "mail::draft") {
        return proceed.pipe(
          Effect.ensuring(Effect.sync(() => (outage.triesEnded += 1)))
        );
      }
      return proceed;
    },
    ledger,
    state,
  });
  try {
    await app.run(flow.start("m", { from: "lu", text: "bug" }));
    await until("the first try ran", () => outage.drafts === 1);
    // The try has ended, past every retry of its last writes: its lease is left behind.
    await until("the first try ended", () => outage.triesEnded === 1);
    assert.ok(
      stored(state, "flow.mail", "m")?.lease !== undefined,
      "the lease was left behind"
    );
    outage.on = false;
    await untilEffect(
      app,
      "the question, tried again by the same process",
      Effect.sync(() => ledger.raised.length === 1).pipe(
        Effect.tap((asked) =>
          asked
            ? Effect.void
            : call(flow.functions.sweep, {}).pipe(Effect.ignore)
        )
      )
    );
  } finally {
    await app.close();
  }
});

test("9. a reminder declared at most once is not sent again when its answer is lost, but is when nobody served the call", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const plan = { unserved: 1, lostAnswers: 1 };
  const flow = mailFlow({
    remindAfter: "50 millis",
    remindDelivery: "at-most-once",
  });
  const app = await boot(flow.layer, {
    hooks: {
      // The notice goes out, and its answer is lost on the way back.
      after: (fn) =>
        fn === "notify" && plan.lostAnswers > 0
          ? Effect.sync(() => (plan.lostAnswers -= 1)).pipe(
              Effect.andThen(Effect.die("answer lost"))
            )
          : Effect.void,
    },
    // Before that, the first call finds nobody serving the notice: it never ran.
    intercept: (made, proceed) => {
      if (made.functionId === "out::notify" && plan.unserved > 0) {
        plan.unserved -= 1;
        return Effect.fail(
          new CallFailed({
            code: "function_not_found",
            functionId: made.functionId,
            message: "not found",
          })
        );
      }
      return proceed;
    },
    ledger,
    state,
  });
  try {
    await app.run(flow.start("r", { from: "qu", text: "bug" }));
    await until(
      "the reminder marked sent",
      () => stored(state, "flow.mail", "r")?.reminded === true,
      () => stored(state, "flow.mail", "r")
    );
    await until(
      "the unserved call tried again, and its notice sent",
      () => plan.unserved === 0 && plan.lostAnswers === 0
    );
    await app.run(call(flow.functions.sweep, {}));
    assert.equal(plan.unserved, 0, "the unserved call was tried again");
    assert.equal(
      ledger.effects.filter((entry) => entry.fn === "notify").length,
      1,
      "sent once, its lost answer not followed by a second"
    );
  } finally {
    await app.close();
  }
});

test("10. a try that cannot renew its lease stops before another copy may take it over", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const seen = {
    aRunning: false,
    aStopped: false,
    overlapped: false,
    tries: 0,
  };
  const flow = mailFlow({
    draft: () =>
      Effect.suspend(() => {
        seen.tries += 1;
        if (seen.tries > 1) {
          seen.overlapped ||= seen.aRunning;
          return Effect.void;
        }
        seen.aRunning = true;
        return Effect.never.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              seen.aRunning = false;
              seen.aStopped = true;
            })
          )
        );
      }),
  });
  // Time moves only when the test moves it, the same for both copies: a stall of this test's
  // process cannot carry copy A past the time it must stop, as it would on a loaded runner.
  const clock = await virtualClock();
  // Copy A's writes to state fail once its try is under way, as if its state worker were away.
  const first = await boot(flow.layer, {
    clock,
    intercept: (made, proceed) =>
      seen.aRunning && made.functionId === "state::compare-and-set"
        ? Effect.fail(lost(made.functionId))
        : proceed,
    ledger,
    state,
  });
  const second = await boot(flow.layer, { clock, ledger, state });
  try {
    await first.run(flow.start("l", { from: "ve", text: "bug" }));
    await until("copy A's try is running", () => seen.aRunning);
    // Copy B sweeps after every 10 ms until it takes the try over.
    await clock.stepUntil("copy B took the try over", () => seen.tries >= 2, {
      each: async () => {
        await second.run(call(flow.functions.sweep, {}).pipe(Effect.ignore));
      },
    });
    assert.ok(seen.aStopped, "copy A stopped its try");
    assert.equal(
      seen.overlapped,
      false,
      "the two copies never ran the try at once"
    );
  } finally {
    await first.close();
    await second.close();
    await clock.close();
  }
});

/** A compare-and-set that writes a record holding a lease: the take of a lease, or its renewal. */
const leaseWritten = Schema.decodeUnknownOption(
  Schema.Struct({
    value: Schema.Struct({
      lease: Schema.Struct({ until: Schema.Finite }),
    }),
  })
);

/** A draft that runs until it is stopped, noting when on `clock`. */
const untilStopped =
  (clock: VirtualClock, seen: { running: boolean; stoppedAt: number }) => () =>
    Effect.suspend(() => {
      seen.running = true;
      return Effect.never.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            seen.running = false;
            seen.stoppedAt = clock.now();
          })
        )
      );
    });

test("10b. a try whose start used up its lease does not run, and is not counted", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const clock = await virtualClock();
  const landed = await Effect.runPromise(Deferred.make<boolean>());
  const seen = { leaseUntil: 0, running: false, stoppedAt: 0 };
  const flow = mailFlow({
    draft: untilStopped(clock, seen),
  });
  // The write that takes the lease lands when the test says, as a slow state worker's would;
  // every renewal after it fails, as if that worker then went away.
  const app = await boot(flow.layer, {
    clock,
    intercept: (made, proceed) => {
      const written = leaseWritten(made.payload);
      if (
        made.functionId !== "state::compare-and-set" ||
        Option.isNone(written)
      ) {
        return proceed;
      }
      if (seen.leaseUntil !== 0) {
        return Effect.fail(lost(made.functionId));
      }
      seen.leaseUntil = written.value.value.lease.until;
      return Deferred.await(landed).pipe(Effect.andThen(proceed));
    },
    ledger,
    state,
  });
  try {
    await app.run(flow.start("s", { from: "ve", text: "bug" }));
    await until("the try is taking its lease", () => seen.leaseUntil !== 0);
    // Two thirds of the lease go by before the write lands.
    await clock.adjust("200 millis");
    await Effect.runPromise(Deferred.succeed(landed, true));
    await clock.stepUntil("the try gave its lease up to be tried again", () => {
      const record = stored(state, "flow.mail", "s");
      return record?.lease === undefined && record?.retryAt !== undefined;
    });
    assert.equal(seen.running, false, "the try is not running");
    // A third of the lease was left when the write landed: too little to start on.
    assert.equal(seen.stoppedAt, 0, "the try never started");
    // It did nothing, so it is not one of the stage's tries.
    assert.equal(
      stored(state, "flow.mail", "s")?.attempts,
      0,
      "a try that never started is not counted"
    );
  } finally {
    await app.close();
    await clock.close();
  }
});

test("10d. a try whose start was slow keeps running while its renewals are answered", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const clock = await virtualClock();
  const landed = await Effect.runPromise(Deferred.make<boolean>());
  const seen = { leaseUntil: 0, running: false, stoppedAt: 0 };
  const flow = mailFlow({
    draft: untilStopped(clock, seen),
  });
  // Only the write that takes the lease is slow; every renewal after it is answered.
  const app = await boot(flow.layer, {
    clock,
    intercept: (made, proceed) => {
      const written = leaseWritten(made.payload);
      if (
        made.functionId !== "state::compare-and-set" ||
        Option.isNone(written) ||
        seen.leaseUntil !== 0
      ) {
        return proceed;
      }
      seen.leaseUntil = written.value.value.lease.until;
      return Deferred.await(landed).pipe(Effect.andThen(proceed));
    },
    ledger,
    state,
  });
  try {
    await app.run(flow.start("d", { from: "ve", text: "bug" }));
    await until("the try is taking its lease", () => seen.leaseUntil !== 0);
    // Half the lease goes by before the write lands: less than a period is left before the stop.
    await clock.adjust("150 millis");
    await Effect.runPromise(Deferred.succeed(landed, true));
    await until("the try is running", () => seen.running);
    // Well past the lease it was first given: it holds on by renewing, not by luck.
    await clock.stepUntil(
      "two whole leases went by",
      () => clock.now() >= seen.leaseUntil + 600
    );
    assert.equal(seen.running, true, "the try is still running");
    assert.equal(seen.stoppedAt, 0, "the try was never stopped");
    const held = leaseWritten({ value: stored(state, "flow.mail", "d") });
    assert.ok(
      Option.isSome(held) && held.value.value.lease.until > seen.leaseUntil,
      "its lease was renewed"
    );
  } finally {
    await app.close();
    await clock.close();
  }
});

test("10e. a visit whose lease is written too late every time gives up, saying leaseFor is too short", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const clock = await virtualClock();
  const seen = { running: false, stoppedAt: 0 };
  const pending: Deferred.Deferred<boolean>[] = [];
  const flow = mailFlow({
    draft: untilStopped(clock, seen),
  });
  // Every write that takes the lease lands only when the test says: a state worker too slow for
  // this leaseFor.
  const app = await boot(flow.layer, {
    clock,
    intercept: (made, proceed) =>
      made.functionId === "state::compare-and-set" &&
      Option.isSome(leaseWritten(made.payload))
        ? Effect.gen(function* slowTake() {
            const landed = yield* Deferred.make<boolean>();
            pending.push(landed);
            yield* Deferred.await(landed);
          }).pipe(Effect.andThen(proceed))
        : proceed,
    ledger,
    state,
  });
  try {
    await app.run(flow.start("e", { from: "ve", text: "bug" }));
    // Each of five takes lands with two thirds of the lease gone: never enough left to start on.
    const landLate = async (late: number): Promise<void> => {
      if (late >= 5) {
        return;
      }
      await clock.stepUntil(
        `take ${late + 1} is being written`,
        () => pending.length > late,
        { within: 5000 }
      );
      await clock.adjust("200 millis");
      const landed = pending[late];
      assert.ok(landed !== undefined, "a take is waiting");
      await Effect.runPromise(Deferred.succeed(landed, true));
      await landLate(late + 1);
    };
    await landLate(0);
    await clock.stepUntil(
      "the record gave up",
      () => stored(state, "flow.mail", "e")?.failed !== undefined,
      { within: 5000 }
    );
    assert.match(
      String(stored(state, "flow.mail", "e")?.failed),
      /leaseFor is too short/u,
      "it says why"
    );
    assert.equal(seen.stoppedAt, 0, "the stage never ran");
  } finally {
    await app.close();
    await clock.close();
  }
});

/** A compare-and-set that writes a reminder's claim. */
const reminderClaimed = Schema.decodeUnknownOption(
  Schema.Struct({
    value: Schema.Struct({
      reminding: Schema.Struct({ until: Schema.Finite }),
    }),
  })
);

test("9b. an at-most-once reminder refused at its start is sent later, not dropped", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const clock = await virtualClock();
  const landed = await Effect.runPromise(Deferred.make<boolean>());
  const seen = { claims: 0 };
  const flow = mailFlow({
    remindAfter: "50 millis",
    remindDelivery: "at-most-once",
  });
  // The first claim of the reminder lands only when the test says; later ones land at once.
  const app = await boot(flow.layer, {
    clock,
    intercept: (made, proceed) => {
      if (
        made.functionId !== "state::compare-and-set" ||
        Option.isNone(reminderClaimed(made.payload))
      ) {
        return proceed;
      }
      seen.claims += 1;
      return seen.claims === 1
        ? Deferred.await(landed).pipe(Effect.andThen(proceed))
        : proceed;
    },
    ledger,
    state,
  });
  try {
    await app.run(flow.start("q", { from: "qu", text: "bug" }));
    await clock.stepUntil(
      "the reminder is being claimed",
      () => seen.claims >= 1,
      {
        within: 5000,
      }
    );
    // Too much of the claim's lease is gone when it lands: the reminder is not started.
    await clock.adjust("250 millis");
    assert.equal(effectsOf(ledger, "notify").length, 0, "nothing sent yet");
    await Effect.runPromise(Deferred.succeed(landed, true));
    // Refused at its start, it waits as a failed reminder does, not a second.
    await clock.adjust("5 seconds");
    assert.equal(seen.claims, 1, "not claimed again within five seconds");
    await clock.stepUntil(
      "the reminder sent after all",
      () => effectsOf(ledger, "notify").length >= 1,
      // A reminder refused at its start waits as a failed one does, half a minute.
      { within: 40_000 }
    );
    assert.equal(effectsOf(ledger, "notify").length, 1, "sent once");
    assert.ok(seen.claims >= 2, "sent by a later claim, the first one refused");
    assert.equal(
      stored(state, "flow.mail", "q")?.reminded,
      true,
      "marked sent once it was"
    );
  } finally {
    await app.close();
    await clock.close();
  }
});

test("10f. a held run interrupted from outside ends its work before the caller's own cleanup runs", async () => {
  const order: string[] = [];
  const program = Effect.gen(function* interrupted() {
    const started = yield* Deferred.make<boolean>();
    const work = Deferred.succeed(started, true).pipe(
      Effect.andThen(Effect.never),
      Effect.ensuring(
        Effect.sleep("30 millis").pipe(
          Effect.andThen(Effect.sync(() => order.push("work ended")))
        )
      )
    );
    const now = Date.now();
    // The caller's cleanup, as a try's: the token leaves `running`, so this process sees the lease
    // as free. It must come after the work has ended.
    const held = yield* Effect.forkChild(
      whileHeld(
        { id: "test", leaseMillis: 60_000 },
        now + 60_000,
        () => Effect.succeed(true),
        work
      ).pipe(Effect.ensuring(Effect.sync(() => order.push("lease freed"))))
    );
    yield* Deferred.await(started);
    yield* Fiber.interrupt(held);
  });
  await Effect.runPromise(program);
  assert.deepEqual(
    order,
    ["work ended", "lease freed"],
    "the work, its finalizer included, ended before the caller let go of the lease"
  );
});

test("10g. a take that read the record before another try gave it up is refused, not run", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const held = await Effect.runPromise(Deferred.make<boolean>());
  const seen = { ran: false, takes: 0, takeDone: false };
  const flow = mailFlow({
    draft: () =>
      Effect.sync(() => {
        seen.ran = true;
      }),
  });
  // The first write that takes the lease waits for the test, as a slow state worker's would.
  const app = await boot(flow.layer, {
    intercept: (made, proceed) => {
      if (
        made.functionId !== "state::compare-and-set" ||
        Option.isNone(leaseWritten(made.payload))
      ) {
        return proceed;
      }
      seen.takes += 1;
      return seen.takes === 1
        ? Deferred.await(held).pipe(
            Effect.andThen(proceed),
            Effect.ensuring(
              Effect.sync(() => {
                seen.takeDone = true;
              })
            )
          )
        : proceed;
    },
    ledger,
    state,
  });
  try {
    await app.run(flow.start("g", { from: "ve", text: "bug" }));
    await until("the take is being written", () => seen.takes >= 1);
    // Meanwhile another try gave the record up, its count back where this take read it.
    const record = stored(state, "flow.mail", "g");
    assert.ok(record !== undefined, "the record is stored");
    write(state, "flow.mail", "g", {
      ...record,
      failed: "given up by another try",
    });
    await Effect.runPromise(Deferred.succeed(held, true));
    await until("the take was answered", () => seen.takeDone);
    await app.run(call(flow.functions.sweep, {}));
    assert.equal(seen.ran, false, "the stage did not run on a record given up");
    assert.equal(
      stored(state, "flow.mail", "g")?.failed,
      "given up by another try",
      "the give-up stands"
    );
  } finally {
    await app.close();
  }
});

test("10h. only late starts in a row give a visit up: a try that started clears the run", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const clock = await virtualClock();
  // Four late takes, one that lands in time and whose try fails, then one more late take.
  const plan = ["late", "late", "late", "late", "on time", "late"];
  const pending: Deferred.Deferred<boolean>[] = [];
  const seen = { takes: 0 };
  const flow = mailFlow({
    draft: () => Effect.fail("the draft failed"),
  });
  const app = await boot(flow.layer, {
    clock,
    intercept: (made, proceed) => {
      if (
        made.functionId !== "state::compare-and-set" ||
        Option.isNone(leaseWritten(made.payload))
      ) {
        return proceed;
      }
      const which = plan[seen.takes];
      seen.takes += 1;
      return which === "late"
        ? Effect.gen(function* slowTake() {
            const landed = yield* Deferred.make<boolean>();
            pending.push(landed);
            yield* Deferred.await(landed);
          }).pipe(Effect.andThen(proceed))
        : proceed;
    },
    ledger,
    state,
  });
  try {
    await app.run(flow.start("h", { from: "ve", text: "bug" }));
    const drive = async (take: number, late: number): Promise<void> => {
      if (take >= plan.length) {
        return;
      }
      await clock.stepUntil(`take ${take + 1}`, () => seen.takes > take, {
        within: 10_000,
      });
      if (plan[take] !== "late") {
        await drive(take + 1, late);
        return;
      }
      await clock.adjust("200 millis");
      const landed = pending[late];
      assert.ok(landed !== undefined, "a late take is waiting");
      await Effect.runPromise(Deferred.succeed(landed, true));
      await drive(take + 1, late + 1);
    };
    await drive(0, 0);
    await clock.stepUntil(
      "the last late start was counted",
      () => stored(state, "flow.mail", "h")?.lateStarts === 1,
      { within: 10_000 }
    );
    const record = stored(state, "flow.mail", "h");
    assert.equal(record?.failed, undefined, "it did not give up");
    assert.equal(record?.attempts, 1, "the try that started counted once");
  } finally {
    await app.close();
    await clock.close();
  }
});

/** A compare-and-set that gives a record up. */
const givenUp = Schema.decodeUnknownOption(
  Schema.Struct({ value: Schema.Struct({ failed: Schema.String }) })
);

test("10i. a give-up on a last try read before another copy took the lease leaves that lease alone", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const seen = { running: false };
  const flow = mailFlow({
    draft: () =>
      Effect.suspend(() => {
        seen.running = true;
        return Effect.never.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              seen.running = false;
            })
          )
        );
      }),
  });
  // A record on its last try, its lease gone: a crash cut that try off.
  const first = await boot(flow.layer, { ledger, state });
  await first.run(flow.start("i", { from: "ve", text: "bug" }));
  await until("the first try is running", () => seen.running);
  await first.close();
  const cut = stored(state, "flow.mail", "i");
  assert.ok(cut !== undefined, "the record is stored");
  const { lease: _lease, retryAt: _retry, ...free } = cut;
  write(state, "flow.mail", "i", { ...free, attempts: 3 });
  const held = await Effect.runPromise(Deferred.make<boolean>());
  const answered = { entered: false, giveUp: false };
  // This copy's give-up waits for the test, as a slow state worker's would.
  const app = await boot(flow.layer, {
    intercept: (made, proceed) =>
      made.functionId === "state::compare-and-set" &&
      Option.isSome(givenUp(made.payload))
        ? Effect.sync(() => {
            answered.entered = true;
          }).pipe(
            Effect.andThen(Deferred.await(held)),
            Effect.andThen(proceed),
            Effect.ensuring(
              Effect.sync(() => {
                answered.giveUp = true;
              })
            )
          )
        : proceed,
    ledger,
    state,
  });
  try {
    const sweeping = app.run(call(flow.functions.sweep, {}));
    await until("the give-up is being written", () => answered.entered);
    // Meanwhile another copy put its late start back and took the lease: its code runs.
    const now = Date.now();
    write(state, "flow.mail", "i", {
      ...free,
      attempts: 3,
      lease: { owner: "another-copy#1", until: now + 60_000 },
    });
    await Effect.runPromise(Deferred.succeed(held, true));
    await sweeping;
    await until("the give-up was answered", () => answered.giveUp);
    const after = stored(state, "flow.mail", "i");
    assert.match(
      JSON.stringify(after?.lease ?? null),
      /another-copy#1/u,
      "the other copy keeps its lease"
    );
    assert.equal(
      after?.failed,
      undefined,
      "the record was not given up under it"
    );
  } finally {
    await app.close();
  }
});

test("10c. a try whose lease another copy took stops at its next renewal", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const clock = await virtualClock();
  const seen = { running: false, stoppedAt: 0 };
  const flow = mailFlow({
    draft: untilStopped(clock, seen),
  });
  const app = await boot(flow.layer, { clock, ledger, state });
  try {
    await app.run(flow.start("t", { from: "ve", text: "bug" }));
    await until("the try is running", () => seen.running);
    const record = stored(state, "flow.mail", "t");
    const held = leaseWritten({ value: record });
    assert.ok(Option.isSome(held), "the try holds a lease");
    const runsOut = held.value.value.lease.until;
    // Another copy found the lease run out (this process paused, its clock ahead) and took it.
    write(state, "flow.mail", "t", {
      ...record,
      lease: { owner: "another-copy#1", until: clock.now() + 300 },
    });
    await clock.stepUntil("the try stopped", () => seen.stoppedAt > 0);
    assert.ok(
      seen.stoppedAt < runsOut - 100,
      `it stopped at ${seen.stoppedAt}, on finding the lease gone, not a third of a lease before its own ran out at ${runsOut}`
    );
  } finally {
    await app.close();
    await clock.close();
  }
});
