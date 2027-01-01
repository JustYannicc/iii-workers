// Run a service worker's function through Connect and check which steps reach the service.
import "iii-effect/private";
import assert from "node:assert/strict";

import { Exit } from "effect";
import { test } from "vitest";

import { toolReply } from "../src/testing/tool-server.ts";
import { makeWaiting } from "../src/tool-waiting.ts";
import { recordingTracer } from "./listed-world.ts";
import {
  asking,
  asksFirst,
  failed,
  gate,
  isAsked,
  question,
  QUESTION_WORDS,
  RESULT_WORDS,
  send,
  went,
  withKey,
} from "./questions-world.ts";
import { FIRST, notes, PRIVATE, signInOf } from "./tool-world.ts";

withKey();

test("the person is asked what the service asks, and the same call goes on with what they chose", async () => {
  const done: string[] = [];
  const made = asking({ answer: asksFirst(done) });
  const stopped = failed(await made.run([send("a")]));
  assert.equal(stopped._tag, "QuestionOpen");
  const [asked] = made.gate.asked;
  assert.ok(asked !== undefined);
  assert.ok(stopped.message.includes(asked.number));
  const {
    choices,
    done_before,
    function_id,
    namespace,
    preview,
    request,
    service,
    title,
  } = asked;
  assert.deepEqual(
    {
      choices,
      done_before,
      function_id,
      namespace,
      preview,
      request,
      service,
      title,
    },
    {
      choices: [
        { allows: false, label: "Don't allow", value: "no" },
        { allows: true, label: "Allow once", value: "yes" },
      ],
      done_before: 0,
      function_id: "notes::tidy",
      namespace: "default",
      preview: `**${QUESTION_WORDS}**`,
      request: 'send\n{\n  "id": "a"\n}',
      service: "Notes",
      title: "Allow this?",
    }
  );
  assert.deepEqual(done, []);

  made.gate.answer("yes");
  assert.deepEqual(went(await made.run([send("a")])), [{ id: "a" }]);
  assert.deepEqual(done, ["a"]);
  assert.deepEqual(
    made.server.seen.map(({ answered }) => answered),
    [undefined, { state: "state-1", value: "yes" }]
  );
  assert.deepEqual(made.server.faults, []);

  // The yes was for once: the same call later is asked about again.
  isAsked(await made.run([send("a")]));
  assert.deepEqual(done, ["a"]);
});

test("the answer is found after the caller started again: nothing of the engine's is in the comparison", async () => {
  const done: string[] = [];
  const made = asking({ answer: asksFirst(done) });
  isAsked(await made.run([send("a")], {}, "before-its-restart"));
  // Reconnecting leaves the question unchanged.
  assert.ok(!JSON.stringify(made.gate.asked).includes("_caller_worker_id"));
  made.gate.answer("yes");
  went(await made.run([send("a")], {}, "after-its-restart"));
  assert.deepEqual(done, ["a"]);
  assert.equal(made.gate.asked.length, 1);
});

test("while nobody has answered, the same call asks the same question and does nothing", async () => {
  const done: string[] = [];
  const made = asking({ answer: asksFirst(done) });
  isAsked(await made.run([send("a")]));
  isAsked(await made.run([send("a")]));
  assert.equal(made.gate.asked.length, 1);
  // The first question is the one the person sees, so its state is the one that is answered.
  made.gate.answer("yes");
  went(await made.run([send("a")]));
  assert.deepEqual(made.server.seen.at(-1)?.answered, {
    state: "state-1",
    value: "yes",
  });
  assert.deepEqual(done, ["a"]);
});

test.for([
  [{ questions: false }, {}],
  [{}, { unattended: true }],
] as const)(
  "without the switch, or for a call nobody waits for, no service is told that it can ask",
  async ([options, given]) => {
    const made = asking({
      ...options,
      answer: ({ forms }) => (forms ? question(1) : toolReply.asks),
    });
    const refused = failed(await made.run([send("a")], given));
    assert.match(refused.message, /asks? the person first.*This was not done/u);
    assert.deepEqual(
      made.server.seen.map(({ forms }) => forms),
      [false]
    );
    assert.deepEqual(made.gate.asked, []);
  }
);

test("a gate that takes no question, or a question no person can be shown whole, refuses the call", async () => {
  const guard = gate();
  guard.state.full = true;
  const full = asking({ answer: asksFirst([]) }, guard);
  assert.equal(failed(await full.run([send("a")]))._tag, "ToolRefused");

  const two = asking({
    answer: () =>
      toolReply.result({
        inputRequests: { choice: {}, other: {} },
        requestState: "state",
        resultType: "input_required",
      }),
  });
  assert.equal(failed(await two.run([send("a")]))._tag, "ToolRefused");
  assert.deepEqual(two.gate.asked, []);
});

test("a sign-in renewed in the middle takes the answer along once", async () => {
  const done: string[] = [];
  const first = asksFirst(done);
  let refused = false;
  const made = asking({
    answer: (seen, nth) => {
      if (seen.answered !== undefined && !refused) {
        refused = true;
        return toolReply.http(401);
      }
      return first(seen, nth);
    },
  });
  isAsked(await made.run([send("a")]));
  made.gate.answer("yes");
  went(await made.run([send("a")]));
  assert.deepEqual(done, ["a"]);
  assert.deepEqual(made.server.faults, []);
});

test("a sign-in renewed in the middle of several steps does none of them again", async () => {
  const done: string[] = [];
  const first = asksFirst(done);
  let refused = false;
  const made = asking({
    answer: (seen, nth) => {
      if (seen.answered !== undefined && !refused) {
        refused = true;
        return toolReply.http(401);
      }
      return first(seen, nth);
    },
  });
  const steps = [send("a"), send("b")];
  isAsked(await made.run(steps));
  made.gate.answer("yes");
  isAsked(await made.run(steps));
  made.gate.answer("yes");
  assert.deepEqual(went(await made.run(steps)), [{ id: "a" }, { id: "b" }]);
  assert.deepEqual(done, ["a", "b"]);
  assert.equal(made.gate.asked.length, 2);
});

test("somebody else's identical call gets a question of its own, with nothing of the first one's behind it", async () => {
  const done: string[] = [];
  const steps = [send("a"), send("b")];
  const made = asking({ answer: asksFirst(done) });
  isAsked(await made.run(steps));
  made.gate.answer("yes");
  isAsked(await made.run(steps));
  const mine = made.gate.asked.at(-1)?.number;
  // The other one is asked about both steps too, and each question is another one.
  isAsked(await made.run(steps));
  made.gate.answer("yes");
  isAsked(await made.run(steps));
  assert.notEqual(made.gate.asked.at(-1)?.number, mine);
  assert.equal(new Set(made.gate.asked.map(({ number }) => number)).size, 4);
  assert.deepEqual(done, ["a", "a"]);
});

test("a run started again too early loses no yes the person gave", async () => {
  const done: string[] = [];
  const steps = [
    { ...send("a"), fresh: true as const, reads: true as const },
    send("b"),
  ];
  const made = asking({ answer: asksFirst(done) });
  isAsked(await made.run(steps));
  made.gate.answer("yes");
  isAsked(await made.run(steps));
  const act = made.gate.asked.length - 1;
  // Again before anybody answered: the look is asked about anew. Then both are answered.
  isAsked(await made.run(steps));
  made.gate.answer("yes");
  made.gate.answer("yes", act);
  assert.deepEqual(went(await made.run(steps)), [{ id: "a" }, { id: "b" }]);
  assert.deepEqual(done, ["a", "a", "b"]);
});

test("three questions in a row: every step is done once, and the person is asked once about each", async () => {
  const done: string[] = [];
  const steps = [send("a"), send("b"), send("c")];
  const made = asking({ answer: asksFirst(done) });
  const askedThen = async (before: number) => {
    isAsked(await made.run(steps));
    assert.equal(made.gate.asked.at(-1)?.done_before, before);
    made.gate.answer("yes");
  };
  await askedThen(0);
  await askedThen(1);
  await askedThen(2);
  assert.deepEqual(went(await made.run(steps)), [
    { id: "a" },
    { id: "b" },
    { id: "c" },
  ]);
  assert.deepEqual(done, ["a", "b", "c"]);
  assert.equal(made.gate.asked.length, 3);
  assert.deepEqual(made.server.faults, []);
});

test("two calls at once in one run each go on with their own answer", async () => {
  const done: string[] = [];
  const made = asking({ answer: asksFirst(done) });
  const steps = [send("a"), send("b")];
  isAsked(await made.run(steps));
  made.gate.answer("yes");
  isAsked(await made.run(steps));
  made.gate.answer("yes");
  assert.deepEqual(went(await made.run(steps, { together: true })), [
    { id: "a" },
    { id: "b" },
  ]);
  assert.deepEqual(done.toSorted(), ["a", "b"]);
});

test("of two simultaneous calls only one continues with the choice", async () => {
  const done: string[] = [];
  const made = asking({ answer: asksFirst(done) });
  isAsked(await made.run([send("a")]));
  made.gate.answer("yes");
  const both = await Promise.all([
    made.run([send("a")]),
    made.run([send("a")]),
  ]);
  assert.equal(both.filter((each) => Exit.isSuccess(each)).length, 1);
  const other = failed(both.find((each) => Exit.isFailure(each)) ?? both[0]);
  assert.ok(other._tag === "QuestionOpen" || other._tag === "ToolRefused");
  assert.deepEqual(done, ["a"]);
});

test("a run the gate gives no answer to gets neither the answer nor what was kept", async () => {
  const done: string[] = [];
  const steps = [send("a"), send("b")];
  const made = asking({ answer: asksFirst(done) });
  isAsked(await made.run(steps));
  made.gate.answer("yes");
  isAsked(await made.run(steps));
  made.gate.answer("yes");
  // Somebody else makes the very same call: the first step is asked about anew.
  made.gate.state.rightRun = false;
  isAsked(await made.run(steps));
  assert.match(made.gate.asked.at(-1)?.request ?? "", /"a"/u);
  assert.deepEqual(done, ["a"]);
  made.gate.state.rightRun = true;
  assert.deepEqual(went(await made.run(steps)), [{ id: "a" }, { id: "b" }]);
  assert.deepEqual(done, ["a", "b"]);
});

test("another call, or another sign-in of the account, finds nothing of a question", async () => {
  const done: string[] = [];
  const waiting = makeWaiting();
  const guard = gate();
  const made = asking({ answer: asksFirst(done), waiting }, guard);
  isAsked(await made.run([send("a")]));
  made.gate.answer("yes");
  isAsked(await made.run([send("b")]));
  const again = asking(
    {
      answer: asksFirst(done),
      signIn: signInOf(FIRST, { id: "two" }),
      waiting,
    },
    guard
  );
  isAsked(await again.run([send("a")]));
  // The gate goes by this for whether a question is the same one: another sign-in's never is.
  assert.equal(
    new Set(guard.asked.map(({ request_digest }) => request_digest)).size,
    3
  );
  assert.deepEqual(guard.taken, []);
  assert.deepEqual(done, []);
});

test.for([
  [true, "yes"],
  [false, "no"],
  [false, "invented"],
  [false, "always"],
] as const)(
  "an answer the gate did not sign, or a choice that lets nothing go on, does nothing",
  async ([forged, value]) => {
    const done: string[] = [];
    const made = asking({ answer: asksFirst(done) });
    isAsked(await made.run([send("a")]));
    made.gate.state.forged = forged;
    made.gate.answer(value);
    assert.equal(failed(await made.run([send("a")]))._tag, "ToolRefused");
    assert.deepEqual(done, []);
    assert.equal(made.server.seen.length, 1);
  }
);

test("after a no the call is refused as the person's, and the service is not asked again", async () => {
  const made = asking({ answer: asksFirst([]) });
  isAsked(await made.run([send("a")]));
  made.gate.refuse();
  const refused = failed(await made.run([send("a")]));
  assert.match(refused.message, /The person said no.*This was not done/u);
  assert.equal(made.server.seen.length, 1);
});

test("a connection that breaks after the answer went out: it may have been done, and is not sent again", async () => {
  const done: string[] = [];
  const made = asking({ answer: asksFirst(done, () => toolReply.breaks) });
  isAsked(await made.run([send("a")]));
  made.gate.answer("yes");
  const broken = failed(await made.run([send("a")]));
  assert.equal("may_have_run" in broken && broken.may_have_run, true);
  assert.deepEqual(done, ["a"]);
  // Only another yes of the person's sends it once more.
  isAsked(await made.run([send("a")]));
  assert.deepEqual(done, ["a"]);
  assert.deepEqual(made.server.faults, []);
});

test.for([{ reads: false }, { reads: true }])(
  "a step that may have been done is not sent again when a later one asks, and a read is",
  async ({ reads }) => {
    const done: string[] = [];
    const step = reads ? { ...send("a"), reads: true as const } : send("a");
    const steps = [step, send("b")];
    const made = asking({
      answer: asksFirst(done, ({ arguments: { id = "" } }) =>
        id === "a" ? toolReply.breaks : toolReply.answers({ id })
      ),
    });
    isAsked(await made.run(steps));
    made.gate.answer("yes");
    // Goes on past the broken step, to a question about the next one.
    await made.run(steps, { careless: true });
    assert.equal(made.gate.asked.length, 2);
    made.gate.answer("yes");
    const next = failed(await made.run(steps));
    if (reads) {
      assert.equal(next._tag, "QuestionOpen");
    } else {
      assert.equal("may_have_run" in next && next.may_have_run, true);
    }
    assert.deepEqual(done, ["a"]);
  }
);

test("a change whose answer is too large to keep is not done again", async () => {
  const done: string[] = [];
  const steps = [send("a"), send("b")];
  const made = asking({
    answer: asksFirst(done),
    waiting: makeWaiting({ all: 10_000, one: 10 }),
  });
  isAsked(await made.run(steps));
  made.gate.answer("yes");
  isAsked(await made.run(steps));
  made.gate.answer("yes");
  assert.equal(failed(await made.run(steps))._tag, "ServiceUnavailable");
  assert.deepEqual(done, ["a"]);
});

test.for([
  ["too large to keep", {}, makeWaiting({ all: 10_000, one: 10 })],
  ["that has to be fresh", { fresh: true }, makeWaiting()],
] as const)(
  "a read %s is asked about again, and the yes to the step after it still counts",
  async ([, look, waiting]) => {
    const done: string[] = [];
    const steps = [{ ...send("a"), ...look, reads: true as const }, send("b")];
    const made = asking({
      answer: asksFirst(done),
      waiting,
    });
    isAsked(await made.run(steps));
    made.gate.answer("yes");
    isAsked(await made.run(steps));
    made.gate.answer("yes");
    // The read once more: what it says now is what counts.
    isAsked(await made.run(steps));
    made.gate.answer("yes");
    assert.deepEqual(went(await made.run(steps)), [{ id: "a" }, { id: "b" }]);
    assert.deepEqual(done, ["a", "a", "b"]);
    assert.equal(made.gate.asked.length, 3);
    assert.deepEqual(made.server.faults, []);
  }
);

test("a step done before is handed out though the day's calls are spent, and the next one says so", async () => {
  const done: string[] = [];
  const { tools } = notes.api;
  assert.ok(tools !== undefined);
  const made = asking({
    answer: asksFirst(done),
    service: {
      ...notes,
      api: {
        ...notes.api,
        tools: { ...tools, day: { most: 3, time_zone: "America/Los_Angeles" } },
      },
    },
  });
  const steps = [send("a"), send("b")];
  isAsked(await made.run(steps));
  made.gate.answer("yes");
  isAsked(await made.run(steps));
  made.gate.answer("yes");
  const spent = failed(await made.run(steps));
  assert.equal(spent._tag, "ToolRefused");
  assert.match(spent.message, /a step before it was/u);
  assert.deepEqual(done, ["a"]);
});

test.for([
  ["breaks", toolReply.breaks, 1],
  ["never connects", toolReply.unreachable, 0],
  ["hits a limit", toolReply.http(429), 1],
] as const)(
  "a change nobody was asked about that %s counts as it may have been done",
  async ([, reply, before]) => {
    const made = asking({
      answer: (seen, nth) =>
        seen.arguments.id === "b" ? asksFirst([])(seen, nth) : reply,
    });
    const alone = failed(await made.run([send("a")]));
    assert.ok(!("part_done" in alone && alone.part_done));
    await made.run([send("a"), send("b")], { careless: true });
    assert.equal(made.gate.asked.at(-1)?.done_before, before);
  }
);

test("the recorded events, spans and failures omit the private words in this call", async () => {
  const recorded = recordingTracer();
  const made = asking({
    answer: asksFirst([], () => toolReply.answers({ id: RESULT_WORDS })),
    tracer: recorded.tracer,
  });
  const steps = [send("a"), send("b")];
  const ends = [await made.run(steps)];
  made.gate.answer("yes");
  ends.push(await made.run(steps));
  made.gate.answer("yes");
  went(await made.run(steps));
  const said = JSON.stringify([
    made.events,
    recorded.traced,
    ends.map((end) => failed(end).message),
  ]);
  for (const words of [
    ...PRIVATE,
    QUESTION_WORDS,
    RESULT_WORDS,
    "state-1",
    "Allow once",
  ]) {
    assert.ok(!said.includes(words), words);
  }
});

test("a call made outside a function asks nobody", async () => {
  const made = asking({
    answer: ({ forms }) => (forms ? question(1) : toolReply.asks),
  });
  const end = await made.engine.runPromiseExit(made.ask("send", { id: "a" }));
  assert.equal(failed(end)._tag, "ToolRefused");
  assert.deepEqual(made.gate.asked, []);
});
