// Threads that threads in T3 start: which chats say so, and which do not.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { waitFor } from "iii-effect";
import { memoryState } from "iii-effect/state";
import { test } from "vitest";

import { sessionOf } from "../src/chat/ids.ts";
import { answering, listed, run, textsIn, thread3, worker } from "./bench.ts";
import { harness } from "./harness.ts";
import { project, snapshot, standIn } from "./stand-in.ts";

/** A thread at work whose first message is by the agent of `by`, or by a person. */
const begun = (id: string, by?: string) => {
  const one = thread3(id);
  one.about({
    lineage: { parentThreadId: null, relationshipToParent: null },
    title: id,
  });
  one.run("run-1", "completed", "m-1");
  one.writes(
    "m-1",
    "run-1",
    "Go on",
    by === undefined ? {} : { createdBy: "agent", senderThreadId: by }
  );
  one.says("a-1", "run-1", "Done");
  return one;
};

const NOTE = "The first of them was started from iii.";

test("a line of threads that goes back to iii is marked, each with the one before it", async () => {
  await run(
    Effect.gen(function* lining() {
      const stock = harness();
      const state = memoryState();
      const first = begun("iii:first");
      const second = begun("mcp:second", first.id);
      const titleIn = ({ id }: { readonly id: string }) =>
        stock.sessions.get(sessionOf(id))?.title;
      const notesIn = ({ id }: { readonly id: string }) =>
        textsIn(stock, sessionOf(id)).filter((text) => text.includes(NOTE));
      const until = (threads: readonly ReturnType<typeof begun>[]) =>
        Effect.gen(function* showing() {
          const t3 = yield* standIn({
            answer: answering(threads, () => null),
            token: () => "good",
          });
          yield* waitFor("every chat", () =>
            threads.every(
              (one) =>
                textsIn(stock, sessionOf(one.id)).includes("assistant: Done") &&
                (one === first || notesIn(one).length > 0)
            )
          ).pipe(Effect.provide(worker(t3.url, stock, state)));
        });
      yield* until([first, second]);
      assert.equal(titleIn(first), "iii:first");
      assert.deepEqual(notesIn(first), []);
      assert.equal(titleIn(second), "↳ mcp:second");
      assert.ok(
        notesIn(second).join(",").includes("the thread “First thread”")
      );

      // After a restart, and with a first message T3 no longer sends.
      const late = thread3("mcp:second");
      late.about({ title: "mcp:second" });
      late.run("run-9", "completed", "m-9");
      late.says("a-9", "run-9", "Done");
      const third = begun("mcp:third", second.id);
      const copy = thread3("mcp:copy");
      copy.about({
        createdBy: "agent",
        lineage: { parentThreadId: third.id, relationshipToParent: "fork" },
        title: "mcp:copy",
      });
      copy.run("run-1", "completed", "m-1");
      copy.says("a-1", "run-1", "Done");
      // Without a first message only T3's word about the thread tells.
      const silent = thread3("mcp:silent");
      silent.about({
        launchedFrom: { threadId: copy.id },
        title: "mcp:silent",
      });
      silent.run("run-1", "completed", "m-1");
      silent.says("a-1", "run-1", "Done");
      yield* until([late, third]);
      yield* until([late, third, copy]);
      assert.equal(titleIn(late), "↳ mcp:second");
      assert.equal(notesIn(late).length, 1);
      assert.equal(titleIn(third), "↳ mcp:third");
      assert.ok(notesIn(third).join(",").includes("the thread “First thread”"));
      assert.equal(titleIn(copy), "↳ mcp:copy");
      // The one before it is known although its chat has left the list.
      yield* until([silent]);
      assert.equal(titleIn(silent), "↳ mcp:silent");
    })
  );
});

test("a thread that a sub-agent starts belongs to the line of the thread it works in", async () => {
  await run(
    Effect.gen(function* nesting() {
      const stock = harness();
      const first = begun("iii:first");
      const below = (id: string, parentThreadId: string) => ({
        ...listed(begun(id), "run-1"),
        lineage: {
          parentThreadId,
          relationshipToParent: "subagent",
          rootThreadId: first.id,
        },
      });
      const second = begun("mcp:second", "sub:2");
      const lost = begun("mcp:lost", "sub:3");
      const usual = answering([first, second, lost], () => null);
      const t3 = yield* standIn({
        answer: (asked) =>
          asked.tag === "orchestration.subscribeShell"
            ? {
                stream: [
                  snapshot(
                    [project],
                    [
                      listed(first, null),
                      below("sub:1", first.id),
                      below("sub:2", "sub:1"),
                      // Two that name each other.
                      below("sub:3", "sub:4"),
                      below("sub:4", "sub:3"),
                      listed(second, null),
                      listed(lost, null),
                    ]
                  ),
                ],
              }
            : usual(asked),
        token: () => "good",
      });
      yield* waitFor(
        "both chats and the note",
        () =>
          textsIn(stock, sessionOf(lost.id)).includes("assistant: Done") &&
          textsIn(stock, sessionOf(second.id)).some((text) =>
            text.includes(NOTE)
          )
      ).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
      const titleIn = (id: string) => stock.sessions.get(sessionOf(id))?.title;
      assert.equal(titleIn(second.id), "↳ mcp:second");
      assert.equal(titleIn(lost.id), "mcp:lost");
    })
  );
});

test("threads of T3's own, and what a person does there, are not marked", async () => {
  await run(
    Effect.gen(function* others() {
      const stock = harness();
      const own = begun("web:own");
      const below = begun("mcp:below", own.id);
      const persons = begun("web:persons");
      persons.about({
        createdBy: "user",
        lineage: { parentThreadId: "iii:x", relationshipToParent: "fork" },
      });
      // A person began it, and an agent wrote in it later.
      const later = begun("web:later");
      later.run("run-2", "completed", "m-2");
      later.writes("m-2", "run-2", "From another thread", {
        createdBy: "agent",
        senderThreadId: "iii:x",
      });
      const elsewhere = begun("mcp:elsewhere");
      elsewhere.about({
        launchedFrom: { environmentId: "other", threadId: "iii:x" },
      });
      const itself = begun("mcp:itself", "mcp:itself");
      const threads = [own, below, persons, later, elsewhere, itself];
      const t3 = yield* standIn({
        answer: answering(threads, () => null),
        token: () => "good",
      });
      yield* waitFor("every chat", () =>
        threads.every(({ id }) =>
          textsIn(stock, sessionOf(id)).includes("assistant: Done")
        )
      ).pipe(Effect.provide(worker(t3.url, stock, memoryState())));
      for (const { id } of threads) {
        assert.equal(stock.sessions.get(sessionOf(id))?.title, id);
      }
    })
  );
});
