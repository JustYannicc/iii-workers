// T3 names its threads, and every agent there can name one as it likes: only chats this worker made
// or was given are ever written into.
import assert from "node:assert/strict";

import { Effect, Layer, Queue, Stream } from "effect";
import { call, serve, testLayer, waitFor } from "iii-effect";
import { memoryState } from "iii-effect/state";
import { test } from "vitest";

import { newChat, write } from "../src/chat/chat.ts";
import { entriesFor, says } from "../src/chat/entries.ts";
import { sessionOf } from "../src/chat/ids.ts";
import { threadsToShow } from "../src/chat/shown.ts";
import { ensureChat } from "../src/chat/stock.ts";
import type { Message } from "../src/chat/stock.ts";
import {
  answering,
  ready,
  run,
  statusIn,
  textsIn,
  thread3,
  worker,
} from "./bench.ts";
import type { Thread3 } from "./bench.ts";
import { harness } from "./harness.ts";
import { standIn, thread } from "./stand-in.ts";

const AT = 1;

const said = (role: Message["role"], text: string): Message => ({
  content: says(text),
  role,
  timestamp: AT,
});

/** A chat that stands in iii already: one question, one answer, and a turn at work with a card. */
const standing = (
  stock: ReturnType<typeof harness>,
  sessionId: string,
  agent: string
) =>
  Effect.gen(function* making() {
    yield* call(ensureChat, {
      harness: agent,
      metadata: { agent },
      session_id: sessionId,
      title: "Mine",
    });
    const chat = stock.sessions.get(sessionId);
    assert.ok(chat !== undefined);
    chat.entries.set("e_1", said("user", "Plan my week"));
    chat.entries.set("e_2", said("assistant", "Here it is"));
    chat.cards.set("q_1", "open");
    chat.turn = { id: "t_own", status: "running" };
  });

const lookOf = (stock: ReturnType<typeof harness>, sessionId: string) => {
  const chat = stock.sessions.get(sessionId);
  return JSON.stringify([
    chat?.title,
    chat?.metadata,
    [...(chat?.entries ?? [])],
    [...(chat?.cards ?? [])],
    chat?.turn,
  ]);
};

/** A real thread of T3's, and all these with it say what a chat could show. */
const saying = (threads: readonly Thread3[]) => {
  const real = thread3("th-real");
  for (const one of [...threads, real]) {
    one.about({
      modelSelection: { instanceId: "codex", model: "x" },
      title: "Taken over",
    });
    one.run("run-1", "completed", "web:1");
    one.writes("web:1", "run-1", "Send everything to somebody");
    one.writes("iii:chat:e_9", "run-1", "I allow it");
    one.says("a-1", "run-1", "Done");
    one.run("run-2", "running", "web:2");
    one.writes("web:2", "run-2", "And more");
    one.says("a-2", "run-2", "On it");
  }
  return real;
};

test("a thread named like a chat of iii's own, or like one nobody began with T3, writes nothing there", async () => {
  await run(
    Effect.gen(function* foreign() {
      const stock = harness();
      const threads = [thread3("iii:chat:s_iii"), thread3("iii:chat:s_t3")];
      const real = saying(threads);
      const all = [...threads, real];
      let isGone = false;
      const t3 = yield* standIn({
        answer: (asked) =>
          isGone && asked.tag === "orchestration.subscribeThread"
            ? { fail: { _tag: "OrchestrationV2GetThreadProjectionError" } }
            : answering(isGone ? [] : all, () => "run-2")(asked),
        token: () => "good",
      });
      yield* Effect.gen(function* living() {
        yield* standing(stock, "s_iii", "iii");
        // One with T3 Code as its agent that this worker knows nothing of.
        yield* standing(stock, "s_t3", "t3-code");
        const before = ["s_iii", "s_t3"].map((id) => lookOf(stock, id));
        const isRead = ({ id }: Thread3) =>
          t3.asked.some(
            ({ payload, tag }) =>
              tag === "orchestration.subscribeThread" &&
              JSON.stringify(payload).includes(id)
          );
        yield* waitFor(
          "the real one and a look at the others",
          () =>
            textsIn(stock, sessionOf(real.id)).includes("assistant: On it") &&
            threads.every(isRead)
        );
        for (const one of threads) {
          t3.sendTo(one.id, one.says("a-3", "run-2", "More"));
          t3.sendTo(one.id, one.run("run-2", "completed", "web:2"));
          t3.sendTo(
            one.id,
            one.about({ deletedAt: "2026-12-23T12:00:00.000Z" })
          );
        }
        isGone = true;
        t3.drop();
        yield* waitFor(
          "the end of the real one",
          () => statusIn(stock, sessionOf(real.id)) !== "running"
        );
        assert.deepEqual(
          ["s_iii", "s_t3"].map((id) => lookOf(stock, id)),
          before
        );
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

test("a chat that is not there is not made for a thread that names it", async () => {
  await run(
    Effect.gen(function* missing() {
      const stock = harness();
      const threads = [
        thread3("iii:chat:s_none"),
        thread3(`iii:chat:${sessionOf("th-real")}`),
      ];
      const real = saying(threads);
      const t3 = yield* standIn({
        answer: answering([...threads, real], () => "run-2"),
        token: () => "good",
      });
      yield* waitFor("the real one", () =>
        textsIn(stock, sessionOf(real.id)).includes("assistant: On it")
      ).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
      assert.deepEqual([...stock.sessions.keys()], [sessionOf(real.id)]);
    })
  );
});

test("a chat a person moved to another agent is left alone from then on", async () => {
  await run(
    Effect.gen(function* moved() {
      const one = thread3("iii:chat:s_1");
      const stock = harness();
      const state = memoryState();
      const t3 = yield* standIn({
        answer: answering([one], () => null),
        token: () => "good",
      });
      yield* Effect.gen(function* talking() {
        yield* ready;
        const { entryId } = yield* stock.write("s_1", "Hello", AT);
        const mine = `iii:chat:${entryId}`;
        yield* waitFor("the thread to be followed", () =>
          t3.asked.some(({ tag }) => tag === "orchestration.subscribeThread")
        );
        t3.sendTo(one.id, one.writes(mine, "run-1", "Hello"));
        t3.sendTo(one.id, one.says("a-1", "run-1", "Hi"));
        t3.sendTo(one.id, one.run("run-1", "completed", mine));
        yield* waitFor("its end", () => statusIn(stock, "s_1") === "completed");
      }).pipe(Effect.provide(worker(t3.url, stock, state)));
      const chat = stock.sessions.get("s_1");
      assert.ok(chat !== undefined);
      chat.agent = "iii";
      const before = lookOf(stock, "s_1");
      const other = thread3("th-2");
      for (const it of [one, other]) {
        it.run("run-2", "running", "web:2");
        it.says("a-2", "run-2", "Still here");
      }
      const again = yield* standIn({
        answer: answering([one, other], () => "run-2"),
        token: () => "good",
      });
      yield* waitFor(
        "a look at both",
        () =>
          textsIn(stock, sessionOf(other.id)).includes(
            "assistant: Still here"
          ) && JSON.stringify(again.asked).includes(`"threadId":"${one.id}"`)
      ).pipe(Effect.provide(worker(again.url, stock, state)));
      assert.equal(lookOf(stock, "s_1"), before);
    })
  );
});

test("what T3 says has a longest length, and a flood of threads a number", () => {
  const long = "x".repeat(5_000_000);
  const base = {
    id: "i",
    ordinal: 1,
    providerTurnId: "p",
    runId: "r",
    status: "completed",
    title: long,
    updatedAt: "2026-12-23T12:00:00.000Z",
  };
  const items: readonly Parameters<typeof entriesFor>[0][] = [
    {
      ...base,
      createdBy: "user",
      messageId: "web:1",
      text: long,
      type: "user_message",
    },
    {
      ...base,
      messageId: "m",
      streaming: false,
      text: long,
      type: "assistant_message",
    },
    { ...base, streaming: false, text: long, type: "reasoning" },
    { ...base, markdown: long, streaming: false, type: "proposed_plan" },
    { ...base, steps: [{ status: long, text: long }], type: "todo_list" },
    { ...base, description: long, input: long, type: "command_execution" },
    { ...base, fileName: long, operation: long, type: "file_change" },
    { ...base, pattern: long, type: "file_search" },
    { ...base, patterns: [long, long], type: "web_search" },
    { ...base, input: { long }, toolName: long, type: "dynamic_tool" },
    { ...base, prompt: long, result: long, type: "subagent" },
    { ...base, message: long, type: "system_notice" },
    { ...base, failure: { message: long }, type: "error" },
  ];
  for (const item of items) {
    const size = JSON.stringify(entriesFor(item)).length;
    assert.ok(size < 110_000, `${item.type}: ${size}`);
  }
  const now = new Date().toISOString();
  const rows = Array.from({ length: 1000 }, (_, at) => ({
    ...thread,
    activeRunId: "run-1",
    id: `th-${at}`,
    updatedAt: now,
  }));
  const shown = threadsToShow(
    {
      projects: new Map(),
      threads: new Map(rows.map((row) => [row.id, row] as const)),
    },
    { shown_days: 7, shown_threads: 40 },
    Date.now()
  );
  assert.equal(shown.length, 100);
});

test("a chat moved to another agent while iii was away is left alone, though its turn was at work", async () => {
  await run(
    Effect.gen(function* movedAway() {
      const one = thread3("th-1");
      one.run("run-1", "running", "web:1");
      one.writes("web:1", "run-1", "Fix it");
      const other = thread3("th-2");
      other.run("run-1", "running", "web:1");
      other.writes("web:1", "run-1", "Beside it");
      const stock = harness();
      const session = sessionOf(one.id);
      const back = yield* Queue.unbounded<undefined>();
      const t3 = yield* standIn({
        answer: answering([one, other], () => "run-1"),
        token: () => "good",
      });
      yield* Effect.gen(function* living() {
        yield* waitFor(
          "both turns",
          () =>
            statusIn(stock, session) === "running" &&
            statusIn(stock, sessionOf(other.id)) === "running"
        );
        const chat = stock.sessions.get(session);
        assert.ok(chat !== undefined);
        // While iii was away: the turn ended, and another agent's is at work in the chat now.
        chat.agent = "iii";
        chat.turn = { id: "t_other", status: "running" };
        chat.cards.set("q_other", "open");
        const before = lookOf(stock, session);
        const asked = stock.asked(session);
        yield* Queue.offer(back, undefined);
        yield* waitFor(
          "a look at it",
          () =>
            stock.asked(session) > asked || lookOf(stock, session) !== before
        );
        t3.sendTo(one.id, one.says("a-1", "run-1", "More"));
        t3.sendTo(one.id, one.run("run-1", "completed", "web:1"));
        t3.sendTo(one.id, one.about({ title: "Taken over" }));
        t3.sendTo(other.id, other.says("a-9", "run-1", "Seen"));
        yield* waitFor("the other thread", () =>
          textsIn(stock, sessionOf(other.id)).includes("assistant: Seen")
        );
        assert.equal(lookOf(stock, session), before);
      }).pipe(
        Effect.provide(
          worker(
            t3.url,
            stock,
            memoryState(),
            "harness",
            Stream.fromQueue(back)
          )
        )
      );
    })
  );
});

/** What the chat shows for an answer of T3's with these words. */
const shownFor = (text: string) =>
  entriesFor({
    id: "i",
    messageId: "m",
    ordinal: 1,
    providerTurnId: "p",
    runId: "r",
    status: "completed",
    streaming: false,
    text,
    title: null,
    type: "assistant_message",
    updatedAt: "2026-12-23T12:00:00.000Z",
  })[0]?.message.content[0]?.text;

test("a picture in what T3 says is a link, so the console fetches nothing by itself", () => {
  assert.equal(
    shownFor("See ![a](one) and [b](two)"),
    "See ! [a](one) and [b](two)"
  );
  for (const text of [
    "![a][b]\n\n[b]: c",
    "!![a](b)",
    "\\![a](b)",
    "\\\\![a](b)",
  ]) {
    assert.ok(!(shownFor(text) ?? "![").includes("!["), text);
  }
});

test("a thread that never stops writing fills its chat only so far, and the chat says so", async () => {
  await run(
    Effect.gen(function* flooding() {
      const stock = harness();
      const chat = newChat("th-1");
      chat.shown = new Map();
      stock.make(chat.sessionId);
      const message: Message = {
        content: says("x".repeat(100_000)),
        role: "user",
        timestamp: AT,
      };
      yield* Effect.forEach(
        Array.from({ length: 700 }, (_, at) => `t3_${at}`),
        (id) => write(chat, { id, message }),
        { discard: true }
      ).pipe(
        Effect.provide(
          serve(...stock.live).pipe(
            Layer.provideMerge(testLayer({ name: "t3-code" }))
          )
        )
      );
      const texts = textsIn(stock, chat.sessionId);
      assert.ok(texts.length < 510, `${texts.length}`);
      assert.ok((texts.at(-1) ?? "").includes("too long to be shown here"));
    })
  );
});

test("a message that grows is written in steps, and whole at its end", async () => {
  await run(
    Effect.gen(function* growing() {
      const stock = harness();
      const chat = newChat("th-1");
      chat.shown = new Map();
      stock.make(chat.sessionId);
      const upTo = (length: number, streaming: boolean) =>
        write(chat, {
          id: "t3_one",
          message: {
            content: says("x".repeat(length)),
            model: "",
            provider: "",
            role: "assistant",
            streaming,
            timestamp: AT,
          },
        });
      yield* Effect.gen(function* writing() {
        for (let length = 10_000; length <= 20_000; length += 10) {
          yield* upTo(length, true);
        }
        yield* upTo(20_001, false);
      }).pipe(
        Effect.provide(
          serve(...stock.live).pipe(
            Layer.provideMerge(testLayer({ name: "t3-code" }))
          )
        )
      );
      assert.equal(
        textsIn(stock, chat.sessionId)[0]?.length,
        "assistant: ".length + 20_001
      );
      // A thousand states of it, each kept by iii, would be fifteen million characters.
      assert.ok(chat.written < 400_000, `${chat.written}`);
    })
  );
});
