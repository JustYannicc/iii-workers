import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, waitFor } from "iii-effect";
import { memoryState } from "iii-effect/state";
import { test } from "vitest";

import {
  answerCard,
  cancelTurn,
  chatDeleted,
  steerTurn,
  takeTurn,
} from "../src/chat/contracts.ts";
import { messageFromChat, sessionOf } from "../src/chat/ids.ts";
import { deleteChat } from "../src/chat/stock.ts";
import { NotFromHarness } from "../src/failures.ts";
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

test("a run in T3 stands in iii with its text and end, and a restart writes nothing twice", async () => {
  await run(
    Effect.gen(function* mirrored() {
      const one = thread3("th-1");
      one.run("run-1", "running", "web:1");
      one.writes("web:1", "run-1", "Fix it");
      one.says("a-1", "run-1", "On it", true);
      const stock = harness();
      const state = memoryState();
      const session = sessionOf(one.id);
      let active: string | null = "run-1";
      const t3 = yield* standIn({
        answer: answering([one], () => active),
        token: () => "good",
      });
      yield* Effect.gen(function* first() {
        yield* waitFor("the first words", () =>
          textsIn(stock, session).includes("assistant: On it")
        );
        assert.equal(statusIn(stock, session), "running");
        t3.sendTo(one.id, one.says("a-1", "run-1", "On it. Done."));
        t3.sendTo(one.id, one.run("run-1", "completed", "web:1"));
        yield* waitFor(
          "its end",
          () => statusIn(stock, session) === "completed"
        );
      }).pipe(Effect.provide(worker(t3.url, stock, state)));
      const before = textsIn(stock, session);
      assert.deepEqual(before, ["user: Fix it", "assistant: On it. Done."]);

      // The bridge is away while T3 goes on: a second run, still at work.
      one.writes("web:2", "run-2", "And the tests");
      one.says("a-2", "run-2", "Running them");
      one.run("run-2", "running", "web:2");
      active = "run-2";
      yield* waitFor("what was missed", () =>
        textsIn(stock, session).includes("assistant: Running them")
      ).pipe(Effect.provide(worker(t3.url, stock, state)));
      assert.deepEqual(textsIn(stock, session), [
        ...before,
        "user: And the tests",
        "assistant: Running them",
      ]);
      assert.equal(statusIn(stock, session), "running");
      // Naming a chat again would put it on top of iii's list after every restart.
      assert.equal(stock.renamed(), 0);
    })
  );
});

test("a turn iii gave up is opened again while its run goes on", async () => {
  await run(
    Effect.gen(function* lapsed() {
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
      const running = waitFor(
        "the turn",
        () => statusIn(stock, session) === "running"
      );
      yield* running.pipe(Effect.provide(worker(t3.url, stock, state)));
      const turn = stock.sessions.get(session)?.turn;
      assert.ok(turn !== undefined);
      turn.status = "failed";
      yield* running.pipe(Effect.provide(worker(t3.url, stock, state)));
      assert.notEqual(stock.sessions.get(session)?.turn?.id, turn.id);
      assert.deepEqual(textsIn(stock, session), [
        "user: Fix it",
        "custom: The agent goes on in T3 Code.",
      ]);
    })
  );
});

test("a chat a person deleted never comes back, not after a restart either", async () => {
  await run(
    Effect.gen(function* deleted() {
      const one = thread3("th-1");
      const two = thread3("th-2");
      for (const each of [one, two]) {
        each.run("run-1", "completed", "web:1");
        each.says("a-1", "run-1", "Done");
      }
      const stock = harness();
      const state = memoryState();
      const t3 = yield* standIn({
        answer: answering([one, two], () => null),
        token: () => "good",
      });
      const isShown = ({ id }: Thread3) =>
        textsIn(stock, sessionOf(id)).includes("assistant: Done");
      yield* Effect.gen(function* first() {
        yield* waitFor("both chats", () => isShown(one) && isShown(two));
        yield* call(deleteChat, { session_id: sessionOf(one.id) });
        yield* call(chatDeleted, { output: { session_id: sessionOf(one.id) } });
      }).pipe(Effect.provide(worker(t3.url, stock, state)));
      // The other one goes while the bridge is away, so nobody tells it.
      stock.sessions.delete(sessionOf(two.id));
      const three = thread3("th-3");
      three.run("run-1", "completed", "web:1");
      three.says("a-1", "run-1", "Done");
      const again = yield* standIn({
        answer: answering([one, two, three], () => null),
        token: () => "good",
      });
      yield* waitFor("the third chat", () => isShown(three)).pipe(
        Effect.andThen(
          waitFor("all three to be looked at", () =>
            [one, two, three].every(({ id }) =>
              JSON.stringify(again.asked).includes(id)
            )
          )
        ),
        Effect.andThen(
          waitFor("no other chat", () => stock.sessions.size === 1)
        ),
        Effect.provide(worker(again.url, stock, state))
      );
      assert.deepEqual([...stock.sessions.keys()], [sessionOf(three.id)]);
    })
  );
});

test("a chat begun in iii becomes a thread, and its message does not come back as a second one", async () => {
  await run(
    Effect.gen(function* begun() {
      const stock = harness();
      const one = thread3("iii:chat:s_1");
      const t3 = yield* standIn({
        answer: answering([], () => null),
        token: () => "good",
      });
      yield* Effect.gen(function* talking() {
        yield* ready;
        const { entryId } = yield* stock.write("s_1", "Hello", 1);
        yield* waitFor("the thread to be followed", () =>
          t3.asked.some(({ tag }) => tag === "orchestration.subscribeThread")
        );
        const launched = t3.asked.find(
          ({ tag }) => tag === "orchestration.launchThread"
        );
        assert.partialDeepStrictEqual(launched?.payload, {
          initialMessage: {
            messageId: messageFromChat(entryId),
            text: "Hello",
          },
          modelSelection: { instanceId: "codex", model: "m" },
          projectId: "p-demo",
          threadId: one.id,
        });
        one.run("run-1", "running", messageFromChat(entryId));
        one.writes(messageFromChat(entryId), "run-1", "Hello");
        t3.sendTo(one.id, null, one.snapshot());
        t3.sendTo(one.id, one.says("a-1", "run-1", "Hi"));
        t3.sendTo(
          one.id,
          one.run("run-1", "completed", messageFromChat(entryId))
        );
        yield* waitFor("its end", () => statusIn(stock, "s_1") === "completed");
        assert.deepEqual(textsIn(stock, "s_1"), [
          "user: Hello",
          "assistant: Hi",
        ]);
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

const ask = (status: string) => ({
  questions: [
    {
      header: "Colour",
      id: "q",
      options: [
        { description: "Red", label: "Red" },
        { description: "Blue", label: "Blue" },
      ],
      question: "Which?",
    },
  ],
  requestId: "ask-1",
  status,
  type: "user_input_request",
});

test("a question can be answered on either side, and stop stops the run and holds what waits", async () => {
  await run(
    Effect.gen(function* asked() {
      const one = thread3("th-1");
      one.run("run-1", "waiting", "web:1");
      one.writes("web:1", "run-1", "Paint it");
      one.item("ask", "run-1", ask("waiting"));
      const stock = harness();
      const session = sessionOf(one.id);
      const t3 = yield* standIn({
        answer: answering([one], () => "run-1"),
        token: () => "good",
      });
      yield* Effect.gen(function* talking() {
        const cards = () => [...(stock.sessions.get(session)?.cards ?? [])];
        yield* waitFor("the card", () => cards().length === 1);
        const question_id = cards()[0]?.[0] ?? "";
        // What the console draws the card from.
        yield* waitFor("the card in the conversation", () =>
          [...(stock.sessions.get(session)?.entries.values() ?? [])].some(
            ({ details, function_id: called }) =>
              called === "harness::ask" &&
              JSON.stringify(details).includes("awaiting_answer")
          )
        );
        const turn_id = stock.sessions.get(session)?.turn?.id ?? "";
        const given = yield* call(answerCard, {
          answers: [{ choice: "Blue", header: "Colour" }],
          dismissed: false,
          question_id,
          session_id: session,
          turn_id,
        });
        assert.ok(given.delivered);
        assert.partialDeepStrictEqual(dispatched(t3).at(-1), {
          answers: { q: "Blue" },
          requestId: "ask-1",
          type: "runtime-request.respond",
        });
        // Answered in T3 it goes away in iii.
        t3.sendTo(one.id, one.item("ask", "run-1", ask("completed")));
        yield* waitFor("the card to go", () => cards()[0]?.[1] === "withdrawn");

        t3.sendTo(one.id, one.run("run-1", "running", "web:1"));
        const stopped = yield* call(cancelTurn, {
          session_id: session,
          turn_id,
        });
        assert.ok(stopped.cancelling);
        assert.partialDeepStrictEqual(dispatched(t3).at(-1), {
          holdQueue: true,
          runId: "run-1",
          type: "run.interrupt",
        });
        // Written before the stop, handed over after it: it is not sent on.
        const sentBefore = dispatched(t3).length;
        t3.sendTo(one.id, one.run("run-1", "interrupted", "web:1"));
        yield* waitFor(
          "the end",
          () => statusIn(stock, session) === "cancelled"
        );
        yield* stock.write(session, "waited", 1);
        yield* waitFor("the word about it", () =>
          textsIn(stock, session).some((text) => text.includes("was not sent"))
        );
        assert.equal(dispatched(t3).length, sentBefore);
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

test("nobody but the harness may speak for the person", async () => {
  await run(
    Effect.gen(function* refusing() {
      const stock = harness();
      const t3 = yield* standIn({
        answer: answering([], () => null),
        token: () => "good",
      });
      yield* Effect.gen(function* others() {
        yield* ready;
        const turn = { session_id: "s_1", turn_id: "t_1" };
        const message = {
          content: [{ text: "yes", type: "text" }],
          role: "user" as const,
          timestamp: 1,
        };
        const refusals = yield* Effect.all([
          Effect.flip(call(takeTurn, { ...turn, message, user_entry_id: "e" })),
          Effect.flip(
            call(steerTurn, { ...turn, message, user_entry_id: "e" })
          ),
          Effect.flip(call(cancelTurn, turn)),
          Effect.flip(
            call(answerCard, {
              ...turn,
              answers: [],
              dismissed: false,
              question_id: "q",
            })
          ),
        ]);
        assert.ok(refusals.every((one) => one instanceof NotFromHarness));
        assert.equal(dispatched(t3).length, 0);
      }).pipe(
        Effect.provide(worker(t3.url, stock, memoryState(), "somebody-else"))
      );
    })
  );
});

test("a copy leaves the list when its thread is old, and comes back when it is used", async () => {
  await run(
    Effect.gen(function* aging() {
      const one = thread3("th-old");
      one.run("run-1", "completed", "web:1");
      one.says("a-1", "run-1", "Done");
      const stock = harness();
      const session = sessionOf(one.id);
      const t3 = yield* standIn({
        answer: answering([one], () => null),
        token: () => "good",
      });
      const seen = (daysAgo: number) => ({
        kind: "thread.updated",
        location: "active",
        sequence: 60,
        thread: {
          ...listed(one, null),
          updatedAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
        },
      });
      const isThere = () => textsIn(stock, session).includes("assistant: Done");
      yield* Effect.gen(function* living() {
        yield* waitFor("the copy", isThere);
        t3.send(seen(30));
        yield* waitFor("it to leave", () => !stock.sessions.has(session));
        // What iii says of the deletion must not count as a person's.
        yield* call(chatDeleted, { output: { session_id: session } });
        t3.send(seen(0));
        yield* waitFor("it to come back", isThere);
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

test("a chat that could not be written for a moment is finished once iii is back", async () => {
  await run(
    Effect.gen(function* interrupted() {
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
        yield* waitFor(
          "the turn",
          () => statusIn(stock, session) === "running"
        );
        stock.away(true);
        // The last thing T3 says of it: nothing comes after that could wake the chat.
        t3.sendTo(one.id, one.says("a-1", "run-1", "Done"));
        t3.sendTo(one.id, one.run("run-1", "completed", "web:1"));
        yield* waitFor("a try in vain", () => stock.refused() > 0);
        stock.away(false);
        yield* waitFor(
          "its end",
          () => statusIn(stock, session) === "completed"
        );
        assert.deepEqual(textsIn(stock, session), [
          "user: Fix it",
          "assistant: Done",
        ]);
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});
