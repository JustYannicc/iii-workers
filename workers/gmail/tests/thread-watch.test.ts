import assert from "node:assert/strict";

import { getAccount, request } from "connect/contracts";
import { asSent } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, implement, memoryState, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { settings } from "../src/settings.ts";
import { threadWatch } from "../src/thread-watch-contracts.ts";
import { threadWatching } from "../src/thread-watch.ts";
import { account, ok, refused } from "./harness.ts";

const begin = (watch_id = "w1", name = "work", thread_id = "t1") =>
  call(threadWatch.watch, {
    expires_at: new Date(3_600_000).toISOString(),
    thing: { account: name, thread_id },
    watch_id,
  });

const mailbox = (answer: (sent: Sent) => Answer, state = memoryState()) => {
  const told: (typeof threadWatch.onEvent.input.Type)[] = [];
  const sent: Sent[] = [];
  const reasons: (string | undefined)[] = [];
  const connect = serve(
    implement(getAccount, (input) =>
      Effect.succeed(account(input.account ?? "work"))
    ),
    implement(request, (given) =>
      Effect.sync(() => {
        reasons.push(given.instead_of_tools?.reason);
        const input = asSent(given);
        sent.push(input);
        return { account: input.account ?? "work", ...answer(input) };
      })
    )
  );
  const layer = threadWatching.layer.pipe(
    Layer.provide(
      settings.of({
        dueLimit: 1000,
        eventAccounts: [],
        eventAttempts: 5,
        keepFinishedDays: 30,
        maxAttachmentMegabytes: 10,
        maxBodyChars: 20_000,
        maxMessageMegabytes: 25,
        pollSeconds: 30,
        searchLimit: 20,
      })
    ),
    Layer.provideMerge(connect),
    Layer.provideMerge(
      testLayer({
        intercept: (made, proceed) => {
          if (made.functionId === threadWatch.onEvent.id) {
            told.push(
              Schema.decodeUnknownSync(threadWatch.onEvent.input)(made.payload)
            );
          }
          return proceed;
        },
        observed: () => true,
        observers: () => [{ "input.watch_id": { $in: ["w1", "w2", "w3"] } }],
        state,
      })
    ),
    Layer.provideMerge(TestClock.layer())
  );
  return {
    reasons,
    run: async <A, E>(body: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(body.pipe(Effect.provide(layer))),
    sent,
    told,
  };
};

const original = { id: "m1", labelIds: ["SENT"], snippet: "private" };
const initial = ({ path }: Sent) =>
  path.endsWith("/profile")
    ? ok({ historyId: "10" })
    : ok({ messages: [original] });

const change = (kind: "messagesAdded" | "messagesDeleted", id: string) =>
  ok({
    history: [{ id: "11", [kind]: [{ message: { id, threadId: "t1" } }] }],
    historyId: "12",
  });

test("restart keeps the baseline and reports only the new reply", async () => {
  const state = memoryState();
  const first = await mailbox(initial, state).run(begin());
  assert.deepEqual(first.snapshot, {
    account: "work",
    answer_id: null,
    gone_at: null,
    message_ids: ["m1"],
    thread_id: "t1",
  });
  const next = mailbox(({ path, query }) => {
    if (path.endsWith("/history")) {
      assert.equal(query?.startHistoryId, "10");
      return change("messagesAdded", "m2");
    }
    return ok({ messages: [original, { id: "m2", snippet: "private" }] });
  }, state);
  const answer = await next.run(begin());
  assert.deepEqual(
    answer.untold.map(({ kind }) => kind),
    ["answered"]
  );
  assert.equal(answer.snapshot.answer_id, "m2");
  assert.equal(JSON.stringify(answer).includes("private"), false);
});

test("own mail even in the inbox, drafts, spam and trash are silent", async () => {
  const state = memoryState();
  await mailbox(initial, state).run(begin());
  const ignored = [["SENT", "INBOX"], ["DRAFT"], ["SPAM"], ["TRASH"]];
  const next = mailbox(
    ({ path }) =>
      path.endsWith("/history")
        ? change("messagesAdded", "new0")
        : ok({
            messages: [
              original,
              ...ignored.map((labelIds, index) => ({
                id: `new${index}`,
                labelIds,
              })),
            ],
          }),
    state
  );
  const answer = await next.run(begin());
  assert.deepEqual(answer.untold, []);
  assert.equal(answer.snapshot.answer_id, null);
});

test("a failed look and a lost history cursor do not mean gone", async () => {
  const state = memoryState();
  await mailbox(initial, state).run(begin());
  const down = mailbox(() => refused(503, "unavailable"), state);
  const result = await down.run(Effect.result(begin()));
  assert.equal(result._tag, "Failure");
  const reset = mailbox(
    (input) =>
      input.path.endsWith("/history")
        ? refused(404, "expired")
        : initial(input),
    state
  );
  const goesOn = await reset.run(begin());
  assert.equal(goesOn.status, "active");
  const removed = mailbox(
    ({ path }) =>
      path.endsWith("/history")
        ? change("messagesDeleted", "m1")
        : refused(404, "deleted"),
    state
  );
  const end = await removed.run(begin());
  assert.equal(end.status, "completed");
  assert.deepEqual(
    end.untold.map(({ kind }) => kind),
    ["gone"]
  );
});

test("one history read per account and pass, only the matching thread answers", async () => {
  let started = false;
  const worker = mailbox((input) => {
    if (!started) {
      return initial(input);
    }
    if (input.path.endsWith("/history")) {
      return input.account === "work"
        ? change("messagesAdded", "m2")
        : ok({ history: [{ id: "11", labelsAdded: [] }], historyId: "12" });
    }
    return ok({ messages: [original, { id: "m2", labelIds: ["INBOX"] }] });
  });
  await worker.run(
    Effect.gen(function* watchThree() {
      yield* begin();
      yield* begin("w2", "work", "t2");
      yield* begin("w3", "home");
      started = true;
      yield* TestClock.adjust("30 seconds");
      yield* call(threadWatch.watchLook, {});
    })
  );
  // On an account whose agents use Google's tools, the API answers a watch for this reason alone.
  assert.deepEqual(new Set(worker.reasons), new Set(["watch"]));
  const reads = worker.sent.filter(({ path }) => path.endsWith("/history"));
  assert.deepEqual(
    new Set(reads.map(({ account: name }) => name)),
    new Set(["home", "work"])
  );
  assert.equal(reads.length, 2);
  assert.deepEqual(
    worker.told.map(({ watch_id, items }) => [
      watch_id,
      items.map(({ kind }) => kind),
    ]),
    [["w1", ["answered"]]]
  );
});

test("a long history is read on from where the page ended", async () => {
  const state = memoryState();
  await mailbox(initial, state).run(begin());
  const first = mailbox(
    () =>
      ok({
        history: [
          {
            id: "11",
            messagesAdded: [{ message: { id: "x1", threadId: "t2" } }],
          },
        ],
        historyId: "99",
        nextPageToken: "more",
      }),
    state
  );
  const quiet = await first.run(begin());
  assert.deepEqual(quiet.untold, []);
  const next = mailbox(({ path, query }) => {
    if (path.endsWith("/history")) {
      assert.equal(query?.startHistoryId, "11");
      return change("messagesAdded", "m2");
    }
    return ok({ messages: [original, { id: "m2", labelIds: ["INBOX"] }] });
  }, state);
  const answer = await next.run(begin());
  assert.equal(answer.snapshot.answer_id, "m2");
});
