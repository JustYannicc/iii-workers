// An automation starts a chat with an agent through a chat step and in no other way: that one runs in
// iii's own harness, with an agent that may call nothing. A step that called what starts, goes on with or
// moves a chat could hand a stranger's text to an agent with every power the person has.
import assert from "node:assert/strict";

import { Effect, Fiber, Layer, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, memoryState, waitFor } from "iii-effect";
import { withJournalScopes } from "iii-effect-workflow/testing";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import { chatAgent } from "../src/automations/chat-agent.ts";
import {
  getAutomation,
  listAutomations,
  runAutomation,
  saveAutomation,
  startChat,
  switchAutomation,
} from "../src/automations/contracts.ts";
import type { ChatStep, Definition } from "../src/automations/definition.ts";
import { harnessSend, harnessStart } from "../src/automations/harness.ts";
import { leadsToAgents } from "../src/automations/iiis-own.ts";
import { judgeCall } from "../src/automations/only-reads.ts";
import { settings } from "../src/settings.ts";
import {
  makeWorld,
  nextMessage,
  onWorld,
  runByHand,
  SETTINGS,
} from "./engine.ts";

const calling = (id: string, given: Schema.JsonObject = {}) =>
  ({
    description: "Hands a mail to an agent.",
    name: "Hand it on",
    steps: [
      {
        function: id,
        id: "talk",
        kind: "call",
        title: "Hand it on",
        with: given,
      },
    ],
    trigger: { event: "mail::on-received", kind: "event" },
  }) satisfies Definition;

/** Known to the tests' engine, as iii has them: none says anything of itself. */
const LEADING = [
  "harness::send",
  "harness::spawn",
  "session::set-harness",
  "codex::harness::turn",
  "kanban::ticket::start",
  "fp::pipe",
];
const REFUSED = /so no automation may call it/u;

for (const onlyReads of [true, false]) {
  test(`no automation is saved with a step that leads to an agent, onlyReads ${onlyReads}`, async () => {
    const world = makeWorld();
    world.onlyReads = onlyReads;
    await onWorld(
      world,
      Effect.gen(function* saving() {
        for (const id of LEADING) {
          const refused = yield* Effect.flip(call(saveAutomation, calling(id)));
          assert.match(refused.message, REFUSED, id);
        }
      })
    );
  });
}

test("one saved before this rule neither starts, nor is switched on, nor makes the call", async () => {
  const memory = memoryState();
  const id = "hand-it-on-3f2a1c";
  memory(stateSet.id, {
    key: id,
    scope: "apps.automations",
    value: {
      ...calling("harness::send"),
      changedAt: 1,
      createdAt: 1,
      id,
      on: true,
      removed: false,
      revision: 1,
      since: 1,
    },
  });
  const world = makeWorld(withJournalScopes(memory));
  world.onlyReads = false;
  await onWorld(
    world,
    Effect.gen(function* startingOld() {
      const started = yield* Effect.flip(call(runAutomation, { id }));
      assert.equal(started._tag, "NotAllowedHere");
      assert.match(JSON.stringify(started), REFUSED);
      yield* call(switchAutomation, { id, to: "off" });
      const on = yield* Effect.flip(call(switchAutomation, { id, to: "on" }));
      assert.equal(on._tag, "NotAllowedHere");
    })
  );
  assert.equal(world.sent.length, 0);
});

const judged = (called: string, onlyReads: boolean) => {
  const { steps } = calling(called);
  return judgeCall(steps, {
    callId: "talk",
    function: called,
    kind: "call",
    payload: {},
    shown: {},
    step: "talk",
    title: "Hand it on",
  }).pipe(Effect.provide(settings.of({ ...SETTINGS, onlyReads })));
};

test("a run under way is stopped before such a call, also where the function is away", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* judging() {
      for (const called of LEADING) {
        for (const onlyReads of [true, false]) {
          const verdict = yield* judged(called, onlyReads);
          assert.equal(verdict.kind, "refused", `${called}, ${onlyReads}`);
        }
      }
      world.gone.push("harness::send", "fp::pipe");
      assert.equal((yield* judged("harness::send", false)).kind, "refused");
      // Its word is not there to be read: asked again, never let through.
      assert.equal((yield* judged("fp::pipe", false)).kind, "unknown");
      assert.equal((yield* judged("mail::read", false)).kind, "fine");
    })
  );
});

test("where chats begin no word of a function's own counts; elsewhere in iii it does", () => {
  const reads = { onlyReads: true, saysWhom: true };
  for (const id of [
    "harness::send",
    "harness::switch",
    "harness::side-chat::open",
    "laptop/harness::spawn",
    "session::create",
    "session::fork",
    "session::set-harness",
    "claude-code::harness::turn",
    "acp-codex::harness::turn",
    "acp-antigravity::task",
    "laptop/acp-antigravity::task",
  ]) {
    assert.equal(leadsToAgents(id, reads), true, id);
  }
  for (const id of [
    "workflow::run",
    "cron::create",
    "shell::exec",
    "engine::observers::register",
    "state::set",
    "configuration::set",
    "mcp-client::call",
    "provider-openai::complete",
    "slack::chat::post-message",
    "github::exec",
    "sandbox-libkrun::run",
  ]) {
    assert.equal(leadsToAgents(id), true, id);
    assert.equal(leadsToAgents(id, { onlyReads: true }), false, id);
    assert.equal(leadsToAgents(id, { saysWhom: true }), false, id);
  }
  for (const id of [
    "mail::send",
    "notify::send",
    "database::query",
    "github::pr::list",
  ]) {
    assert.equal(leadsToAgents(id), false, id);
  }
  // It goes through this very check itself.
  assert.equal(leadsToAgents("apps::automations::run"), false);
});

test("the chat a step starts runs in iii's own harness and can be asked for in no other", () => {
  const asked = {
    harness: "iii",
    idempotency_key: "k",
    message: "m",
    model: "m",
    options: {
      agent: "automation-reader",
      functions: { allow: [], deny: [] },
      max_total_tokens: 1,
      max_turns: 1,
    },
    session: {
      metadata: {
        agent_profile: { id: "automation-reader", name: "Reader" },
        holds_text_of_others: true,
        memory_bank: "(none)",
        started_by: { id: "a", name: "A" },
      },
      title: "t",
    },
    session_id: "about_1",
  };
  const read = Schema.decodeUnknownOption(harnessStart.input);
  assert.ok(Option.isSome(read(asked)));
  for (const harness of ["claude-code", "codex", "", undefined]) {
    assert.ok(Option.isNone(read({ ...asked, harness })), String(harness));
  }
});

test("a run goes to iii's own harness by name, and no other one can be named", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* startingRun() {
      const { id } = yield* call(saveAutomation, {
        description: "Tells.",
        name: "Own harness",
        steps: [
          {
            function: "notify::send",
            id: "tell",
            kind: "call",
            title: "Tell me",
            with: { body: "Hello", title: "Hello" },
          },
        ],
        trigger: { kind: "byHand" },
      });
      yield* call(runAutomation, { id });
      yield* waitFor("the run", () => world.sent.length === 1);
      const [sent] = world.sent;
      assert.equal(sent?.harness, "iii");
      const read = Schema.decodeUnknownOption(harnessSend.input);
      assert.ok(Option.isSome(read(sent)));
      for (const harness of ["claude-code", "acp-codex", "", undefined]) {
        assert.ok(Option.isNone(read({ ...sent, harness })), String(harness));
      }
    })
  );
});

// Whoever hands an agent the text of another chat can go by this mark. It counts only if it is there
// before the first word is: so both chats of an automation are asked for with it, in the call that makes them.
test("a chat that holds somebody else's text is marked by the call that makes it, or not made", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* startingRun() {
      const { id } = yield* call(
        saveAutomation,
        calling("mail::read", { id: "{{event.message_id}}" })
      );
      yield* call(runAutomation, { event: { message_id: "m" }, id });
    })
  );
  const [sent] = world.sent;
  assert.ok(sent !== undefined);
  assert.equal(sent.session.metadata.holds_text_of_others, true);
  const read = Schema.decodeUnknownOption(harnessSend.input);
  assert.ok(Option.isSome(read(sent)));
  const { holds_text_of_others: _mark, ...unmarked } = sent.session.metadata;
  assert.ok(
    Option.isNone(
      read({ ...sent, session: { ...sent.session, metadata: unmarked } })
    )
  );
});

test("while the setting is off, as it is at first, no chat step is saved and none starts a chat", async () => {
  const world = makeWorld();
  world.providers = [
    { available: true, configured: true, default_model: "m", id: "p" },
  ];
  const talk = {
    ...calling("mail::read"),
    steps: [
      {
        about: "{{event.message_id}}",
        id: "talk",
        kind: "chat",
        task: "Say what it wants.",
        title: "Talk it through",
      },
    ],
  } satisfies Definition;
  await onWorld(
    world,
    Effect.gen(function* switchingOff() {
      const { id } = yield* call(saveAutomation, talk);
      const { chat } = yield* runByHand({
        event: { message_id: "m" },
        id,
      });
      const { written } = yield* nextMessage(chat);
      const made = /"id":"(?<id>talk[^"]*)"/u.exec(JSON.stringify(written));
      assert.ok(chat !== undefined && made?.groups?.id !== undefined);
      // As the harness keeps it while it makes the call.
      world.messages.set(chat, [
        {
          content: [
            {
              arguments: { function: startChat.id, payload: {} },
              id: made.groups.id,
              type: "function_call",
            },
          ],
          role: "assistant",
        },
      ]);
    })
  );
  // Read when the worker starts again: the run saved above is still under way then.
  world.startsChats = false;
  await onWorld(
    world,
    Effect.gen(function* startingNone() {
      const refused = yield* Effect.flip(call(saveAutomation, talk));
      assert.match(refused.message, /start no chats here/u);
      const { automations } = yield* call(listAutomations, {});
      const [saved] = automations;
      assert.ok(saved !== undefined);
      const { runs } = yield* call(getAutomation, { id: saved.id });
      const [run] = runs;
      assert.ok(run?.chat !== undefined);
      world.caller = "harness";
      const outcome = yield* call(
        startChat,
        { about: "m" },
        { metadata: { __harness_session: run.chat } }
      );
      assert.equal(outcome.started, false);
      assert.match(outcome.note ?? "", /start no chats here/u);
    })
  );
  assert.equal(world.chats.length, 0);
  assert.equal(
    Schema.decodeUnknownSync(settings.schema)({}).startsChats,
    false
  );
});

test("until the settings are read a run waits with its chat step, and no item loses its chat", async () => {
  const world = makeWorld();
  world.settingsUnread = true;
  const step: ChatStep = {
    about: "{{event.message_id}}",
    id: "talk",
    kind: "chat",
    task: "Say what it wants.",
    title: "Talk it through",
  };
  const verdict = await onWorld(
    world,
    judgeCall([step], {
      callId: "talk",
      function: startChat.id,
      kind: "call",
      payload: {},
      shown: {},
      step: "talk",
      title: "Talk it through",
    }).pipe(Effect.provide(settings.layer))
  );
  assert.equal(verdict.kind, "unknown");
});

test("while the settings stay unread, save says that and not that the person switched it off", async () => {
  const world = makeWorld();
  world.settingsUnread = true;
  await onWorld(
    world,
    Effect.gen(function* waitingInVain() {
      const waiting = yield* Effect.forkChild(chatAgent(), {
        startImmediately: true,
      });
      yield* TestClock.adjust("11 seconds");
      const { problem } = yield* Fiber.join(waiting);
      assert.match(problem ?? "", /not read yet.*Try again/u);
    }).pipe(Effect.provide(Layer.mergeAll(settings.layer, TestClock.layer())))
  );
});
