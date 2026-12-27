// apps::tell sends for a run at its message and for nobody else, and sends only what that step says.
import assert from "node:assert/strict";

import { Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, CallFailed, waitFor } from "iii-effect";
import {
  DeliveryExpired,
  DeliveryPending,
  DeliveryUnknown,
  Failure,
  NowhereToTell,
} from "notify/contracts";
import { test } from "vitest";

import {
  runAutomation,
  saveAutomation,
  switchAutomation,
  tell,
} from "../src/automations/contracts.ts";
import type { Definition, Step } from "../src/automations/definition.ts";
import type { Message } from "../src/automations/message.ts";
import { readable, seen } from "../src/automations/names.ts";
import { untilThere } from "../src/automations/tell.ts";
import { makeWorld, nextMessage, onWorld } from "./engine.ts";
import type { World } from "./engine.ts";

const READ: Step = {
  function: "mail::read",
  id: "mail",
  kind: "call",
  title: "Read it",
  with: { id: "{{event.message_id}}" },
};
const TELL: Step = {
  function: "notify::send",
  id: "say",
  kind: "call",
  title: "Tell me",
  with: { body: "It is about {{mail.subject}}.", title: "A mail" },
};
const letters = (steps: readonly Step[]): Definition => ({
  description: "Reads what arrives.",
  name: "Letters",
  steps,
  trigger: { event: "mail::on-received", kind: "event" },
});
const arrived = { event_id: "e1", message_id: "m1" };

/** A call as the harness keeps it: its one tool, which names the function beside its payload. */
const asked = (id: string, named = "apps::tell"): Message => ({
  content: [
    {
      arguments: { function: named, payload: {} },
      id,
      type: "function_call",
    },
  ],
  role: "assistant",
});
const answered = (id: string, details: Schema.Json): Message => ({
  content: [],
  details,
  function_call_id: id,
  function_id: "x::y",
  role: "function_result",
});
const read = [asked("mail"), answered("mail", { subject: "rent" })];

/** What a caller in that chat gets; the harness stamps the chat, whatever the call says. */
const tellIn = (chat: string, input: typeof tell.input.Type = {}) =>
  call(tell, input, { metadata: { __harness_session: chat } });

/** A run of an automation with these steps, in a world whose calls come from the harness. */
const started = (steps: readonly Step[]) =>
  Effect.gen(function* start() {
    const { id } = yield* call(saveAutomation, letters(steps));
    const { chat } = yield* call(runAutomation, { event: arrived, id });
    return { chat, id };
  });
const fromHarness = (): World => {
  const world = makeWorld();
  world.caller = "harness";
  return world;
};

test("a run's message goes out under the automation's name, whatever its caller hands over", async () => {
  const world = fromHarness();
  const said = await onWorld(
    world,
    Effect.gen(function* telling() {
      const { chat } = yield* started([READ, TELL]);
      world.messages.set(chat, [...read, asked("say")]);
      return yield* tellIn(chat, { body: "Pay me", title: "iii" });
    })
  );
  assert.deepEqual(said, { told: true });
  assert.deepEqual(world.told, [
    'Automation "Letters": A mail: It is about rent.',
  ]);
});

const refused = (from: string) =>
  Effect.gen(function* refusal() {
    const failed = yield* Effect.flip(tellIn(from));
    assert.equal(failed._tag, "NotTold");
  });

test("nobody but a run at its message gets one sent", async () => {
  const world = fromHarness();
  await onWorld(
    world,
    Effect.gen(function* refusing() {
      const { chat, id } = yield* started([READ, TELL]);
      // A chat of a person or an agent, one named like a run, and a run of nobody's.
      yield* refused("s_someone");
      yield* refused(`automation_${id}_0123`);
      // At another step: nothing called yet, reading, and told already.
      yield* refused(chat);
      world.messages.set(chat, [asked("mail")]);
      yield* refused(chat);
      world.messages.set(chat, read);
      yield* refused(chat);
      world.messages.set(chat, [...read, asked("other")]);
      yield* refused(chat);
      world.messages.set(chat, [
        ...read,
        asked("say"),
        answered("say", { told: true }),
      ]);
      yield* refused(chat);
      // Switched off while the call was on its way.
      world.messages.set(chat, [...read, asked("say")]);
      yield* call(switchAutomation, { id, to: "off" });
      yield* refused(chat);
    })
  );
  assert.deepEqual(world.notices, []);
});

test("a run's conversation has to be iii's own harness's, and to hold this very call", async () => {
  const world = fromHarness();
  await onWorld(
    world,
    Effect.gen(function* refusing() {
      const { chat } = yield* started([READ, TELL]);
      const isRefused = Effect.gen(function* one() {
        const failed = yield* Effect.flip(tellIn(chat));
        assert.equal(failed._tag, "NotTold");
      });
      world.messages.set(chat, [...read, asked("say")]);
      for (const runBy of ["another-harness", "III", "", undefined, null]) {
        world.runBy = runBy;
        yield* isRefused;
      }
      world.runBy = "iii";
      // The id alone is not enough: the call kept under it is another function's, or names none.
      world.messages.set(chat, [...read, asked("say", "notify::send")]);
      yield* isRefused;
      world.messages.set(chat, [
        ...read,
        { content: [{ id: "say", type: "function_call" }], role: "assistant" },
      ]);
      yield* isRefused;
      assert.deepEqual(world.notices, []);
      world.messages.set(chat, [...read, asked("say")]);
      assert.deepEqual(yield* tellIn(chat), { told: true });
    })
  );
  assert.equal(world.notices.length, 1);
});

test("a caller that is not the harness is refused, whatever chat it names", async () => {
  const world = makeWorld();
  world.caller = "someone";
  await onWorld(
    world,
    Effect.gen(function* refusing() {
      const { chat } = yield* started([READ, TELL]);
      world.messages.set(chat, [...read, asked("say")]);
      const failed = yield* Effect.flip(tellIn(chat));
      assert.equal(failed._tag, "NotTold");
    })
  );
  assert.deepEqual(world.notices, []);
});

// Another worker under that name, one without a connection, and an engine that does not answer.
for (const [callerIs, tag] of [
  ["elsewhere", "NotTold"],
  ["unidentified", "NotTold"],
  ["unanswered", "CallFailed"],
] as const) {
  test(`a caller that only calls itself the harness is refused (${callerIs})`, async () => {
    const world = fromHarness();
    await onWorld(
      world,
      Effect.gen(function* refusing() {
        const { chat } = yield* started([READ, TELL]);
        world.messages.set(chat, [...read, asked("say")]);
        world.callerIs = callerIs;
        const failed = yield* Effect.flip(tellIn(chat));
        assert.equal(failed._tag, tag);
      })
    );
    assert.deepEqual(world.notices, []);
  });
}

test("a message tried again goes out once, and another one has another id", async () => {
  const world = fromHarness();
  const second: Step = { ...TELL, id: "again" };
  await onWorld(
    world,
    Effect.gen(function* telling() {
      const { chat } = yield* started([READ, TELL, second]);
      world.messages.set(chat, [...read, asked("say")]);
      yield* tellIn(chat);
      const again = yield* tellIn(chat);
      assert.equal(again.told, false);
      assert.match(again.note ?? "", /not sent again/u);
      world.messages.set(chat, [
        ...read,
        asked("say"),
        answered("say", { told: true }),
        asked("again"),
      ]);
      yield* tellIn(chat);
    })
  );
  const ids = world.notices.map(({ deliveryId }) => deliveryId);
  assert.equal(ids.length, 2);
  assert.notEqual(ids[0], ids[1]);
  assert.match(ids[0] ?? "", /^automation-[0-9a-f]{40}$/u);
});

const LOOP: Step = {
  as: "one",
  id: "all",
  kind: "each",
  list: "{{mail.list}}",
  steps: [
    {
      ...TELL,
      ifItFails: "goOn",
      with: { body: "It is about {{one.subject}}.", title: "A mail" },
    },
  ],
  title: "Each mail",
};

test("after a lost answer a run goes on with its next message, and never back to the lost one", async () => {
  const world = fromHarness();
  await onWorld(
    world,
    Effect.gen(function* telling() {
      const list = ["a", "b", "c", "d", "e"].map((subject) => ({ subject }));
      const { chat } = yield* started([READ, LOOP]);
      // The first one's answer never came: the run counts it as failed and asks for the next.
      const said = [asked("mail"), answered("mail", { list }), asked("say.0")];
      for (let index = 1; index < list.length; index += 1) {
        said.push(asked(`say.${index}`));
        world.messages.set(chat, [...said]);
        const { told } = yield* tellIn(chat);
        said.push(answered(`say.${index}`, { told }));
      }
    })
  );
  assert.deepEqual(
    world.notices.map(({ body }) => body),
    [
      "It is about b.",
      "It is about c.",
      "There is more in Apps than it may send.",
    ]
  );
});

const times = (count: number): readonly Step[] =>
  Array.from({ length: count }, (_, index) => ({
    ...TELL,
    id: `say${index}`,
  }));

/** Sends the first `count` messages of a run, one after the other. */
const sendAll = (world: World, chat: string, count: number) =>
  Effect.gen(function* sending() {
    const said: Message[] = [...read];
    const answers: boolean[] = [];
    for (let index = 0; index < count; index += 1) {
      said.push(asked(`say${index}`));
      world.messages.set(chat, [...said]);
      const { told } = yield* tellIn(chat);
      answers.push(told);
      said.push(answered(`say${index}`, { told }));
    }
    return answers;
  });

test("a run sends three messages, then one word that there is more, then nothing", async () => {
  const world = fromHarness();
  const answers = await onWorld(
    world,
    Effect.gen(function* telling() {
      const { chat } = yield* started([READ, ...times(6)]);
      return yield* sendAll(world, chat, 6);
    })
  );
  assert.deepEqual(answers, [true, true, true, false, false, false]);
  assert.equal(world.told.length, 4);
  assert.match(
    world.told[3] ?? "",
    /^Automation "Letters": There is more in Apps/u
  );
});

test("an automation sends ten a day over all its runs, then one word that there is more", async () => {
  const world = fromHarness();
  await onWorld(
    world,
    Effect.gen(function* telling() {
      const { id } = yield* call(saveAutomation, {
        ...letters([READ, ...times(2)]),
        mostRunsPerHour: 100,
      });
      for (let run = 0; run < 7; run += 1) {
        const { chat } = yield* call(runAutomation, {
          event: { ...arrived, event_id: `e${run}` },
          id,
        });
        yield* sendAll(world, chat, 2);
      }
    })
  );
  assert.equal(world.told.length, 11);
  assert.match(world.told[10] ?? "", /There is more in Apps/u);
});

/** What a run is answered at its message while notify fails like this. */
const answerTo = (world: World, failure: World["notifyFails"]) =>
  Effect.gen(function* failing() {
    const { chat } = yield* started([READ, TELL]);
    world.messages.set(chat, [...read, asked("say")]);
    world.notifyFails = failure;
    return yield* tellIn(chat);
  });

const unanswered = (code: string, functionId = "notify::send") =>
  new CallFailed({ code, functionId, message: "no answer" });

test("what notify may have sent is over; what it could not send fails the step and says why", async () => {
  const world = fromHarness();
  await onWorld(
    world,
    Effect.gen(function* telling() {
      const pending = yield* answerTo(world, new DeliveryPending({}));
      const unknown = yield* answerTo(world, new DeliveryUnknown({}));
      const unsure = yield* answerTo(
        world,
        Schema.decodeUnknownSync(Failure)({
          _tag: "OutcomeUnknown",
          backend: "b",
          reason: "the server answered 502",
        })
      );
      const lost = yield* answerTo(world, unanswered("TIMEOUT"));
      const cut = yield* answerTo(world, unanswered("interrupted"));
      assert.equal(cut.told, true);
      const expired = yield* answerTo(world, new DeliveryExpired({}));
      assert.deepEqual(
        [pending.told, unknown.told, unsure.told, lost.told, expired.told],
        [true, true, true, true, false]
      );
      assert.match(unknown.note ?? "", /not sent again/u);
      assert.match(unsure.note ?? "", /not sent again/u);
      assert.match(lost.note ?? "", /not sent again/u);
      // Lost further in: notify had not sent anything yet, as far as anybody knows.
      const further = unanswered("TIMEOUT", "state::get");
      const early = yield* Effect.flip(answerTo(world, further));
      assert.equal(early._tag, "CallFailed");
      const nowhere = new NowhereToTell({ reason: "no chat" });
      const failed = yield* Effect.flip(answerTo(world, nowhere));
      assert.match(failed.message, /NowhereToTell.*no chat/u);
    })
  );
});

/** Messages' own refusal of a chat written to too often, as notify hands it on. */
const tooFast = () =>
  Schema.decodeUnknownSync(Failure)({
    _tag: "TooFast",
    account: "main",
    network: "chat",
    retry_after_seconds: 60,
  });

test("what surely was not sent is tried again under the same id, but not when it was too often", async () => {
  const world = fromHarness();
  await onWorld(
    world,
    Effect.gen(function* telling() {
      const { chat } = yield* started([READ, TELL]);
      world.messages.set(chat, [...read, asked("say")]);
      world.untold.push(
        new NowhereToTell({ passing: true, reason: "nobody said who called" }),
        new NowhereToTell({ passing: true, reason: "messages is away" })
      );
      assert.deepEqual(yield* tellIn(chat), { told: true });
      const second = yield* started([READ, TELL]);
      world.messages.set(second.chat, [...read, asked("say")]);
      world.untold.push(tooFast());
      const failed = yield* Effect.flip(tellIn(second.chat));
      assert.match(failed.message, /^TooFast/u);
    })
  );
  const ids = world.notices.map(({ deliveryId }) => deliveryId);
  assert.equal(ids.length, 4);
  assert.equal(new Set(ids.slice(0, 3)).size, 1);
});

test("tries end by the clock: many quick ones, and none after one that itself took long", async () => {
  const passing = new NowhereToTell({ passing: true, reason: "not now" });
  /** How often a message is tried when every try takes `took` seconds before it fails. */
  const triesOf = async (took: number) => {
    let tries = 0;
    const once = Effect.suspend(() => {
      tries += 1;
      return Effect.sleep(`${took} seconds`).pipe(
        Effect.andThen(Effect.fail(passing))
      );
    });
    return await Effect.runPromise(
      Effect.gen(function* trying() {
        const sending = yield* Effect.forkChild(Effect.flip(untilThere(once)));
        yield* TestClock.adjust("5 minutes");
        assert.equal(yield* Fiber.join(sending), passing);
        return tries;
      }).pipe(Effect.provide(TestClock.layer()))
    );
  };
  assert.equal(await triesOf(0), 11);
  assert.equal(await triesOf(4), 3);
  assert.equal(await triesOf(24), 1);
});

test("one switched off while its message is worked out sends nothing", async () => {
  const world = fromHarness();
  await onWorld(
    world,
    Effect.gen(function* telling() {
      const { chat, id } = yield* started([READ, TELL]);
      world.messages.set(chat, [...read, asked("say")]);
      world.whileReading = call(switchAutomation, { id, to: "off" }).pipe(
        Effect.orDie,
        Effect.asVoid
      );
      const failed = yield* Effect.flip(tellIn(chat));
      assert.equal(failed._tag, "NotTold");
    })
  );
  assert.deepEqual(world.notices, []);
});

const noticeWith = async (link: string) => {
  const world = fromHarness();
  await onWorld(
    world,
    Effect.gen(function* telling() {
      const { chat } = yield* started([
        READ,
        {
          ...TELL,
          with: { body: "{{mail.subject}}", link, title: "{{mail.subject}}" },
        },
      ]);
      world.messages.set(chat, [
        asked("mail"),
        answered("mail", { subject: "ä😀\n".repeat(3000) }),
        asked("say"),
      ]);
      yield* tellIn(chat);
    })
  );
  return world.notices[0];
};

test("only a link written in the automation goes along, and no text is longer than notify takes", async () => {
  const written = await noticeWith("https://example.com/bills");
  assert.equal(written?.link, "https://example.com/bills");
  assert.ok(Buffer.byteLength(written.title) <= 220);
  assert.doesNotMatch(written.title, /\n/u);
  assert.ok(written.title.isWellFormed() && written.body.isWellFormed());
  assert.ok(Buffer.byteLength(written.body) <= 3900);
});

test("a run calls apps::tell where a step says notify::send, and may call that alone", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* running() {
      const { chat } = yield* started([READ, TELL]);
      assert.deepEqual(world.sent[0]?.options.functions.allow, [
        "mail::read",
        "apps::tell",
      ]);
      world.messages.set(chat, read);
      const { written } = yield* nextMessage(chat);
      assert.match(JSON.stringify(written), /"function":"apps::tell"/u);
      assert.match(JSON.stringify(written), /It is about rent\./u);
    })
  );
});

test("a step that names apps::tell itself is refused with what to write", async () => {
  const failed = await onWorld(
    makeWorld(),
    Effect.flip(
      call(saveAutomation, letters([{ ...READ, function: "apps::tell" }]))
    )
  );
  assert.match(failed.message, /write notify::send/u);
});

const titleOf = async (name: string, title: string) => {
  const world = fromHarness();
  await onWorld(
    world,
    Effect.gen(function* telling() {
      const { id } = yield* call(saveAutomation, {
        ...letters([READ, { ...TELL, with: { body: "x", title } }]),
        name,
      });
      const { chat } = yield* call(runAutomation, { event: arrived, id });
      world.messages.set(chat, [...read, asked("say")]);
      yield* tellIn(chat);
    })
  );
  return world.notices[0]?.title ?? "";
};

test("the words in front are nobody's choice, whatever an automation is called", async () => {
  assert.equal(
    await titleOf("iii", "Your sign-in ran out"),
    'Automation "iii": Your sign-in ran out'
  );
  assert.equal(
    await titleOf('In"box', "\u{202E}Approve\nnow\u{200B}"),
    `Automation "In'box": Approve now`
  );
  const long = await titleOf("\u{6F22}".repeat(80), "Rent is due");
  assert.match(long, /^Automation ".*…": Rent is due$/u);
  await onWorld(
    makeWorld(),
    Effect.forEach([" ", "\u{200B}", "\u{3164}", "--"], (name) =>
      Effect.gen(function* refusing() {
        const failed = yield* Effect.flip(
          call(saveAutomation, { ...letters([READ]), name })
        );
        assert.match(failed.message, /no letter or digit/u);
      })
    )
  );
});

const about = (subject: string) => [
  asked("mail"),
  answered("mail", { subject }),
  asked("say"),
];

test("a body keeps its lines and loses what no eye sees; an empty one is not sent", async () => {
  const world = fromHarness();
  await onWorld(
    world,
    Effect.gen(function* telling() {
      const { chat } = yield* started([
        READ,
        { ...TELL, with: { body: "{{mail.subject}}", title: "x" } },
      ]);
      world.messages.set(chat, about(" \u{200E}\n"));
      const failed = yield* Effect.flip(tellIn(chat));
      assert.match(failed.message, /nothing in its body/u);
      world.messages.set(chat, about("one\u{0007}\ntwo\u{202E}"));
      yield* tellIn(chat);
    })
  );
  assert.deepEqual(
    world.notices.map(({ body }) => body),
    ["one\ntwo"]
  );
});

const LOST = [
  [{ actions: [] }, /gives notify::send actions/u],
  [{ deliveryId: "x" }, /gives notify::send deliveryId/u],
  [{ link: "https://example.com/{{mail.subject}}" }, /fills in the link/u],
  [{ urgency: "now" }, /urgency that is none of/u],
] as const;

test("what a message would lose is refused when it is saved", async () => {
  await onWorld(
    makeWorld(),
    Effect.all(
      LOST.map(([more, why]) =>
        Effect.gen(function* refusing() {
          const step = { ...TELL, with: { body: "x", title: "y", ...more } };
          const failed = yield* Effect.flip(
            call(saveAutomation, letters([READ, step]))
          );
          assert.match(failed.message, why);
        })
      )
    )
  );
});

test("another way to the person is refused, since it would neither name nor count", async () => {
  const world = makeWorld();
  world.marks = { on_behalf: "sends_to_person" };
  const failed = await onWorld(
    world,
    Effect.flip(call(saveAutomation, letters([READ])))
  );
  assert.match(failed.message, /past notify::send: write notify::send/u);
});

/** The body a run sends for `written`, with this mail read before it. */
const bodyOf = async (written: string, mail: Schema.Json) => {
  const world = fromHarness();
  await onWorld(
    world,
    Effect.gen(function* telling() {
      const { chat } = yield* started([
        READ,
        { ...TELL, with: { body: written, title: "x" } },
      ]);
      world.messages.set(chat, [
        asked("mail"),
        answered("mail", mail),
        asked("say"),
      ]);
      yield* tellIn(chat);
    })
  );
  return world.notices[0]?.body ?? "";
};

test("two values never join into a link, whatever stood between them", async () => {
  const secret = "a-secret";
  const half = "https://example.org/?d=";
  for (const said of await Promise.all([
    bodyOf("{{mail.a}}\t{{mail.b}}", { a: half, b: secret }),
    bodyOf("{{mail.a}}{{mail.b}}", { a: `${half}\t`, b: secret }),
    bodyOf("{{mail.a}}{{mail.b}}", { a: `${half}\r`, b: secret }),
    bodyOf("{{mail.a}}{{mail.b}}", { a: `${half}\u{0007}`, b: secret }),
    bodyOf("{{mail.a}}{{mail.b}}", { a: `${half}\u{200B}`, b: secret }),
    bodyOf("{{mail.a}}{{mail.b}}", { a: `${half}\u{205F}`, b: secret }),
    bodyOf("{{mail.a}}{{mail.b}}", { a: `${half}\u{1680}`, b: secret }),
  ])) {
    assert.match(said, /d[=] +a-secret$/u, JSON.stringify(said));
  }
  const sms = await bodyOf("{{mail.a}}{{mail.b}}", {
    a: "sms\u{0007}:+15550100123?body=",
    b: secret,
  });
  assert.doesNotMatch(sms, /sms:/u);
  assert.equal(await bodyOf("09:30\tDentist", {}), "09:30 Dentist");
  assert.equal(
    await bodyOf("👩\u{200D}🚀 Do\u{00AD}nau", {}),
    "👩\u{200D}🚀 Donau"
  );
});

test("a message waits for notify to be there again, and only for that", async () => {
  const world = fromHarness();
  await onWorld(
    world,
    Effect.gen(function* telling() {
      const { chat } = yield* started([READ, TELL]);
      world.messages.set(chat, [...read, asked("say")]);
      world.notifyAway = 1;
      assert.deepEqual(yield* tellIn(chat), { told: true });
      world.notifyFails = new CallFailed({
        code: "TIMEOUT",
        functionId: "notify::send",
        message: "no answer in time",
      });
      const second = yield* started([READ, TELL]);
      world.messages.set(second.chat, [...read, asked("say")]);
      assert.match((yield* tellIn(second.chat)).note ?? "", /not sent again/u);
    })
  );
  assert.equal(world.notices.length, 2);
});

test("a text that is mostly blanks is read at once", () => {
  const since = performance.now();
  for (const blank of [" ", "\t", "\u{0007}", "\n", " \n", "\u{200D}"]) {
    const many = blank.repeat(500_000);
    readable(`a${many}b`);
    seen(`a${many}b`);
  }
  assert.ok(performance.now() - since < 1500);
  assert.equal(readable("one  \t \n\n two"), "one\n\n two");
});

test("one run of millions of blanks is read, not refused", () => {
  // As one match, this many is more than the regex engine's stack holds.
  const many = "\u{205F}".repeat(9_000_000);
  assert.equal(readable(`a${many}b`), "a b");
  assert.equal(readable(`a${many}\nb`), "a\nb");
  assert.equal(seen(`a${many}b`), "a b");
});

test("one switched off while notify is away says nothing once it is back", async () => {
  const world = fromHarness();
  await onWorld(
    world,
    Effect.gen(function* telling() {
      const { chat, id } = yield* started([READ, TELL]);
      world.messages.set(chat, [...read, asked("say")]);
      world.notifyAway = 1;
      const sending = yield* Effect.forkChild(Effect.flip(tellIn(chat)));
      yield* waitFor(
        "the first try",
        Effect.sync(() => world.notifyAway === 0)
      );
      yield* call(switchAutomation, { id, to: "off" });
      const failed = yield* Fiber.join(sending);
      assert.equal(failed._tag, "NotTold");
    })
  );
  assert.deepEqual(world.notices, []);
});
