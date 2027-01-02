// What a flow does when nothing goes wrong, and when its code or its process changes under it.
import assert from "node:assert/strict";

import { Cause, Effect, Layer, PubSub, Schema, Stream } from "effect";
import { CallFailed, memoryState } from "iii-effect";
import { test } from "vitest";

import { defineFlow, goto } from "../src/index.ts";
import { Mail, mailFlow, setFlow } from "./flows.ts";
import {
  boot,
  call,
  effectsOf,
  keysIn,
  newLedger,
  send,
  stored,
  until,
  untilEffect,
  write,
} from "./harness.ts";

test("a mail is drafted, asked about, answered with edited text and sent once", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const flow = mailFlow();
  const app = await boot(flow.layer, { ledger, state });
  try {
    assert.equal(
      await app.run(flow.start("m1", { from: "ana", text: "it crashes" })),
      true
    );
    assert.equal(
      await app.run(flow.start("m1", { from: "ana", text: "it crashes" })),
      false,
      "the same mail twice starts one record"
    );
    await until(
      "the question",
      () => ledger.raised.length === 1,
      () => ledger
    );
    assert.deepEqual(ledger.raised[0], {
      body: "Thanks, ana",
      key: "mail/m1/2",
      title: "Reply to ana?",
    });
    const answered = await app.run(
      call(flow.functions.answer, {
        choice: "send",
        key: "mail/m1/2",
        text: "Fixed in 1.2",
      })
    );
    assert.equal(answered.outcome, "send");
    await until(
      "the send",
      () => effectsOf(ledger, "send").length === 1,
      () => ledger
    );
    await until(
      "the end",
      () => stored(state, "flow.mail.ended", "m1") !== undefined
    );
    const got = await app.run(call(flow.functions.get, { key: "m1" }));
    assert.equal(got.waiting, "ended");
    assert.match(got.diagram, /ends: ignored, sent {2}← here, skipped/u);
    assert.equal(
      stored(state, "flow.mail", "m1"),
      undefined,
      "an ended record leaves the moving scope"
    );
    const second = await app.run(
      call(flow.functions.answer, { choice: "send", key: "mail/m1/2" })
    );
    assert.equal(second.outcome, "already answered");
    assert.equal(effectsOf(ledger, "send").length, 1);
  } finally {
    await app.close();
  }
});

test("a failed try is tried again at its time, without waiting for a sweep", async () => {
  const state = memoryState();
  const ledger = newLedger();
  let tries = 0;
  const flow = mailFlow({
    backoff: "100 millis",
    draft: () =>
      Effect.suspend(() =>
        (tries += 1) < 3 ? Effect.fail("model busy") : Effect.void
      ),
  });
  const app = await boot(flow.layer, { ledger, state });
  try {
    const started = Date.now();
    await app.run(flow.start("m2", { from: "bo", text: "broken" }));
    await until(
      "the question after two failed tries",
      () => ledger.raised.length === 1,
      () => stored(state, "flow.mail", "m2")
    );
    const took = Date.now() - started;
    assert.equal(tries, 3);
    // 100 ms, then 200 ms: due at about 300 ms. The sweep's timer (every 30 s) never fired.
    assert.ok(took >= 280 && took < 5000, `took ${took} ms`);
  } finally {
    await app.close();
  }
});

test("a record whose code changed shape is migrated when read; a fix reaches it", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const v1 = mailFlow();
  const first = await boot(v1.layer, { ledger, state });
  await first.run(v1.start("m3", { from: "cy", text: "help" }));
  await until("v1's question", () => ledger.raised.length === 1);
  await first.close();
  // v2 requires `priority`; its migrate fills it for records written by v1.
  const v2 = mailFlow({
    migrate: {
      migrate: (old) => ({
        ...Schema.decodeUnknownSync(Mail)(old),
        reply: "migrated",
      }),
      version: 2,
    },
  });
  const app = await boot(v2.layer, { ledger, state });
  try {
    const answered = await app.run(
      call(v2.functions.answer, { choice: "send", key: "mail/m3/2" })
    );
    assert.equal(answered.outcome, "send");
    await until(
      "the send",
      () => effectsOf(ledger, "send").length === 1,
      () => stored(state, "flow.mail", "m3")
    );
    const ended = Schema.decodeUnknownSync(Schema.Struct({ data: Mail }))(
      stored(state, "flow.mail.ended", "m3")
    );
    assert.equal(
      ended.data.reply,
      "migrated",
      "v2's migrate ran on the record v1 wrote"
    );
  } finally {
    await app.close();
  }
});

test("a move the declaration does not allow is refused at run time, and the record gives up", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const flow = defineFlow({
    data: Schema.Struct({ n: Schema.Int }),
    description: "Moves where it may not",
    flush: false,
    id: "astray",
    leaseFor: "300 millis",
    retryStateFor: "200 millis",
    stages: {
      first: {
        attempts: 1,
        label: "First",
        next: ["second"],
        run: () => Effect.succeed(goto("third")),
      },
      second: "end",
      third: "end",
    },
    start: "first",
    worker: "test-flow",
  });
  const app = await boot(flow.layer, { ledger, state });
  try {
    await app.run(flow.start("r", { n: 1 }));
    await until(
      "it gave up",
      () => stored(state, "flow.astray", "r")?.failed !== undefined,
      () => stored(state, "flow.astray", "r")
    );
    assert.match(
      String(stored(state, "flow.astray", "r")?.failed),
      /first may not move to third/u
    );
  } finally {
    await app.close();
  }
});

// Never run: it only has to fail the typecheck where marked.
export const typoInGoto = () =>
  defineFlow({
    data: Schema.Struct({ n: Schema.Int }),
    description: "A typo",
    id: "typo",
    stages: {
      done: "end",
      first: {
        label: "First",
        next: ["done"],
        // @ts-expect-error "dnoe" is not a stage: the compiler refuses the move.
        run: () => Effect.succeed(goto("dnoe")),
      },
    },
    start: "first",
    worker: "test-flow",
  });

test("a held stage parks every record and resumes them all when released", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const hold = { on: true };
  const flow = setFlow({ gate: Effect.sync(() => !hold.on) });
  const app = await boot(flow.layer, { ledger, state });
  try {
    const items = ["a", "b", "c", "d"].map((name) => ({
      data: { name },
      key: `h/${name}`,
    }));
    await app.run(flow.startMany("h", items));
    await until("every record parked", () =>
      items.every(
        (item) => stored(state, "flow.batch", item.key)?.parked === true
      )
    );
    hold.on = false;
    await app.run(call(flow.functions.sweep, {}));
    await until(
      "the set reported",
      () => effectsOf(ledger, "report").length === 1,
      () => keysIn(state, "flow.batch")
    );
  } finally {
    await app.close();
  }
});

test("at most `concurrency` records run a stage at once", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const now = { running: 0, most: 0 };
  const flow = setFlow({
    read: () =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          now.running += 1;
          now.most = Math.max(now.most, now.running);
        }),
        () => Effect.sleep("30 millis"),
        () => Effect.sync(() => (now.running -= 1))
      ),
  });
  const app = await boot(flow.layer, { ledger, state });
  try {
    await app.run(
      flow.startMany(
        "c",
        Array.from({ length: 8 }, (_, n) => ({
          data: { name: `${n}` },
          key: `c/${n}`,
        }))
      )
    );
    await until(
      "the set reported",
      () => effectsOf(ledger, "report").length === 1
    );
    assert.equal(
      now.most,
      2,
      "the stage's concurrency is 2, and it was reached"
    );
  } finally {
    await app.close();
  }
});

test("a try cut off by a crash runs again after a restart, and counts", async () => {
  const state = memoryState();
  const ledger = newLedger();
  let drafts = 0;
  const flow = mailFlow({
    draft: () =>
      Effect.suspend(() => ((drafts += 1) === 1 ? Effect.never : Effect.void)),
  });
  const first = await boot(flow.layer, { ledger, state });
  await first.run(flow.start("k", { from: "jo", text: "bug" }));
  await until("the first try started", () => drafts === 1);
  await first.close();
  const second = await boot(flow.layer, { ledger, state });
  try {
    await until(
      "the question, after the lease ran out",
      () => ledger.raised.length === 1,
      () => stored(state, "flow.mail", "k")
    );
    assert.equal(drafts, 2);
    assert.equal(stored(state, "flow.mail", "k")?.visit, 2);
  } finally {
    await second.close();
  }
});

test("a catch-up starts what the trigger missed, once, and moves its cursor", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const inbox = [
    { at: "1", data: { from: "ka", text: "bug" }, key: "c1" },
    { at: "2", data: { from: "li", text: "bug" }, key: "c2" },
  ];
  const polls: (string | undefined)[] = [];
  const flow = mailFlow({
    poll: (cursor) =>
      Effect.sync(() => {
        polls.push(cursor);
        const items = inbox.filter(
          (mail) => cursor === undefined || mail.at > cursor
        );
        return {
          cursor: inbox.at(-1)?.at ?? cursor ?? "",
          items: items.map(({ data, key }) => ({ data, key })),
        };
      }),
  });
  const app = await boot(flow.layer, { ledger, state });
  try {
    // The trigger saw c1 already; c2 arrived while the worker was down.
    await until(
      "both questions",
      () => ledger.raised.length === 2,
      () => ({ ledger, polls })
    );
    assert.deepEqual(ledger.raised.map((item) => item.key).toSorted(), [
      "mail/c1/2",
      "mail/c2/2",
    ]);
    inbox.push({ at: "3", data: { from: "mo", text: "bug" }, key: "c3" });
    await app.run(call(flow.functions.sweep, {}));
    await until("the third question", () => ledger.raised.length === 3);
    assert.equal(polls[0], undefined);
    assert.ok(
      polls.includes("2"),
      "the next poll started where the last one ended"
    );
  } finally {
    await app.close();
  }
});

test("a timer that fired while the engine was away is caught up when the connection comes back", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const back = await Effect.runPromise(PubSub.unbounded<undefined>());
  const away = { now: true, refused: 0 };
  const flow = mailFlow({ remindAfter: "50 millis" });
  const app = await boot(flow.layer, {
    // While "away", the flow's calls to its own sweep fail, as calls do while the engine restarts.
    intercept: (made, proceed) =>
      away.now && made.functionId === "mail::sweep"
        ? Effect.sync(() => (away.refused += 1)).pipe(
            Effect.andThen(
              Effect.fail(
                new CallFailed({
                  code: "TIMEOUT",
                  functionId: made.functionId,
                  message: "engine away",
                })
              )
            )
          )
        : proceed,
    ledger,
    reconnects: Stream.fromPubSub(back),
    state,
  });
  try {
    await app.run(flow.start("r", { from: "ro", text: "bug" }));
    await until("the question", () => ledger.raised.length === 1);
    await until(
      "the reminder's timer fired while away",
      () => away.refused >= 1
    );
    assert.equal(
      ledger.effects.filter((entry) => entry.fn === "notify").length,
      0,
      "the reminder's timer fired while away"
    );
    away.now = false;
    await Effect.runPromise(PubSub.publish(back, undefined));
    await until("the reminder, right after the connection came back", () =>
      ledger.effects.some((entry) => entry.fn === "notify")
    );
  } finally {
    await app.close();
  }
});

test("an answer that is not one of the question's options moves nothing", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const flow = mailFlow();
  const app = await boot(flow.layer, { ledger, state });
  try {
    await app.run(flow.start("o", { from: "ma", text: "bug" }));
    await until("the question", () => ledger.raised.length === 1);
    const wrong = await app.run(
      call(flow.functions.answer, { choice: "sned", key: "mail/o/2" })
    );
    assert.equal(wrong.outcome, "not one of the options");
    assert.equal(stored(state, "flow.mail", "o")?.stage, "ask");
  } finally {
    await app.close();
  }
});

test("a declaration is refused for a stage named like the flow's functions, or a wait that moves to itself", () => {
  const base = {
    data: Schema.Struct({ n: Schema.Int }),
    description: "Refused",
    id: "refused",
    start: "first",
    worker: "test-flow",
  } as const;
  assert.throws(
    () =>
      defineFlow({
        ...base,
        stages: {
          done: "end",
          first: {
            label: "x",
            next: ["done"],
            run: () => Effect.succeed(goto("done")),
          },
          sweep: "end",
        },
      }),
    /may not be called "sweep"/u
  );
  assert.throws(
    () =>
      defineFlow({
        ...base,
        stages: {
          done: "end",
          first: {
            label: "x",
            next: ["done"],
            to: "first",
            until: () => new Date(),
          },
        },
      }),
    /moves on to itself/u
  );
});

test("a patch with a field the data does not have fails the move, and startMany needs a set", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const flow = defineFlow({
    data: Schema.Struct({ n: Schema.Int }),
    description: "Patches a field it does not have",
    flush: false,
    id: "typo",
    leaseFor: "300 millis",
    retryStateFor: "200 millis",
    stages: {
      done: "end",
      first: {
        attempts: 1,
        label: "First",
        next: ["done"],
        run: () => Effect.succeed(goto("done", { nn: 2 })),
      },
    },
    start: "first",
    worker: "test-flow",
  });
  const app = await boot(flow.layer, { ledger, state });
  try {
    await app.run(flow.start("p", { n: 1 }));
    await until(
      "it gave up",
      () => stored(state, "flow.typo", "p")?.failed !== undefined,
      () => stored(state, "flow.typo", "p")
    );
    assert.match(
      String(stored(state, "flow.typo", "p")?.failed),
      /no field nn/u
    );
    const exit = await app.run(
      flow.startMany("s", [{ data: { n: 1 }, key: "s/1" }]).pipe(Effect.exit)
    );
    assert.equal(exit._tag, "Failure");
  } finally {
    await app.close();
  }
});

test("a patch of the wrong type gives up after the one try, without what it held", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const runs = { caught: 0, first: 0 };
  const stage = (run: "caught" | "first") => ({
    label: "Patches",
    next: ["done" as const],
    run: () =>
      Effect.sync(() => {
        runs[run] += 1;
        return goto("done", { n: "someone@example.com" });
      }),
  });
  const shared = {
    data: Schema.Struct({ n: Schema.Int }),
    description: "Patches a number with words",
    flush: false,
    leaseFor: "300 millis" as const,
    retryStateFor: "200 millis" as const,
    start: "first" as const,
    worker: "test-flow",
  };
  const flow = defineFlow({
    ...shared,
    id: "mistyped",
    stages: {
      done: "end",
      first: { ...stage("first"), backoff: "1 millis" },
    },
  });
  const caught = defineFlow({
    ...shared,
    id: "mistyped-caught",
    stages: {
      done: "end",
      failed: "end",
      first: { ...stage("caught"), backoff: "1 millis", onFail: "failed" },
    },
  });
  const app = await boot(Layer.mergeAll(flow.layer, caught.layer), {
    ledger,
    state,
  });
  try {
    await app.run(flow.start("p", { n: 1 }));
    await until(
      "it gave up",
      () => stored(state, "flow.mistyped", "p")?.failed !== undefined,
      () => stored(state, "flow.mistyped", "p")
    );
    assert.match(
      String(stored(state, "flow.mistyped", "p")?.failed),
      /the patch does not fit the data \(n\)$/u
    );
    await app.run(caught.start("p", { n: 1 }));
    await until(
      "it moved to onFail",
      () => stored(state, "flow.mistyped-caught.ended", "p") !== undefined,
      () => stored(state, "flow.mistyped-caught", "p")
    );
    assert.equal(
      stored(state, "flow.mistyped-caught.ended", "p")?.stage,
      "failed"
    );
    assert.deepEqual(runs, { caught: 1, first: 1 });
  } finally {
    await app.close();
  }
});

test("calls cut off with the connection do not hold the stage's places after it comes back", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const back = await Effect.runPromise(PubSub.unbounded<undefined>());
  const cut = { calls: 0 };
  const flow = setFlow();
  const app = await boot(flow.layer, {
    // The first two tries' calls never answer, as calls in flight when the engine dies.
    intercept: (made, proceed) => {
      if (made.functionId === "batch::read" && cut.calls < 2) {
        cut.calls += 1;
        return Effect.never;
      }
      return proceed;
    },
    ledger,
    reconnects: Stream.fromPubSub(back),
    state,
  });
  try {
    await app.run(
      flow.startMany(
        "cut",
        ["a", "b", "c"].map((name) => ({ data: { name }, key: `cut/${name}` }))
      )
    );
    await until(
      "both places taken by calls that will never answer",
      () => cut.calls === 2
    );
    // A sweep while the places are held moves nothing.
    await app.run(call(flow.functions.sweep, {}));
    assert.equal(
      effectsOf(ledger, "report").length,
      0,
      "nothing moves while the places are held"
    );
    await Effect.runPromise(PubSub.publish(back, undefined));
    await until(
      "the set reported, after the connection came back",
      () => effectsOf(ledger, "report").length === 1,
      () => keysIn(state, "flow.batch")
    );
  } finally {
    await app.close();
  }
});

test("a sweep asked for while another runs is not dropped: the running one goes round again", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const release = Promise.withResolvers<undefined>();
  const reached = { slow: false };
  const flow = mailFlow();
  // A record waits for its question; raising it hangs until the test lets go, as a call cut off
  // by an engine restart hangs until its timeout. The sweep that raises it is stuck meanwhile.
  write(state, "flow.mail", "slow", {
    attempts: 0,
    data: { from: "ol", text: "bug" },
    enteredAt: 0,
    history: [],
    key: "slow",
    stage: "ask",
    v: 1,
    visit: 2,
  });
  const app = await boot(flow.layer, {
    intercept: (made, proceed) =>
      made.functionId === "person::ask" &&
      JSON.stringify(made.payload).includes("mail/slow/")
        ? Effect.sync(() => (reached.slow = true)).pipe(
            Effect.andThen(
              Effect.promise(async () => {
                await release.promise;
              })
            ),
            Effect.andThen(proceed)
          )
        : proceed,
    ledger,
    state,
  });
  try {
    await until("the sweep is stuck raising its question", () => reached.slow);
    // Another record appears while that sweep is stuck; a second sweep finds one running.
    write(state, "flow.mail", "late", {
      attempts: 0,
      data: { from: "ny", text: "bug" },
      enteredAt: 0,
      history: [],
      key: "late",
      stage: "ask",
      v: 1,
      visit: 2,
    });
    await app.run(call(flow.functions.sweep, {}));
    release.resolve(undefined);
    await until(
      "the late record's question, from the stuck sweep going round again",
      () => ledger.raised.some((item) => item.key === "mail/late/2")
    );
  } finally {
    await app.close();
  }
});

test("a call to a function nobody serves yet does not use up the stage's tries", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const absent = { left: 5 };
  // Each try that reaches nobody waits the stage's backoff, not its default second.
  const flow = mailFlow({ sendBackoff: "10 millis" });
  const app = await boot(flow.layer, {
    // The send's callee is not registered for its first five calls, as while its worker restarts.
    intercept: (made, proceed) => {
      if (made.functionId === "out::send" && absent.left > 0) {
        absent.left -= 1;
        return Effect.fail(
          new CallFailed({
            code: "function_not_found",
            functionId: made.functionId,
            message: "Function out::send not found in namespace default.",
          })
        );
      }
      return proceed;
    },
    ledger,
    state,
  });
  try {
    await app.run(flow.start("u", { from: "pa", text: "bug" }));
    await until("the question", () => ledger.raised.length === 1);
    await app.run(
      call(flow.functions.answer, { choice: "send", key: "mail/u/2" })
    );
    await until(
      "the send, once its callee was there",
      () => effectsOf(ledger, "send").length === 1,
      () => stored(state, "flow.mail", "u")
    );
    assert.equal(absent.left, 0);
  } finally {
    await app.close();
  }
});

test("a function not found deeper down, not the one the stage calls, counts as a failed try", async () => {
  const state = memoryState();
  const ledger = newLedger();
  // The stage's own callee (out::send) ran, and passed back the failure of a function it called
  // in turn, which nobody serves.
  const flow = defineFlow({
    data: Schema.Struct({ n: Schema.Int }),
    description: "Calls something that calls something missing",
    flush: false,
    id: "deep",
    leaseFor: "300 millis",
    retryStateFor: "200 millis",
    stages: {
      done: "end",
      first: {
        attempts: 2,
        backoff: "20 millis",
        calls: [send],
        label: "First",
        next: ["done"],
        run: () =>
          Effect.fail(
            new CallFailed({
              code: "function_not_found",
              functionId: "ledger::post",
              message: "Function ledger::post not found",
            })
          ),
      },
    },
    start: "first",
    worker: "test-flow",
  });
  const app = await boot(flow.layer, { ledger, state });
  try {
    await app.run(flow.start("d", { n: 1 }));
    await until(
      "it gave up after its tries",
      () => stored(state, "flow.deep", "d")?.failed !== undefined,
      () => stored(state, "flow.deep", "d")
    );
  } finally {
    await app.close();
  }
});

test("a call that ran and could not write its answer is not made again, but for one that only reads", async () => {
  const state = memoryState();
  const tries = { beside: 0, change: 0, read: 0 };
  const absent = { id: "out::absent" };
  /**
   * A stage whose call to `out::send` ran, declared as one that changes something or only reads, or
   * whose other call, beside it, found nobody serving it.
   */
  const running = (id: keyof typeof tries) =>
    defineFlow({
      data: Schema.Struct({ n: Schema.Int }),
      description: "Calls something that cannot write its answer",
      flush: false,
      id,
      leaseFor: "300 millis",
      retryStateFor: "200 millis",
      stages: {
        done: "end",
        first: {
          attempts: 2,
          backoff: "20 millis",
          calls: [{ id: send.id, readOnly: id === "read" }, absent],
          label: "First",
          next: ["done"],
          run: () =>
            Effect.suspend(() => {
              tries[id] += 1;
              const ran = Cause.fail(
                new CallFailed({
                  code: "answer_unwritten",
                  functionId: send.id,
                  message: "out::send ran, and its answer could not be written",
                })
              );
              const unserved = Cause.fail(
                new CallFailed({
                  code: "function_not_found",
                  functionId: absent.id,
                  message: "Function out::absent not found",
                })
              );
              return Effect.failCause(
                id === "beside" ? Cause.combine(unserved, ran) : ran
              );
            }),
        },
      },
      start: "first",
      worker: "test-flow",
    });
  for (const id of ["beside", "change", "read"] as const) {
    const flow = running(id);
    // oxlint-disable-next-line no-await-in-loop -- one flow after the other, each on its own worker
    const app = await boot(flow.layer, { ledger: newLedger(), state });
    try {
      // oxlint-disable-next-line no-await-in-loop -- as above
      await app.run(flow.start("r", { n: 1 }));
      // oxlint-disable-next-line no-await-in-loop -- as above
      await until(
        "it gave up",
        () => stored(state, `flow.${id}`, "r")?.failed !== undefined,
        () => stored(state, `flow.${id}`, "r")
      );
    } finally {
      // oxlint-disable-next-line no-await-in-loop -- as above
      await app.close();
    }
  }
  assert.deepEqual(tries, { beside: 1, change: 1, read: 2 });
});

test("a call that never answers holds up one record of a sweep, not the sweep", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const flow = mailFlow();
  write(state, "flow.mail", "stuck", {
    attempts: 0,
    data: { from: "sa", text: "bug" },
    enteredAt: 0,
    history: [],
    key: "stuck",
    stage: "ask",
    v: 1,
    visit: 2,
  });
  const reached = { stuck: false };
  const app = await boot(flow.layer, {
    intercept: (made, proceed) =>
      made.functionId === "person::ask" &&
      JSON.stringify(made.payload).includes("mail/stuck/")
        ? Effect.sync(() => (reached.stuck = true)).pipe(
            Effect.andThen(Effect.never)
          )
        : proceed,
    ledger,
    state,
  });
  try {
    await until("the sweep is stuck raising its question", () => reached.stuck);
    write(state, "flow.mail", "next", {
      attempts: 0,
      data: { from: "sb", text: "bug" },
      enteredAt: 0,
      history: [],
      key: "next",
      stage: "ask",
      v: 1,
      visit: 2,
    });
    await untilEffect(
      app,
      "the other record's question",
      Effect.sync(() =>
        ledger.raised.some((item) => item.key === "mail/next/2")
      ).pipe(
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

test("tries still running when the connection comes back keep their places: the cap holds", async () => {
  const state = memoryState();
  const ledger = newLedger();
  const back = await Effect.runPromise(PubSub.unbounded<undefined>());
  const now = { most: 0, running: 0 };
  const flow = setFlow({
    read: () =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          now.running += 1;
          now.most = Math.max(now.most, now.running);
        }),
        () => Effect.sleep("400 millis"),
        () => Effect.sync(() => (now.running -= 1))
      ),
  });
  const app = await boot(flow.layer, {
    ledger,
    reconnects: Stream.fromPubSub(back),
    state,
  });
  try {
    await app.run(
      flow.startMany(
        "cap",
        ["a", "b", "c", "d", "e"].map((name) => ({
          data: { name },
          key: `cap/${name}`,
        }))
      )
    );
    await until("two reads running", () => now.running === 2);
    await Effect.runPromise(PubSub.publish(back, undefined));
    await until(
      "the set reported",
      () => effectsOf(ledger, "report").length === 1
    );
    assert.equal(
      now.most,
      2,
      "never more than the stage's concurrency at once"
    );
  } finally {
    await app.close();
  }
});
