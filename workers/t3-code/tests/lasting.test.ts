// What a person wrote, chose and named stays, and no chat waits for something that cannot come.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, waitFor } from "iii-effect";
import { memoryState } from "iii-effect/state";
import { test } from "vitest";

import { chatDeleted } from "../src/chat/contracts.ts";
import { entriesFor } from "../src/chat/entries.ts";
import {
  entryOfKey,
  goingOnKey,
  messageFromChat,
  sessionOf,
} from "../src/chat/ids.ts";
import type { Item } from "../src/chat/thread.ts";
import {
  answering,
  dispatched,
  listed,
  ready,
  run,
  statusIn,
  textsIn,
  thread3,
  worker,
} from "./bench.ts";
import type { Thread3 } from "./bench.ts";
import { harness } from "./harness.ts";
import { standIn } from "./stand-in.ts";
import type { Answer } from "./stand-in.ts";

type Written = Extract<Item, { readonly type: "user_message" }>;

const DAY = 86_400_000;

const seen = (one: Thread3, daysAgo: number) => ({
  kind: "thread.updated",
  location: "active",
  sequence: 60,
  thread: {
    ...listed(one, null),
    updatedAt: new Date(Date.now() - daysAgo * DAY).toISOString(),
  },
});

const says = (
  stock: ReturnType<typeof harness>,
  sessionId: string,
  words: string
) => textsIn(stock, sessionId).some((text) => text.includes(words));

/** `usual`, but for the commands of this type. */
const except =
  (usual: Answer, type: string, answer: () => ReturnType<Answer>): Answer =>
  (asked) =>
    asked.tag === "orchestration.dispatchCommand" &&
    JSON.stringify(asked.payload).includes(`"${type}"`)
      ? answer()
      : usual(asked);

test("a thread keeps its agent and model until the person picks another one in iii", async () => {
  await run(
    Effect.gen(function* models() {
      const one = thread3("th-1");
      const claude = { instanceId: "claudeAgent", model: "opus" };
      one.about({ modelSelection: claude });
      one.run("run-1", "completed", "web:1", { modelSelection: claude });
      one.says("a-1", "run-1", "Done");
      const stock = harness();
      const session = sessionOf(one.id);
      const usual = answering([one], () => null);
      const t3 = yield* standIn({ answer: usual, token: () => "good" });
      yield* Effect.gen(function* writing() {
        yield* waitFor("the copy", () => says(stock, session, "Done"));
        const chat = stock.sessions.get(session);
        // What the console's picker starts from.
        assert.equal(chat?.metadata.model, "claudeAgent::opus");
        assert.partialDeepStrictEqual(
          [...(chat?.entries.values() ?? [])].at(-1),
          { model: "opus", provider: "claudeAgent" }
        );
        yield* stock.write(session, "Same", 1, {
          model: "opus",
          provider: "claudeAgent",
        });
        assert.ok(!JSON.stringify(dispatched(t3)).includes("modelSelection"));
        yield* stock.lapse(session);
        yield* stock.write(session, "Other", 1, {
          model: "gpt",
          provider: "codex",
        });
        assert.partialDeepStrictEqual(dispatched(t3).at(-1), {
          modelSelection: { instanceId: "codex", model: "gpt" },
        });
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

test("a copy made again holds what the person wrote in it, and one with a message T3 lacks stays", async () => {
  await run(
    Effect.gen(function* copies() {
      const one = thread3("th-1");
      const two = thread3("th-2");
      for (const each of [one, two]) {
        each.run("run-1", "completed", "web:1");
        each.says("a-1", "run-1", "Done");
      }
      const stock = harness();
      const [first, second] = [sessionOf(one.id), sessionOf(two.id)];
      const usual = answering([one, two], () => null);
      const t3 = yield* standIn({
        answer: (asked) =>
          JSON.stringify(asked.payload).includes("Lost words")
            ? { fail: { _tag: "OrchestratorDispatchError" } }
            : usual(asked),
        token: () => "good",
      });
      yield* Effect.gen(function* aging() {
        yield* waitFor(
          "both copies",
          () => says(stock, first, "Done") && says(stock, second, "Done")
        );
        const { entryId } = yield* stock.write(first, "From iii", 1);
        const mine = messageFromChat(entryId);
        t3.sendTo(one.id, one.writes(mine, "run-2", "From iii"));
        t3.sendTo(one.id, one.says("a-2", "run-2", "Heard"));
        t3.sendTo(one.id, one.run("run-2", "completed", mine));
        yield* waitFor(
          "its answer",
          () => statusIn(stock, first) === "completed"
        );
        yield* stock.write(second, "Lost words", 1);
        yield* waitFor("the word about it", () =>
          says(stock, second, "did not take the message")
        );
        t3.send(seen(two, 30));
        t3.send(seen(one, 30));
        yield* waitFor("the first to leave", () => !stock.sessions.has(first));
        yield* call(chatDeleted, { output: { session_id: first } });
        assert.ok(says(stock, second, "Lost words"));
        t3.send(seen(one, 0));
        yield* waitFor("it to come back", () => says(stock, first, "Heard"));
        assert.deepEqual(textsIn(stock, first), [
          "assistant: Done",
          "user: From iii",
          "assistant: Heard",
        ]);
        assert.ok(says(stock, second, "Lost words"));
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

test("a message in a chat whose thread was archived brings the thread back", async () => {
  await run(
    Effect.gen(function* archived() {
      const one = thread3("iii:chat:s_1");
      const stock = harness();
      const state = memoryState();
      const t3 = yield* standIn({
        // Never in T3's list: archived after the first message.
        answer: answering([], () => null),
        token: () => "good",
      });
      const talk = (text: string) =>
        ready.pipe(
          Effect.andThen(stock.write("s_1", text, 1)),
          Effect.provide(worker(t3.url, stock, state))
        );
      yield* talk("Hello");
      yield* stock
        .lapse("s_1")
        .pipe(Effect.provide(worker(t3.url, stock, state)));
      yield* talk("Again");
      const launches = t3.asked.filter(
        ({ tag }) => tag === "orchestration.launchThread"
      );
      assert.equal(launches.length, 1);
      assert.partialDeepStrictEqual(dispatched(t3), [
        { threadId: one.id, type: "thread.unarchive" },
        { text: "Again", threadId: one.id, type: "message.dispatch" },
      ]);
    })
  );
});

test("a turn iii ended by itself is opened again while this worker goes on", async () => {
  await run(
    Effect.gen(function* lapsed() {
      const one = thread3("th-1");
      one.run("run-1", "running", "web:1");
      one.writes("web:1", "run-1", "Fix it");
      const stock = harness();
      const session = sessionOf(one.id);
      const t3 = yield* standIn({
        answer: answering([one], () => "run-1"),
        token: () => "good",
      });
      yield* Effect.gen(function* living() {
        const isRunning = () => statusIn(stock, session) === "running";
        yield* waitFor("the turn", isRunning);
        yield* stock.lapse(session);
        yield* waitFor("the next turn", isRunning);
        assert.ok(says(stock, session, "goes on in T3 Code"));
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

test("a turn iii hands over after its run ended does not stay at work", async () => {
  await run(
    Effect.gen(function* late() {
      const one = thread3("th-1");
      one.run("run-1", "running", "web:1");
      one.writes("web:1", "run-1", "Fix it");
      const stock = harness();
      const session = sessionOf(one.id);
      stock.handOverAfter(Effect.sleep("300 millis"));
      const t3 = yield* standIn({
        answer: answering([one], () => "run-1"),
        token: () => "good",
      });
      yield* Effect.gen(function* living() {
        yield* waitFor(
          "the turn",
          () => statusIn(stock, session) === "running"
        );
        const chat = stock.sessions.get(session);
        const first = chat?.turn?.id;
        chat?.queue.push({
          entryId: entryOfKey(goingOnKey("run-1", "")),
          message: { content: [], role: "custom", timestamp: 1 },
        });
        t3.sendTo(one.id, one.run("run-1", "completed", "web:1"));
        yield* waitFor(
          "the end of the second turn",
          () =>
            stock.sessions.get(session)?.turn?.id !== first &&
            statusIn(stock, session) === "completed"
        );
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

test("a chat ends when its thread is deleted in T3, also while the connection is away", async () => {
  await run(
    Effect.gen(function* deleted() {
      const one = thread3("th-1");
      const two = thread3("th-2");
      for (const each of [one, two]) {
        each.run("run-1", "running", "web:1");
        each.writes("web:1", "run-1", "Fix it");
      }
      const stock = harness();
      const isRunning = ({ id }: Thread3) =>
        statusIn(stock, sessionOf(id)) === "running";
      let left: readonly Thread3[] = [one, two];
      const t3 = yield* standIn({
        answer: (asked) =>
          asked.tag === "orchestration.subscribeThread" &&
          !left.some(({ id }) => JSON.stringify(asked.payload).includes(id))
            ? { fail: { _tag: "OrchestrationV2GetThreadProjectionError" } }
            : answering(left, () => "run-1")(asked),
        token: () => "good",
      });
      yield* Effect.gen(function* living() {
        yield* waitFor("both turns", () => isRunning(one) && isRunning(two));
        t3.sendTo(one.id, one.about({ deletedAt: "2026-12-23T12:00:00.000Z" }));
        yield* waitFor("the first end", () => !isRunning(one));
        left = [];
        t3.drop();
        yield* waitFor("the second end", () => !isRunning(two));
        assert.ok(says(stock, sessionOf(two.id), "was deleted in T3 Code"));
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

const ask = (status: string) => ({
  questions: [
    {
      header: "Colour",
      id: "q",
      options: [{ label: "Red" }, { label: "Blue" }],
      question: "Which?",
    },
  ],
  requestId: "ask-1",
  status,
  type: "user_input_request",
});

test("a card is taken back when T3 got the answer while this worker was gone", async () => {
  await run(
    Effect.gen(function* restarted() {
      const one = thread3("th-1");
      one.run("run-1", "waiting", "web:1");
      one.writes("web:1", "run-1", "Paint it");
      one.item("ask", "run-1", ask("waiting"));
      const stock = harness();
      const state = memoryState();
      const session = sessionOf(one.id);
      const t3 = yield* standIn({
        answer: answering([one], () => "run-1"),
        token: () => "good",
      });
      const card = () => [
        ...(stock.sessions.get(session)?.cards.values() ?? []),
      ];
      yield* waitFor("the card in the chat", () =>
        says(stock, session, "Waits for an answer")
      ).pipe(Effect.provide(worker(t3.url, stock, state)));
      one.item("ask", "run-1", ask("completed"));
      one.run("run-1", "running", "web:1");
      yield* waitFor("it to go", () => card()[0] === "withdrawn").pipe(
        Effect.provide(worker(t3.url, stock, state))
      );
      assert.equal(card().length, 1);
    })
  );
});

test("a card appears in the chat though iii could not write when the question came", async () => {
  await run(
    Effect.gen(function* unwritten() {
      const one = thread3("th-1");
      one.run("run-1", "running", "web:1");
      one.writes("web:1", "run-1", "Paint it");
      const stock = harness();
      const session = sessionOf(one.id);
      const t3 = yield* standIn({
        answer: answering([one], () => "run-1"),
        token: () => "good",
      });
      yield* Effect.gen(function* living() {
        yield* waitFor(
          "the turn",
          () => statusIn(stock, session) === "running"
        );
        stock.away(true);
        t3.sendTo(one.id, one.item("ask", "run-1", ask("waiting")));
        yield* waitFor("a try in vain", () => stock.refused() > 0);
        stock.away(false);
        yield* waitFor("the card in the chat", () =>
          says(stock, session, "Waits for an answer")
        );
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

test("a message T3 may have taken is not called unsent, and one it holds back ends its turn", async () => {
  await run(
    Effect.gen(function* unsure() {
      const one = thread3("th-1");
      const two = thread3("th-2");
      for (const each of [one, two]) {
        each.run("run-1", "completed", "web:1");
        each.says("a-1", "run-1", "Done");
      }
      const stock = harness();
      const [first, second] = [sessionOf(one.id), sessionOf(two.id)];
      let isBroken = true;
      const usual = answering([one, two], () => null);
      const t3 = yield* standIn({
        answer: except(usual, "message.dispatch", () =>
          isBroken ? { breaks: "answer" } : { value: { sequence: 9 } }
        ),
        token: () => "good",
      });
      yield* Effect.gen(function* living() {
        yield* waitFor(
          "both copies",
          () => says(stock, first, "Done") && says(stock, second, "Done")
        );
        yield* stock.write(first, "Broken", 1);
        yield* waitFor("the word about it", () =>
          says(stock, first, "It may have it")
        );
        isBroken = false;
        const { entryId } = yield* stock.write(second, "Held", 1);
        const mine = messageFromChat(entryId);
        t3.sendTo(two.id, two.writes(mine, "run-2", "Held"));
        t3.sendTo(
          two.id,
          two.run("run-2", "queued", mine, { queueHeld: true })
        );
        yield* waitFor(
          "the turn's end",
          () => statusIn(stock, second) === "completed"
        );
        assert.ok(says(stock, second, "waits in T3 Code"));
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

test("a name the person gave a chat stays, and T3's own title follows until then", async () => {
  await run(
    Effect.gen(function* named() {
      const one = thread3("th-1");
      one.run("run-1", "running", "web:1");
      one.writes("web:1", "run-1", "Fix it");
      const stock = harness();
      const state = memoryState();
      const session = sessionOf(one.id);
      const t3 = yield* standIn({
        answer: answering([one], () => "run-1"),
        token: () => "good",
      });
      const chat = () => stock.sessions.get(session);
      yield* Effect.gen(function* living() {
        yield* waitFor(
          "the turn",
          () => statusIn(stock, session) === "running"
        );
        t3.sendTo(one.id, one.about({ title: "Fix the footer" }));
        yield* waitFor("T3's title", () => chat()?.title === "Fix the footer");
      }).pipe(Effect.provide(worker(t3.url, stock, state)));
      const mine = chat();
      assert.ok(mine !== undefined);
      mine.title = "My name for it";
      yield* Effect.gen(function* again() {
        yield* ready;
        t3.sendTo(one.id, one.about({ title: "Another title" }));
        one.about({ title: "Another title" });
        yield* waitFor("it to be noted", () =>
          Object.values(chat()?.metadata ?? {}).includes("Another title")
        );
      }).pipe(Effect.provide(worker(t3.url, stock, state)));
      assert.equal(chat()?.title, "My name for it");
    })
  );
});

test("only what the person wrote stands as the person's words", () => {
  const item: Written = {
    createdBy: "user",
    id: "i",
    messageId: "web:1",
    ordinal: 1,
    providerTurnId: null,
    runId: "r",
    status: "completed",
    text: "Do it",
    title: null,
    type: "user_message",
    updatedAt: "2026-12-23T12:00:00.000Z",
  };
  const roleOf = (more: Partial<Written>) =>
    entriesFor({ ...item, ...more })[0]?.message.role;
  assert.equal(roleOf({}), "user");
  assert.equal(roleOf({ messageId: "iii:chat:e_1" }), "user");
  for (const others of [
    { messageId: "iii:started-by-an-agent" },
    { context: { guest: { name: "Somebody" } } },
    { scheduledTaskId: "nightly" },
    { senderThreadId: "th-2" },
    { createdBy: "agent" },
  ]) {
    assert.equal(roleOf(others), "custom");
  }
});
