import assert from "node:assert/strict";

import { Effect, Layer, Result, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, CallFailed, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { memoryState } from "iii-effect/state";
import { notify, NowhereToTell } from "notify/contracts";
import { test } from "vitest";

import {
  answer,
  ask,
  get,
  list,
  raised,
  refresh,
  settled,
  take,
} from "../src/contracts.ts";
import { handlers } from "../src/functions.ts";
import { needsYouList } from "../src/stock-contracts.ts";
import type { NeedYouItem } from "../src/stock-contracts.ts";

const swapped = Schema.decodeUnknownSync(
  Schema.Struct({ swapped: Schema.Boolean })
);
const request = {
  requestId: "draft",
  title: "Which draft should I keep?",
  choices: ["First", "Last"],
};
const reply = (id: string, choice = "First") => ({
  id,
  replies: [{ choices: [choice] }],
});
const reconcile = call(
  refresh,
  {},
  { metadata: { __test_observer: "inbox-needs-you" } }
);
const browser = "browser:console";

const world = (items: readonly NeedYouItem[] = []) => {
  const state = memoryState();
  const events: unknown[] = [];
  const notices: string[] = [];
  const mode = { nowhere: false, lost: false, missed: false };
  const standins = serve(
    implement(needsYouList, () => Effect.succeed({ items, revision: 0 })),
    implement(notify, ({ title }) => {
      if (mode.nowhere) {
        return Effect.fail(new NowhereToTell({ reason: "No chat" }));
      }
      notices.push(title);
      return Effect.succeed({ chat: "own", message: "one" });
    })
  );
  const run = async <A, E>(
    worker: string,
    program: Effect.Effect<A, E, IIIWorker>
  ) =>
    await Effect.runPromise(
      program.pipe(
        Effect.provide(
          Layer.merge(handlers, standins).pipe(
            Layer.provideMerge(
              testLayer({
                name: "inbox",
                caller: { worker },
                state: (id, payload) => {
                  const result = state(
                    id.replace(/^inbox::state::/u, "state::"),
                    payload
                  );
                  if (
                    id === "inbox::state::compare-and-set" &&
                    result !== undefined
                  ) {
                    return {
                      value: { ...swapped(result.value), durable: true },
                    };
                  }
                  return result;
                },
                intercept: ({ functionId, payload, dispatch }, proceed) => {
                  if (functionId === raised.id || functionId === settled.id) {
                    if (mode.missed) {
                      return Effect.fail(
                        new CallFailed({
                          functionId,
                          code: "function_not_found",
                          message: "Disconnected",
                        })
                      );
                    }
                    events.push({ functionId, payload, dispatch });
                  }
                  if (functionId === notify.id && mode.lost) {
                    return proceed.pipe(
                      Effect.andThen(
                        Effect.fail(
                          new CallFailed({
                            functionId,
                            code: "TIMEOUT",
                            message: "Lost",
                          })
                        )
                      )
                    );
                  }
                  return proceed;
                },
              })
            ),
            Layer.provideMerge(TestClock.layer())
          )
        )
      )
    );
  return { events, mode, notices, run };
};

test("a request id belongs to one asker and immutable question, even after a restart", async () => {
  const { run, notices } = world();
  const item = await run("drafts", call(ask, request));
  assert.deepEqual(await run("drafts", call(ask, request)), item);
  assert.equal(item.asker, "drafts");
  assert.equal(notices.length, 1);
  const changed = await run(
    "drafts",
    Effect.flip(call(ask, { ...request, title: "New" }))
  );
  assert.match(changed.message, /conflict/u);
  const another = await run("other", call(ask, request));
  assert.notEqual(another.id, item.id);
  const visible = await run(browser, call(list, {}));
  assert.equal(visible.items.length, 2);
});

test("two answers race, only the asker can claim the one saved result, once", async () => {
  const { run, events } = world();
  const { id } = await run("drafts", call(ask, request));
  const attempts = await Promise.all(
    ["First", "Last"].map(
      async (choice) =>
        await run(browser, Effect.result(call(answer, reply(id, choice))))
    )
  );
  assert.equal(attempts.filter(Result.isSuccess).length, 1);
  const result = await run("drafts", call(get, { id }));
  assert.equal(result.status, "answered");
  assert.deepEqual(attempts.find(Result.isSuccess)?.success, result);
  const visible = await run(browser, call(list, {}));
  assert.equal(visible.items.length, 0);
  const history = await run(browser, call(list, { includeClosed: true }));
  assert.deepEqual(history.items, [result]);
  const closed = await run(browser, Effect.flip(call(answer, reply(id))));
  assert.match(closed.message, /closed/u);
  const other = await run("other", Effect.flip(call(take, { id })));
  assert.match(other.message, /external/u);
  const claims = await Promise.all(
    [1, 2].map(
      async () => await run("drafts", Effect.result(call(take, { id })))
    )
  );
  assert.equal(claims.filter(Result.isSuccess).length, 1);
  assert.deepEqual(claims.find(Result.isSuccess)?.success, result);
  assert.deepEqual(await run("drafts", call(ask, request)), result);
  assert.deepEqual(
    events,
    [raised, settled].map(({ id: functionId }) => ({
      dispatch: "remote",
      functionId,
      payload: { id, event_id: `${functionId}/${id}` },
    }))
  );
});

test("invalid replies and non-page callers leave the question open", async () => {
  const { run } = world();
  const { id } = await run("drafts", call(ask, request));
  await Promise.all(
    ["harness", "mcp-apps", "mcp-server", "drafts", "iii-cli:call", ""].map(
      async (worker) => {
        const refused = await run(worker, Effect.flip(call(answer, reply(id))));
        assert.match(refused.message, /refused|Denied/u);
      }
    )
  );
  await Promise.all(
    [
      [],
      [{ choices: ["Both"] }],
      [{ choices: ["First", "Last"] }],
      [{ choices: ["Last"], text: "First" }],
    ].map(async (replies) => {
      const invalid = await run(
        browser,
        Effect.flip(call(answer, { id, replies }))
      );
      assert.match(invalid.message, /invalid/u);
    })
  );
  const current = await run(browser, call(get, { id }));
  assert.equal(current.status, "open");
});

test("deadlines close at the boundary without waiting for the next sweep", async () => {
  const { run, events } = world();
  await run(
    browser,
    Effect.gen(function* deadline() {
      const { id } = yield* call(ask, { ...request, expiresAt: 1000 });
      yield* TestClock.adjust("1 second");
      assert.equal((yield* call(list, {})).items.length, 0);
      assert.match(
        (yield* Effect.flip(call(answer, reply(id)))).message,
        /expired/u
      );
      assert.equal((yield* call(get, { id })).status, "expired");
      yield* call(ask, { ...request, requestId: "second", expiresAt: 2000 });
      yield* TestClock.adjust("1 second");
      yield* reconcile;
      yield* reconcile;
      assert.deepEqual(
        (yield* call(list, { includeClosed: true })).items.map(
          (item) => item.status
        ),
        ["expired", "expired"]
      );
    })
  );
  assert.equal(events.length, 4);
});

test("a missing destination recovers, an uncertain send never repeats, free text survives", async () => {
  const { run, notices, mode, events } = world();
  mode.missed = true;
  mode.nowhere = true;
  const { id } = await run(
    "drafts",
    call(ask, { title: "Why?", requestId: "why" })
  );
  assert.equal(events.length, 0);
  mode.missed = false;
  await run(browser, reconcile);
  assert.equal(events.length, 1);
  assert.equal(notices.length, 0);
  mode.nowhere = false;
  mode.lost = true;
  await run(browser, reconcile);
  await run(browser, reconcile);
  assert.equal(notices.length, 1);
  const text = (value: string) =>
    call(answer, { id, replies: [{ choices: [], text: value }] });
  const bad = await run(browser, Effect.flip(text("  ")));
  assert.match(bad.message, /invalid/u);
  await run(browser, text("Keep both"));
  const saved = await run("drafts", call(take, { id }));
  assert.equal(saved.replies?.[0]?.text, "Keep both");
});

test("a harness change prompts one notification without copying a session into automation history", async () => {
  const { run, events, notices } = world([
    {
      id: "ny_q_1_s.t",
      kind: "trust",
      session_id: "s",
      root_session_id: "s",
      ref: { question_id: "t" },
      since_ms: 1,
      harness: "iii",
      summary: "Open the conversation",
    },
  ]);
  await run("harness", call(refresh, {}));
  assert.equal(notices.length, 0);
  await Promise.all([run("harness", reconcile), run("harness", reconcile)]);
  assert.equal(notices.length, 1);
  assert.equal(events.length, 0);
  const result = await run(browser, call(list, { includeClosed: true }));
  assert.deepEqual(
    result.items.map((item) => item.kind),
    ["external"]
  );
  const failed = await run(
    browser,
    Effect.flip(call(answer, reply("ny_q_1_s.t")))
  );
  assert.match(failed.message, /invalid/u);
});
