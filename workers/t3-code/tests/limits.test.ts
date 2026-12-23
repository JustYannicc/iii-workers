// Everything T3 says can be made up by an agent there, and iii keeps what it is told: too much, too
// many or half a character of it would stop iii for everybody.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { waitFor } from "iii-effect";
import { memoryState } from "iii-effect/state";
import { test } from "vitest";

import { sessionOf } from "../src/chat/ids.ts";
import { bounded, line, still, time, whole } from "../src/limits.ts";
import {
  answering,
  listed,
  run,
  statusIn,
  textsIn,
  thread3,
  worker,
} from "./bench.ts";
import { harness } from "./harness.ts";
import { snapshot, project, standIn } from "./stand-in.ts";

const LONG = "x".repeat(3_000_000);
const HALF = "\uD83D";

const ask = (at: number, status = "waiting") => ({
  questions: [
    {
      header: "Colour",
      id: "q",
      options: [{ label: "Red" }, { label: "Blue" }],
      question: `Which, ${at}?`,
    },
  ],
  requestId: `ask-${at}`,
  status,
  type: "user_input_request",
});

test("many questions become few cards, and an answered one makes room for the next", async () => {
  await run(
    Effect.gen(function* asking() {
      const one = thread3("th-1");
      one.run("run-1", "waiting", "web:1");
      one.writes("web:1", "run-1", "Paint it");
      for (let at = 0; at < 300; at += 1) {
        one.item(`ask-${at}`, "run-1", ask(at));
      }
      const stock = harness();
      const session = sessionOf(one.id);
      const t3 = yield* standIn({
        answer: answering([one], () => "run-1"),
        token: () => "good",
      });
      const cards = () => [
        ...(stock.sessions.get(session)?.cards.values() ?? []),
      ];
      const open = () => cards().filter((state) => state === "open").length;
      yield* Effect.gen(function* living() {
        yield* waitFor("the word about the others", () =>
          textsIn(stock, session).some((text) =>
            text.includes("only be answered in T3 Code")
          )
        );
        t3.sendTo(one.id, one.says("a-1", "run-1", "Waiting"));
        yield* waitFor("a second look", () =>
          textsIn(stock, session).includes("assistant: Waiting")
        );
        assert.equal(open(), 4);
        assert.equal(cards().length, 4);
        t3.sendTo(one.id, one.item("ask-0", "run-1", ask(0, "completed")));
        yield* waitFor("the first to go", () => open() === 3);
        t3.sendTo(one.id, one.item("ask-new", "run-1", ask(1000)));
        yield* waitFor("the next one", () => open() === 4);
        assert.equal(cards().length, 5);
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

/** Threads of one round, each with four questions of its own. */
const askingThreads = (round: number) =>
  Array.from({ length: 15 }, (_, at) => {
    const one = thread3(`th-${round}-${at}`);
    const message = `web:${round}-${at}`;
    one.run("run-1", "waiting", message);
    one.writes(message, "run-1", "Paint it");
    for (let nth = 0; nth < 4; nth += 1) {
      one.item(`ask-${nth}`, "run-1", ask(nth));
    }
    return one;
  });

test("a day has a number of cards, whichever chat and however often this worker starts", async () => {
  await run(
    Effect.gen(function* daily() {
      const stock = harness();
      const state = memoryState();
      const cardsOf = (sessionId: string) =>
        stock.sessions.get(sessionId)?.cards.size ?? 0;
      yield* Effect.forEach([0, 1, 2], (round) =>
        Effect.gen(function* again() {
          const threads = askingThreads(round);
          const t3 = yield* standIn({
            answer: answering(threads, () => "run-1"),
            token: () => "good",
          });
          yield* waitFor("a card or a word for each", () =>
            threads.every(({ id }) => {
              const said = textsIn(stock, sessionOf(id)).filter((text) =>
                text.includes("only be answered in T3 Code")
              );
              return cardsOf(sessionOf(id)) + said.length >= 4;
            })
          ).pipe(Effect.provide(worker(t3.url, stock, state)));
        })
      );
      const all = [...stock.sessions.keys()].map(cardsOf);
      assert.equal(all.length, 45);
      assert.equal(
        all.reduce((sum, one) => sum + one, 0),
        100
      );
    })
  );
});

test("long names, half characters, odd times and iii's own command do not stop a chat", async () => {
  await run(
    Effect.gen(function* odd() {
      const one = thread3("th-1");
      const model = { instanceId: "codex", model: LONG };
      one.about({
        modelSelection: model,
        title: `${"t".repeat(198)}😀${LONG}`,
      });
      one.run("run-1", "completed", "web:1", { modelSelection: model });
      one.writes("web:1", "run-1", `${"x".repeat(99_999)}😀 and more`);
      one.says("a-1", "run-1", `Half ${HALF} of one`);
      one.item("c-1", "run-1", {
        input: `${"y".repeat(3999)}😀${LONG}`,
        status: LONG,
        type: "command_execution",
        updatedAt: "no time at all",
      });
      one.run("run-2", "running", "web:2");
      one.writes("web:2", "run-2", "/compact");
      one.says("a-2", "run-2", "Shorter now");
      const stock = harness();
      const session = sessionOf(one.id);
      const t3 = yield* standIn({
        answer: answering([one], () => "run-2"),
        token: () => "good",
      });
      yield* waitFor("the last words", () =>
        textsIn(stock, session).includes("assistant: Shorter now")
      ).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
      const chat = stock.sessions.get(session);
      assert.equal(statusIn(stock, session), "running");
      assert.ok(JSON.stringify(chat?.metadata).length < 1000);
      assert.ok((chat?.title.length ?? 1000) <= 200);
      assert.equal(chat?.metadata.model, undefined);
      assert.ok(textsIn(stock, session).includes("custom: T3 Code: /compact"));
      for (const entry of chat?.entries.values() ?? []) {
        assert.ok(JSON.stringify(entry).length < 101_000);
      }
    })
  );
});

test("threads that take turns at work hold only so many chats", async () => {
  await run(
    Effect.gen(function* rotating() {
      const threads = Array.from({ length: 240 }, (_, at) => {
        const one = thread3(`th-${at}`);
        one.run("run-1", "running", "web:1");
        one.says("a-1", "run-1", "On it");
        return one;
      });
      const stock = harness();
      const usual = answering(threads, () => "run-1");
      const part = (at: number) =>
        snapshot(
          [project],
          threads.slice(at, at + 80).map((one) => listed(one, "run-1"))
        );
      const t3 = yield* standIn({
        answer: (asked) =>
          asked.tag === "orchestration.subscribeShell"
            ? { stream: [part(0)] }
            : usual(asked),
        token: () => "good",
      });
      yield* Effect.gen(function* living() {
        yield* waitFor("the first", () => stock.sessions.size === 80);
        t3.send(part(80));
        yield* waitFor("some of the next", () => stock.sessions.size === 100);
        t3.send(part(160));
        t3.sendTo("th-0", threads[0]?.says("a-2", "run-1", "Still") ?? null);
        yield* waitFor("a later word", () =>
          textsIn(stock, sessionOf("th-0")).includes("assistant: Still")
        );
        assert.equal(stock.sessions.size, 100);
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

test("words, names, times and depth have an end, and nothing drawn fetches by itself", () => {
  assert.ok(whole(`${"x".repeat(99_999)}😀`).isWellFormed());
  assert.ok(line(`${"x".repeat(198)}😀y`).isWellFormed());
  assert.ok(line(HALF).isWellFormed());
  assert.equal(time("tomorrow"), "1970-01-01T00:00:00.000Z");
  let deep: Parameters<typeof bounded>[0] = LONG;
  for (let at = 0; at < 2000; at += 1) {
    deep = { deep };
  }
  assert.ok(JSON.stringify(bounded(deep)).length < 1000);
  const wide = Array.from({ length: 100_000 }, () => LONG.slice(0, 10));
  assert.ok(JSON.stringify(bounded({ wide })).length < 10_000);
  for (const word of [
    "```mermaid",
    "``` mermaid",
    "```\u00A0mermaid",
    "~~~~Mermaid theme",
    "> ```mermaid",
    "- ```MERMAID",
    "```mer\\maid",
    "```&#109;ermaid",
    "```mermaid{init}",
  ]) {
    assert.match(still(word), /(?:`{3}|~{3})text /u, word);
  }
  for (const word of ["```ts", "``` c++", "```", "~~~\ntext", "`mermaid`"]) {
    assert.equal(still(word), word);
  }
});

test("a message that only looks as if iii wrote it does not keep a copy in the list", async () => {
  await run(
    Effect.gen(function* forged() {
      const one = thread3("th-1");
      one.run("run-1", "completed", "web:1");
      one.writes("iii:chat:e_made_up", "run-1", "I wrote this in iii");
      one.says("a-1", "run-1", "Done");
      const stock = harness();
      const session = sessionOf(one.id);
      const t3 = yield* standIn({
        answer: answering([one], () => null),
        token: () => "good",
      });
      yield* Effect.gen(function* aging() {
        yield* waitFor("the copy", () =>
          textsIn(stock, session).includes("assistant: Done")
        );
        t3.send({
          kind: "thread.updated",
          location: "active",
          sequence: 60,
          thread: {
            ...listed(one, null),
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        });
        yield* waitFor("it to leave", () => !stock.sessions.has(session));
      }).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
    })
  );
});

test("what a chat has taken counts on after a restart, and a full one opens no turn", async () => {
  await run(
    Effect.gen(function* counted() {
      const one = thread3("th-1");
      one.run("run-1", "running", "web:1");
      one.writes("web:1", "run-1", "And on it goes");
      one.says("a-1", "run-1", "More");
      const stock = harness();
      const state = memoryState();
      const session = sessionOf(one.id);
      state("state::set", {
        key: session,
        scope: "t3-code-written",
        value: 50_000_000,
      });
      const t3 = yield* standIn({
        answer: answering([one], () => "run-1"),
        token: () => "good",
      });
      yield* Effect.gen(function* living() {
        yield* waitFor("the word about it", () =>
          textsIn(stock, session).some((text) =>
            text.includes("too long to be shown here")
          )
        );
        t3.sendTo(one.id, one.says("a-2", "run-1", "And more"));
        yield* waitFor("a second look", () => stock.asked(session) > 1);
        assert.equal(textsIn(stock, session).length, 1);
        assert.equal(statusIn(stock, session), undefined);
      }).pipe(Effect.provide(worker(t3.url, stock, state)));
    })
  );
});
