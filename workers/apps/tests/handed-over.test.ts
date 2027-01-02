// Whom a run's text is handed to. One made-up subject goes through every kind of step and into an error,
// and is then looked for wherever this worker sends, keeps, logs or answers anything.
import assert from "node:assert/strict";

import { Effect, Option } from "effect";
import type { Schema } from "effect";
import { call } from "iii-effect";
import { notify } from "notify/contracts";
import { test } from "vitest";

import {
  checkAutomations,
  getAutomation,
  listAutomations,
  runAutomation,
  saveAutomation,
  startChat,
  tell,
  think,
} from "../src/automations/contracts.ts";
import type { Definition } from "../src/automations/definition.ts";
import { harnessSend } from "../src/automations/harness.ts";
import type { Message } from "../src/automations/message.ts";
import { ownAutomations } from "../src/own-automations.ts";
import { makeWorld, nextMessage, onWorld, runByHand } from "./engine.ts";

const SUBJECT = "Plum 7319 for Ada Example";

const everything: Definition = {
  description: "Reads a mail and does all there is with it.",
  name: "Everything",
  steps: [
    {
      function: "mail::read",
      id: "mail",
      kind: "call",
      title: "Read it",
      with: { id: "{{event.message_id}}" },
    },
    {
      answer: { gist: "what it says" },
      id: "sum",
      kind: "think",
      prompt: "Sum this up: {{mail.subject}}",
      title: "Sum it up",
    },
    {
      function: "notify::send",
      id: "say",
      kind: "call",
      title: "Tell me",
      with: { body: "{{mail.subject}}: {{sum.gist}}", title: "A mail" },
    },
    {
      about: "{{mail.subject}}",
      id: "talk",
      kind: "chat",
      task: "Say what it means.",
      title: "Talk it through",
    },
    {
      function: "mail::read",
      id: "again",
      kind: "call",
      title: "Read it again",
      with: { id: "{{event.message_id}}" },
    },
  ],
  trigger: { event: "mail::on-received", kind: "event" },
};

const made = (id: string, named: string): Message => ({
  content: [
    { arguments: { function: named, payload: {} }, id, type: "function_call" },
  ],
  role: "assistant",
});
const answered = (
  id: string,
  details: Schema.Json,
  isError = false
): Message => ({
  content: [],
  details,
  function_call_id: id,
  function_id: "x::y",
  is_error: isError,
  role: "function_result",
});

test("what a run read reaches the person, the model, its own chats and the store, and nobody else", async () => {
  const world = makeWorld();
  world.caller = "harness";
  world.providers = [
    { available: true, configured: true, default_model: "m", id: "p" },
  ];
  world.modelSays = { gist: SUBJECT };
  await onWorld(
    world,
    Effect.gen(function* goingThrough() {
      const { id } = yield* call(saveAutomation, everything, {
        metadata: { __harness_session: "maker" },
      });
      const { chat } = yield* runByHand({
        event: { event_id: "e1", message_id: "m1", place: SUBJECT },
        id,
      });
      const ofRun = { metadata: { __harness_session: chat } };
      const kept: Message[] = [
        made("mail", "mail::read"),
        answered("mail", { subject: SUBJECT }),
        made("sum", think.id),
      ];
      world.messages.set(chat, kept);
      const thought = yield* call(
        think,
        { answer: { gist: "what it says" }, prompt: "?" },
        ofRun
      );
      kept.push(answered("sum", thought), made("say", tell.id));
      const told = yield* call(tell, {}, ofRun);
      kept.push(answered("say", told), made("talk", startChat.id));
      const started = yield* call(startChat, { about: "?" }, ofRun);
      assert.equal(started.started, true);
      kept.push(
        answered("talk", started),
        made("again", "mail::read"),
        answered("again", { error: { message: `no mail ${SUBJECT}` } }, true)
      );
      world.caller = "llm-router";
      yield* nextMessage(chat);

      // The page shows why it failed, so the subject did go all the way.
      const shown = yield* call(getAutomation, { id });
      assert.ok(JSON.stringify(shown).includes(SUBJECT));

      // Whom the worker called with it. The test itself starts the run with it.
      const to = new Set(
        world.handed.flatMap((each) =>
          each.held.includes(SUBJECT) ? [each.to] : []
        )
      );
      to.delete(runAutomation.id);
      assert.deepEqual(
        [...to].filter((name) => !/(?:^|::)state::/u.test(name)).toSorted(),
        [harnessSend.id, notify.id, "router::complete"].toSorted()
      );
      // Of what the harness got, only the first message of the chat about it.
      assert.ok(!JSON.stringify(world.sent).includes(SUBJECT));
      const [about, ...more] = world.chats;
      assert.ok(about !== undefined && more.length === 0);
      const { message, ...rest } = about;
      assert.ok(message.includes(SUBJECT));
      assert.ok(!JSON.stringify(rest).includes(SUBJECT));
      assert.ok(!JSON.stringify(world.lined).includes(SUBJECT));

      // What an agent hears, and what stands in the log.
      world.onPage = false;
      world.caller = "harness";
      const heard = [
        yield* call(
          getAutomation,
          { id },
          { metadata: { __harness_session: "maker" } }
        ),
        yield* call(listAutomations, {}),
        yield* call(checkAutomations, {}),
        Option.getOrThrow(yield* ownAutomations),
        yield* call(runAutomation, { id }),
      ];
      assert.ok(world.wide.length > 0);
      for (const said of [heard, world.lines, world.wide]) {
        assert.ok(!JSON.stringify(said).includes(SUBJECT));
      }
    })
  );
});
