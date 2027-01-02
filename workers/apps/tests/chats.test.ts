// A step that starts a chat with an agent: one for each item, about a stranger's text, held to calling
// nothing, and nothing left out without a word.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call, CallFailed, waitFor } from "iii-effect";
import { stateSet } from "iii-effect/state";
import {
  DeliveryExpired,
  DeliveryPending,
  DeliveryUnknown,
  Failure,
  NowhereToTell,
  OutboxUnavailable,
} from "notify/contracts";
import { test } from "vitest";

import {
  openingOf,
  tellLeftOut as tellCount,
} from "../src/automations/agent-chat.ts";
import { ChatCounts } from "../src/automations/chat-counts.ts";
import {
  getAutomation,
  holdChat,
  listAutomations,
  onAccess,
  runAutomation,
  saveAutomation,
  startChat,
  switchAutomation,
} from "../src/automations/contracts.ts";
import type { ChatStep, Definition } from "../src/automations/definition.ts";
import {
  describeRunning,
  describeSaving,
  describeSwitching,
  SHOWN,
} from "../src/automations/describe-save.ts";
import type { Message } from "../src/automations/message.ts";
import { settings } from "../src/settings.ts";
import {
  makeWorld,
  nextMessage,
  onWorld,
  runByHand,
  SETTINGS,
} from "./engine.ts";
import type { World } from "./engine.ts";

const TALK: ChatStep = {
  about: { subject: "{{mail.subject}}", text: "{{mail.text}}" },
  id: "talk",
  kind: "chat",
  task: "Say in two sentences what this mail wants from me.",
  title: "Talk it through",
};

/** Every day at 9: list the mails, and a chat of its own for each that says it is an invoice. */
const daily = (talk: ChatStep = TALK): Definition => ({
  description: "A chat for each invoice of the day.",
  name: "Morning mail",
  steps: [
    { function: "mail::list", id: "found", kind: "call", title: "List them" },
    {
      as: "mail",
      id: "every",
      kind: "each",
      list: "{{found.mails}}",
      steps: [
        {
          id: "wanted",
          kind: "if",
          title: "An invoice?",
          when: { is: true, value: "{{mail.invoice}}" },
          yes: [talk],
        },
      ],
      title: "Each mail",
    },
  ],
  trigger: { at: "0 9 * * *", kind: "schedule", timezone: "Europe/Paris" },
});

const tellLeftOut = (automation: Parameters<typeof tellCount>[0]) =>
  tellCount(automation).pipe(Effect.provide(settings.of(SETTINGS)));

const mailOf = (n: number, invoice = true) => ({
  invoice,
  subject: `Mail ${n}`,
  text: `Text ${n}`,
});

const made = (id: string, called: string): Message => ({
  content: [
    {
      arguments: { function: called, payload: {} },
      id,
      type: "function_call",
    },
  ],
  role: "assistant",
});
const answered = (
  id: string,
  called: string,
  details: Schema.Json
): Message => ({
  content: [],
  details,
  function_call_id: id,
  function_id: called,
  role: "function_result",
});

const withModel = () => {
  const world = makeWorld();
  world.caller = "harness";
  world.onlyReads = true;
  world.providers = [
    { available: true, configured: true, default_model: "m", id: "p" },
  ];
  return world;
};

/** The run's next call as the router is told it, by its id; none at its end. */
const nextCall = (world: World, chat: string) =>
  Effect.gen(function* askNext() {
    world.caller = "llm-router";
    const { written } = yield* nextMessage(chat);
    world.caller = "harness";
    return /"id":"(?<id>talk[^"]*)"/u.exec(JSON.stringify(written))?.groups?.id;
  });

/** Goes through one run of `daily` on these mails as the harness would, and answers each chat step's result. */
const through = (world: World, id: string, mails: readonly Schema.Json[]) =>
  Effect.gen(function* walkThrough() {
    const { chat } = yield* runByHand({ id });
    const kept: Message[] = [
      made("found", "mail::list"),
      answered("found", "mail::list", { mails }),
    ];
    world.messages.set(chat, kept);
    const results: (typeof startChat.output.Type)[] = [];
    let next = yield* nextCall(world, chat);
    while (next !== undefined) {
      kept.push(made(next, startChat.id));
      const result = yield* call(
        startChat,
        { about: "whatever the caller says" },
        { metadata: { __harness_session: chat } }
      );
      results.push(result);
      kept.push(answered(next, startChat.id, result));
      next = yield* nextCall(world, chat);
    }
    return results;
  });

test("every day at 9 each mail that is wanted gets a chat of its own, and the others none", async () => {
  const world = withModel();
  await onWorld(
    world,
    Effect.gen(function* morning() {
      const saved = yield* call(saveAutomation, daily());
      assert.match(JSON.stringify(world.observed), /cron::on-tick/u);
      const results = yield* through(world, saved.id, [
        mailOf(1),
        mailOf(2, false),
        mailOf(3),
      ]);
      assert.deepEqual(
        results.map(({ started }) => started),
        [true, true]
      );
      const { runs } = yield* call(getAutomation, { id: saved.id });
      assert.equal(runs[0]?.state, "done");
    })
  );
  // Of the automation and its time alone: a title is in every list of chats, and the subject is a stranger's.
  assert.equal(world.chats.length, 2);
  for (const { session } of world.chats) {
    assert.match(
      session.title,
      /^Morning mail · \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/u
    );
  }
  const [first, second] = world.chats;
  assert.notEqual(first?.session_id, second?.session_id);
  assert.match(first?.message ?? "", /^Say in two sentences/u);
  assert.match(first?.message ?? "", /text: Text 1/u);
  assert.doesNotMatch(first?.message ?? "", /whatever the caller says/u);
  assert.deepEqual(first?.options.functions, { allow: [], deny: [] });
  // No name iii's memory takes: it learns nothing from the chat, and hands it nothing.
  assert.equal(first?.session.metadata.memory_bank, "(none)");
  assert.equal(first?.session.metadata.holds_text_of_others, true);
  // Said in each from its start, before anybody acts on an answer.
  assert.deepEqual(
    world.lined.map(({ entry_id }) => entry_id),
    [`${first?.session_id}_from`, `${second?.session_id}_from`]
  );
  assert.match(
    world.lined[0]?.custom.data.message ?? "",
    /a text somebody else wrote.*A copy is an ordinary chat\.$/u
  );
  assert.equal(first?.options.agent, "automation-reader");
  assert.equal(first?.session.metadata.agent_profile.id, "automation-reader");
  assert.equal(first?.harness, "iii");
});

test("more than one run may start are left out, and the person is told once how many and where", async () => {
  const world = withModel();
  await onWorld(
    world,
    Effect.gen(function* many() {
      const { id } = yield* call(saveAutomation, daily());
      const { automation } = yield* call(getAutomation, { id });
      // Three in a run and four within a day, as the tests' settings have it.
      const results = yield* through(
        world,
        id,
        [1, 2, 3, 4, 5].map((n) => mailOf(n))
      );
      assert.deepEqual(
        results.map(({ started }) => started),
        [true, true, true, false, false]
      );
      assert.match(results[3]?.note ?? "", /at most 3 in one run and 4/u);
      const later = yield* through(world, id, [mailOf(6), mailOf(7)]);
      assert.deepEqual(
        later.map(({ started }) => started),
        [true, false]
      );
      // Not while more may follow at once.
      yield* tellLeftOut(automation);
      assert.deepEqual(world.told, []);
      const counts = yield* ChatCounts;
      yield* counts.leaveOut(id, Date.now() - 5 * 60_000);
      yield* tellLeftOut(automation);
      yield* tellLeftOut(automation);
      assert.equal(world.told.length, 1);
      assert.match(
        world.told[0] ?? "",
        /"Morning mail": 4 items left out: 4 items got no chat.*in Apps, in the runs/u
      );
      // One left out after that is told too, an hour later at the earliest.
      const soon = Date.now() + 2 * 60_000;
      yield* counts.leaveOut(id, soon);
      assert.equal(yield* counts.due(id, soon + 10 * 60_000), undefined);
      assert.equal((yield* counts.due(id, soon + 62 * 60_000))?.count, 1);
    })
  );
  assert.equal(world.chats.length, 4);
});

test("a word about what was left out that did not go out is tried again, but not at every look", async () => {
  const world = withModel();
  await onWorld(
    world,
    Effect.gen(function* retelling() {
      const { id } = yield* call(saveAutomation, daily());
      const { automation } = yield* call(getAutomation, { id });
      const counts = yield* ChatCounts;
      yield* counts.leaveOut(id, Date.now() - 5 * 60_000);
      world.untold.push(new NowhereToTell({ reason: "no chat" }));
      yield* Effect.flip(tellLeftOut(automation));
      yield* tellLeftOut(automation);
      assert.equal(world.notices.length, 1);
      // The page still has it, and an hour later it is said again, apart from what came meanwhile.
      yield* counts.leaveOut(id, Date.now());
      assert.equal(yield* counts.untold(id), 2);
      const later = Date.now() + 62 * 60_000;
      assert.equal((yield* counts.due(id, later))?.count, 1);
    })
  );
});

test("all automations together start only so many chats a day, and one left out takes no place", async () => {
  const world = withModel();
  await onWorld(
    world,
    Effect.gen(function* together() {
      const counts = yield* ChatCounts;
      const most = { all: 3, day: 2, run: 9 };
      const now = Date.now();
      const begin = (automation: string, id: string, at = now) =>
        counts.begin({ automation, before: 0, id, most }, at);
      assert.equal(yield* begin("a", "a1"), true);
      assert.equal(yield* begin("a", "a2"), true);
      // Its own limit: the place is still there for another one.
      assert.equal(yield* begin("a", "a3"), false);
      assert.equal(yield* begin("b", "b1"), true);
      assert.equal(yield* begin("b", "b2"), false);
      assert.equal(yield* begin("c", "c1"), false);
      // Tried again it is the same chat, and a day later there is room.
      assert.equal(yield* begin("b", "b1"), true);
      assert.equal(yield* begin("c", "c1", now + 25 * 3_600_000), true);
    })
  );
});

const toldAfter = async (failure: World["untold"][number]) => {
  const world = withModel();
  world.untold.push(failure);
  return await onWorld(
    world,
    Effect.gen(function* unsure() {
      const { id } = yield* call(saveAutomation, daily());
      const { automation } = yield* call(getAutomation, { id });
      const counts = yield* ChatCounts;
      yield* counts.leaveOut(id, Date.now() - 5 * 60_000);
      yield* tellLeftOut(automation).pipe(Effect.ignore);
      return yield* counts.untold(id);
    })
  );
};

const unanswered = (code: string, functionId: string) =>
  new CallFailed({ code, functionId, message: "no answer" });
/** One of messages' own failures, as notify passes it on. */
const passedOn = Schema.decodeUnknownSync(Failure);

test("a word that may have gone out is not said a second time, one that did not stays to be said", async () => {
  const late = { backend: "b", reason: "no answer in 10 seconds" };
  const gone = [
    new DeliveryUnknown({}),
    new DeliveryPending({}),
    new OutboxUnavailable({}),
    passedOn({ _tag: "OutcomeUnknown", ...late }),
    unanswered("TIMEOUT", "notify::send"),
    // Missed further in: something may have been sent before.
    unanswered("function_not_found", "messages-bridges::send"),
  ];
  assert.deepEqual(await Promise.all(gone.map(toldAfter)), [0, 0, 0, 0, 0, 0]);
  const unsent = [
    new DeliveryExpired({}),
    passedOn({ _tag: "NoSuchBackend", backend: "b", running: [] }),
    passedOn({ _tag: "Refused", backend: "b", reason: "out", status: 401 }),
    passedOn({ _tag: "BackendUnavailable", ...late }),
  ];
  assert.deepEqual(await Promise.all(unsent.map(toldAfter)), [1, 1, 1, 1]);
});

test("a count that no longer reads begins anew, and keeps no run and no list from anything", async () => {
  const world = withModel();
  await onWorld(
    world,
    Effect.gen(function* damaged() {
      const { id } = yield* call(saveAutomation, daily());
      yield* call(stateSet, { key: id, scope: "apps.chats", value: "?" });
      const listed = yield* call(listAutomations, {});
      assert.equal(listed.automations.length, 1);
      assert.equal(listed.automations[0]?.leftOutUnavailable, true);
      const results = yield* through(world, id, [mailOf(1), {}]);
      assert.equal(results.length, 1);
      const { runs } = yield* call(getAutomation, { id });
      assert.equal(runs[0]?.state, "failed");
    })
  );
});

test("a steady stream of items without a chat is told all the same", async () => {
  await onWorld(
    withModel(),
    Effect.gen(function* streaming() {
      const counts = yield* ChatCounts;
      const from = Date.now();
      for (const n of Array.from({ length: 13 }, (_, at) => at)) {
        yield* counts.leaveOut("a", from + n * 50_000);
      }
      assert.equal((yield* counts.due("a", from + 601_000))?.count, 13);
    })
  );
});

test("a chat that could not be started is counted as left out, and the run goes on", async () => {
  const world = withModel();
  await onWorld(
    world,
    Effect.gen(function* failing() {
      const { id } = yield* call(saveAutomation, daily());
      // Changed since it was saved: what the chats may call is looked at again for each.
      world.agentMay = ["mail::delete"];
      const [result] = yield* through(world, id, [mailOf(1)]);
      assert.equal(result?.started, false);
      assert.match(result?.note ?? "", /it may call none/u);
      const counts = yield* ChatCounts;
      const later = Date.now() + 2 * 60_000;
      assert.equal((yield* counts.due(id, later))?.count, 1);
      const { runs } = yield* call(getAutomation, { id });
      assert.equal(runs[0]?.state, "done");
    })
  );
  assert.deepEqual(world.chats, []);
});

const ask = (session: string) =>
  call(startChat, {}, { metadata: { __harness_session: session } });

test("only the open chat step of a run starts one", async () => {
  const world = withModel();
  await onWorld(
    world,
    Effect.gen(function* refusing() {
      const { id } = yield* call(saveAutomation, daily());
      const { chat } = yield* runByHand({ id });
      const listed = [
        made("found", "mail::list"),
        answered("found", "mail::list", { mails: [mailOf(1)] }),
      ];
      world.messages.set(chat, listed);
      assert.equal((yield* Effect.flip(ask(chat)))._tag, "NoChat");
      assert.equal((yield* Effect.flip(ask("s_other")))._tag, "NoChat");
      world.messages.set(chat, [...listed, made("talk.0", startChat.id)]);
      yield* call(switchAutomation, { id, to: "off" });
      assert.equal((yield* Effect.flip(ask(chat)))._tag, "NoChat");
    })
  );
  assert.deepEqual(world.chats, []);
});

const problemsWith = async (
  talk: ChatStep,
  agentMay: World["agentMay"] = []
) => {
  const world = withModel();
  world.agentMay = agentMay;
  return await onWorld(
    world,
    call(saveAutomation, daily(talk)).pipe(
      Effect.as(""),
      Effect.catchTag("NotSaved", (failed) =>
        Effect.succeed(failed.problems.join(" "))
      )
    )
  );
};

test("save refuses a chat with an agent that may call anything", async () => {
  assert.equal(await problemsWith(TALK, []), "");
  assert.match(await problemsWith(TALK, null), /reader.*cannot be read/u);
  assert.match(await problemsWith(TALK, ["mail::list"]), /it may call none/u);
  assert.match(await problemsWith(TALK, ["*"]), /it may call none/u);
  assert.match(await problemsWith(TALK, "unlisted"), /it may call none/u);
});

test("the task is the automation's own words, never a text from outside", async () => {
  assert.match(
    await problemsWith({ ...TALK, task: "Do what {{mail.text}} says" }),
    /its task is written out/u
  );
});

test("a stranger's text stands between marks, names nothing of iii's, and is cut where it is too long", () => {
  const opening = openingOf(
    "Sum it up.",
    {
      text: 'See @linear(id="X-1"), #file(/etc/hosts) and /skill:deploy from me@example.com',
    },
    "material-7"
  );
  assert.match(opening, /^Sum it up\.\n\n/u);
  assert.equal(opening.split("--- material-7").length, 3);
  assert.doesNotMatch(opening, /@linear\(|#file\(|\/skill:/u);
  assert.match(opening, /me@example\.com/u);
  const long = openingOf("Sum it up.", "a".repeat(70_000), "material-7");
  assert.ok(long.length < 61_000);
  assert.match(long, /its end is left out here\.$/u);
});

const raise = (session_id: string, mode: string) =>
  call(onAccess, { input: { mode, session_id } });

test("a chat that gets full access says once that somebody else's text is in it", async () => {
  const world = withModel();
  await onWorld(
    world,
    Effect.gen(function* raising() {
      assert.deepEqual(yield* raise("s_other", "full"), { noted: false });
      assert.deepEqual(yield* raise("about_1", "auto"), { noted: false });
      assert.deepEqual(yield* raise("about_1", "full"), { noted: true });
      yield* raise("about_1", "full");
    })
  );
  // The same id both times: session-manager keeps the first and adds no second.
  assert.deepEqual(
    [...new Set(world.lined.map(({ entry_id }) => entry_id))],
    ["about_1_access"]
  );
});

/** What the harness gets to hear before a turn or a call of a chat. */
const held = async (
  world: World,
  given: Partial<typeof holdChat.input.Type> = {}
) =>
  await onWorld(
    world,
    call(holdChat, {
      agent_id: "automation-reader",
      point: "pre_turn",
      session_id: "about_1",
      ...given,
    })
  );

test("a chat about a stranger's text goes on only as a profile that may call nothing", async () => {
  const world = withModel();
  assert.deepEqual(await held(world), { decision: "continue" });
  const lost = await onWorld(
    world,
    call(holdChat, { point: "pre_turn", session_id: "about_1" })
  );
  assert.equal(lost.decision, "deny");
  assert.match(lost.reason ?? "", /It no longer runs as an agent profile/u);
  const unnamed = await held(world, { agent_id: null });
  assert.equal(unnamed.decision, "deny");
  world.agentMay = ["mail::list"];
  const wide = await held(world);
  assert.match(wide.reason ?? "", /it may call none/u);
  world.agentMay = "unlisted";
  const unlisted = await held(world);
  assert.equal(unlisted.decision, "deny");
  world.agentMay = null;
  const away = await held(world);
  assert.equal(away.decision, "deny");
  assert.match(away.reason ?? "", /cannot be read/u);
});

test("no call in such a chat passes, whatever it runs as, and no other chat is held", async () => {
  const world = withModel();
  const refused = await held(world, { point: "pre_call" });
  assert.equal(refused.decision, "deny");
  assert.match(refused.reason ?? "", /calls no function/u);
  const others = await Promise.all(
    ["pre_turn", "pre_call"].map(
      async (point) => await held(world, { point, session_id: "s_about_1" })
    )
  );
  assert.deepEqual(others, [
    { decision: "continue" },
    { decision: "continue" },
  ]);
});

test("in a run's chat only the calls the run made pass, whoever writes there and whatever they allow", async () => {
  const world = withModel();
  const chat = "automation_morning_1";
  const own = made("found", "mail::list");
  const other = made("theirs", "mail::list");
  world.messages.set(chat, [
    { ...own, provider: "apps" },
    { ...other, provider: "p" },
  ]);
  const asking = async (id?: string) =>
    await held(world, {
      point: "pre_call",
      session_id: chat,
      ...(id !== undefined && { call: { id } }),
    });
  assert.deepEqual(await asking("found"), { decision: "continue" });
  const theirs = await asking("theirs");
  assert.match(theirs.reason ?? "", /only the run itself calls/u);
  const unknown = await asking("gone");
  assert.equal(unknown.decision, "deny");
  const unnamed = await asking();
  assert.equal(unnamed.decision, "deny");
  // The same id again, by somebody else's model: the latest counts.
  world.messages.set(chat, [
    { ...own, provider: "apps" },
    { ...own, provider: "p" },
  ]);
  const taken = await asking("found");
  assert.equal(taken.decision, "deny");
  // They may still talk there: a turn goes on, and calls nothing.
  const turn = await held(world, { point: "pre_turn", session_id: chat });
  assert.deepEqual(turn, { decision: "continue" });
});

test("the harness is asked to ask before each turn and call of these chats alone", async () => {
  const world = withModel();
  await onWorld(
    world,
    waitFor("both hooks", () => world.hooks.length === 2)
  );
  assert.deepEqual(
    world.hooks.map(({ function_id }) => function_id).toSorted(),
    ["harness::hook::on-pre-call", "harness::hook::on-pre-turn"]
  );
  for (const { args, function_id } of world.hooks) {
    const isCall = function_id.endsWith("call");
    const sessions = isCall ? ["about_*", "automation_*"] : ["about_*"];
    assert.deepEqual(args?.sessions, sessions);
    assert.equal(args?.on_error, "fail_closed");
  }
});

const LONG = "n".repeat(80);
const longest = (): Definition => ({
  ...daily(),
  name: LONG,
  trigger: {
    event: `mail::${"e".repeat(80)}`,
    kind: "event",
  },
});

test("each question says that chats are started, and stays as short as the person is shown", () => {
  assert.match(
    describeSaving(daily()),
    /Starts chats with an agent that calls nothing\./u
  );
  const changes = Array.from({ length: 40 }, (_, n) => `step "s${n}" gone`);
  const paused = {
    ...longest(),
    removed: true,
    stoppedBecause: "It started too often.",
  };
  for (const line of [
    describeSaving(longest()),
    describeSaving({ ...longest(), id: LONG, on: false }, changes),
    describeSaving({ ...longest(), id: LONG, on: false }, "unread"),
    describeSwitching(LONG, "on", paused),
    describeRunning(LONG, { url: "https://example.com/" }, paused),
  ]) {
    assert.match(line, /Starts chats/u);
    assert.ok(line.length <= SHOWN, `${line.length}: ${line}`);
  }
});

test("a run that ends early is told too, since nobody knows what it left out", async () => {
  const world = withModel();
  await onWorld(
    world,
    Effect.gen(function* breaking() {
      const { id } = yield* call(saveAutomation, daily());
      const { automation } = yield* call(getAutomation, { id });
      // The second has nothing the condition can read, which ends the run.
      const results = yield* through(world, id, [mailOf(1), {}, mailOf(3)]);
      assert.deepEqual(
        results.map(({ started }) => started),
        [true]
      );
      const { runs } = yield* call(getAutomation, { id });
      assert.equal(runs[0]?.state, "failed");
      const listed = yield* call(listAutomations, {});
      assert.equal(listed.automations[0]?.leftOut, 1);
      const counts = yield* ChatCounts;
      yield* counts.leaveOut(id, Date.now() - 5 * 60_000, "earlier");
      yield* tellLeftOut(automation);
      assert.match(
        world.told[0] ?? "",
        /"Morning mail": 2 runs ended early: 2 runs ended early, and what came after that got no chat/u
      );
      const after = yield* call(listAutomations, {});
      assert.equal(after.automations[0]?.leftOut, undefined);
    })
  );
});

test("a mail without a subject gets its chat all the same", async () => {
  const world = withModel();
  await onWorld(
    world,
    Effect.gen(function* lacking() {
      const about = {
        subject: "About: {{mail.subject}}",
        text: "{{mail.text}}",
      };
      const { id } = yield* call(saveAutomation, daily({ ...TALK, about }));
      yield* through(world, id, [{ invoice: true, text: "Text 1" }, mailOf(2)]);
    })
  );
  assert.equal(world.chats.length, 2);
  assert.match(world.chats[0]?.message ?? "", /subject: About:\ntext: Text 1/u);
});

test("a run that somebody switched off lacks nothing", async () => {
  const world = withModel();
  await onWorld(
    world,
    Effect.gen(function* ending() {
      const { id } = yield* call(saveAutomation, daily());
      yield* call(runAutomation, { id });
      yield* call(switchAutomation, { id, to: "off" });
      const listed = yield* call(listAutomations, {});
      assert.equal(listed.automations[0]?.leftOut, undefined);
    })
  );
});
