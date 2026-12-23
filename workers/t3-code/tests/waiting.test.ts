// Whatever T3 waits for is said in iii: on a card, or in a line that sends the person to T3 Code.
import assert from "node:assert/strict";

import { Effect } from "effect";
import type { Scope } from "effect";
import { call, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { memoryState } from "iii-effect/state";
import { test } from "vitest";

import { answerCard, chatDeleted } from "../src/chat/contracts.ts";
import { sessionOf } from "../src/chat/ids.ts";
import {
  answering,
  listed,
  ready,
  run,
  statusIn,
  textsIn,
  thread3,
  worker,
} from "./bench.ts";
import { harness } from "./harness.ts";
import { project, snapshot, standIn } from "./stand-in.ts";

const begun = (id: string, status = "completed") => {
  const one = thread3(id);
  one.run("run-1", status, "web:1");
  one.writes("web:1", "run-1", "Paint it");
  one.says("a-1", "run-1", "Done");
  return one;
};
type Begun = ReturnType<typeof begun>;

const asks = (more = {}) => ({
  questions: [
    {
      header: "Colour",
      id: "q",
      options: [{ label: "Red" }, { label: "Blue" }],
      question: "Which colour?",
    },
  ],
  requestId: "ask-1",
  status: "waiting",
  type: "user_input_request",
  ...more,
});

/** A row of T3's list whose thread waits for `request`. */
const waiting = (one: Begun, request: string | null, runId: string | null) => ({
  ...listed(one, runId),
  pendingRuntimeRequest:
    request === null ? null : { id: request, kind: "user_input" },
});
const below = (id: string, parentThreadId: string, request: string) => ({
  ...waiting(thread3(id), request, "run-1"),
  lineage: {
    parentThreadId,
    relationshipToParent: "subagent",
    rootThreadId: parentThreadId,
  },
});

interface Bench {
  readonly stock: ReturnType<typeof harness>;
  readonly state: ReturnType<typeof memoryState>;
  readonly said: (one: Begun, words: string) => number;
}

/** Runs the worker against a T3 with `threads` and the list `rows`. */
const against = (
  { stock, state }: Pick<Bench, "state" | "stock">,
  threads: readonly Begun[],
  rows: Parameters<typeof snapshot>[1],
  use: (
    t3: Effect.Success<ReturnType<typeof standIn>>
  ) => Effect.Effect<void, unknown, IIIWorker | Scope.Scope>
) =>
  Effect.gen(function* running() {
    const usual = answering(threads, () => null);
    const t3 = yield* standIn({
      answer: (asked) =>
        asked.tag === "orchestration.subscribeShell"
          ? { stream: [snapshot([project], [...rows])] }
          : usual(asked),
      token: () => "good",
    });
    yield* use(t3).pipe(Effect.provide(worker(t3.url, stock, state)));
  });

const bench = (): Bench => {
  const stock = harness();
  return {
    said: ({ id }, words) =>
      textsIn(stock, sessionOf(id)).filter((text) => text.includes(words))
        .length,
    state: memoryState(),
    stock,
  };
};
const BELOW = "A sub-agent waits";
const OWN = "The agent waits for you";

test("a deleted chat does not keep the others from saying what waits", async () => {
  await run(
    Effect.gen(function* deleted() {
      const made = bench();
      const gone = begun("th-1");
      // Its chat is gone, and nobody has said so yet.
      const lost = begun("th-2");
      const other = begun("th-3");
      yield* against(
        made,
        [gone, lost, other],
        [gone, lost, other].map((one) => waiting(one, null, null)),
        (t3) =>
          Effect.gen(function* living() {
            yield* waitFor("the chats", () =>
              [gone, lost, other].every((one) => made.said(one, "Done") === 1)
            );
            const session_id = sessionOf(gone.id);
            made.stock.sessions.delete(session_id);
            made.stock.sessions.delete(sessionOf(lost.id));
            yield* call(chatDeleted, { output: { session_id } });
            t3.send(
              snapshot(
                [project],
                [
                  ...[gone, lost, other].map((one) => waiting(one, null, null)),
                  ...[gone, lost, other].map((one) =>
                    below(`sub-${one.id}`, one.id, `ask-${one.id}`)
                  ),
                ]
              )
            );
            yield* waitFor("the word", () => made.said(other, BELOW) === 1);
            assert.ok(!made.stock.sessions.has(session_id));
          })
      );
    })
  );
});

test("after a restart it is said though T3 sends nothing more", async () => {
  await run(
    Effect.gen(function* restarted() {
      const made = bench();
      const threads = Array.from({ length: 12 }, (_, at) => begun(`th-${at}`));
      yield* against(
        made,
        threads,
        threads.flatMap((one, at) => [
          waiting(one, null, null),
          below(`sub-${at}`, one.id, `ask-${at}`),
        ]),
        () =>
          waitFor("a word in each", () =>
            threads.every((one) => made.said(one, BELOW) === 1)
          )
      );
    })
  );
});

test("a request of a kind this worker does not know is said as well", async () => {
  await run(
    Effect.gen(function* secret() {
      const made = bench();
      const one = begun("th-1", "running");
      one.item("secret", "run-1", {
        label: "A key",
        reason: "To sign in",
        secretStatus: "pending",
        type: "secret_request",
      });
      yield* against(made, [one], [waiting(one, "secret-1", "run-1")], () =>
        waitFor("the word", () => made.said(one, OWN) === 1)
      );
    })
  );
});

test("a question that outlives its run keeps its card while T3 waits for it", async () => {
  await run(
    Effect.gen(function* outliving() {
      const made = bench();
      const one = begun("th-1", "running");
      one.item("ask", "run-1", asks({ responseMode: "message" }));
      const cards = () => [
        ...(made.stock.sessions.get(sessionOf(one.id))?.cards.values() ?? []),
      ];
      yield* against(made, [one], [waiting(one, "ask-1", "run-1")], (t3) =>
        Effect.gen(function* living() {
          yield* waitFor("the card", () => cards().length === 1);
          t3.sendTo(one.id, one.run("run-1", "completed", "web:1"));
          yield* waitFor(
            "the end",
            () => statusIn(made.stock, sessionOf(one.id)) === "completed"
          );
          assert.deepEqual(cards(), ["open"]);
          one.item("ask", "run-1", asks({ status: "completed" }));
          t3.send({
            kind: "thread.updated",
            location: "active",
            sequence: 70,
            thread: waiting(one, null, null),
          });
          yield* waitFor("it to go", () => cards()[0] === "withdrawn");
          assert.equal(made.said(one, OWN), 0);
        })
      );
    })
  );
});

test("an answer that did not reach T3 is said", async () => {
  await run(
    Effect.gen(function* lost() {
      const { state, stock } = bench();
      const one = begun("th-1", "waiting");
      one.item("ask", "run-1", asks());
      const session_id = sessionOf(one.id);
      const usual = answering([one], () => "run-1");
      const t3 = yield* standIn({
        answer: (asked) =>
          asked.tag === "orchestration.dispatchCommand"
            ? { breaks: "socket" }
            : usual(asked),
        token: () => "good",
      });
      yield* Effect.gen(function* living() {
        yield* ready;
        const cards = () => [...(stock.sessions.get(session_id)?.cards ?? [])];
        yield* waitFor("the card", () => cards().length === 1);
        const given = yield* call(answerCard, {
          answers: [{ choice: "Blue", header: "Colour" }],
          dismissed: false,
          question_id: cards()[0]?.[0] ?? "",
          session_id,
          turn_id: stock.sessions.get(session_id)?.turn?.id ?? "",
        }).pipe(Effect.orElseSucceed(() => ({ delivered: false })));
        assert.equal(given.delivered, false);
        assert.ok(
          textsIn(stock, session_id).some((text) =>
            text.includes("Your answer may not have reached T3 Code")
          )
        );
      }).pipe(Effect.provide(worker(t3.url, stock, state)));
    })
  );
});
