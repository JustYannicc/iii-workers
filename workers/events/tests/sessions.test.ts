// Sessions as iii-effect writes them, followed with events::session: a real session on a test
// layer, its wide events delivered to the recorder as the engine would deliver them.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, Schema } from "effect";
import {
  call,
  defineFunction,
  defineSession,
  implement,
  serve,
  testLayer,
} from "iii-effect";

import { search, session } from "../src/contracts.ts";
import { onLog, Recorder } from "../src/recorder.ts";
import { logRecord, NOON, runOn, temporaryFile, workerOn } from "./harness.ts";

const chat = defineSession({ idle: "30 minutes", name: "chat" });

const turn = defineFunction({
  description: "One turn of a chat; `after` says what happens to its session.",
  id: "probe-chat::turn",
  input: Schema.Struct({
    key: Schema.String,
    text: Schema.String,
    after: Schema.Literals(["stay", "close", "close-and-go-on"]),
  }),
  output: Schema.Struct({}),
});

const turnLive = implement(turn, ({ after, key, text }) =>
  Effect.gen(function* turnHandler() {
    const fields = { chat: { last: text } };
    yield* after === "stay" ? chat.set(key, fields) : chat.close(key, fields);
    if (after === "close-and-go-on") {
      // A touch while the session is ending: it opens the session that continues it.
      yield* chat.set(key, { chat: { last: `${text}, and more` } });
    }
    return {};
  })
);

/** Run a chat on its own test worker and return every wide event it left, in order. */
const chatEvents = async (): Promise<Record<string, unknown>[]> => {
  const events: Record<string, unknown>[] = [];
  const worker = serve(turnLive).pipe(
    Layer.provide(chat.layer),
    Layer.provideMerge(
      testLayer({
        name: "signalbox-probe-chat",
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const sessions = () => events.filter((event) => event.action === "chat");
  const until = (count: number) =>
    Effect.gen(function* waiting() {
      for (
        let tries = 0;
        tries < 200 && sessions().length < count;
        tries += 1
      ) {
        yield* Effect.sleep("10 millis");
      }
    });
  await Effect.runPromise(
    Effect.gen(function* chatting() {
      yield* call(turn, { key: "c1", text: "hi", after: "stay" });
      yield* call(turn, {
        key: "c1",
        text: "thanks",
        after: "close-and-go-on",
      });
      yield* until(1);
      yield* call(turn, { key: "c1", text: "one more thing", after: "stay" });
      yield* call(turn, { key: "c1", text: "bye", after: "close" });
      yield* until(2);
    }).pipe(Effect.provide(worker))
  );
  return events;
};

const target = onLog("signalbox-events::on-log");

await test("a session of iii-effect is followed both ways, and on to the session that continues it", async (t) => {
  const events = await chatEvents();
  const own = events.filter((event) => event.action === "chat");
  assert.equal(own.length, 2, "the chat left two session events");
  const worker = workerOn(
    temporaryFile((remove) => {
      t.after(remove);
    })
  );
  const result = await runOn(
    worker,
    Effect.gen(function* following() {
      for (const [index, event] of events.entries()) {
        // A second apart, so the store keeps the order they happened in.
        yield* call(target, {
          input: logRecord(event, NOON - (events.length - index) * 1000),
        });
      }
      yield* (yield* Recorder).flush;
      // From an invocation: its event names the session it touched.
      const turns = yield* call(search, {
        limit: 50,
        where: [{ equals: "probe-chat::turn", field: "action" }],
      });
      const ids = [
        ...new Set(
          turns.events.flatMap(({ sessions }) =>
            (sessions ?? []).map(({ id }) => id)
          )
        ),
      ];
      return {
        byId: yield* Effect.all(ids.map((id) => call(session, { id }))),
        ids,
        turns,
      };
    })
  );
  assert.ok(result._tag === "Success");
  const { byId, ids, turns } = result.success;
  assert.equal(turns.events.length, 4);
  for (const one of turns.events) {
    assert.deepEqual(
      one.sessions?.map(({ key, name, own: isOwn }) => [name, key, isOwn]),
      [["chat", "c1", false]]
    );
  }
  // Two sessions under the one key: the first, and the one that continues it.
  assert.equal(ids.length, 2);
  const [first, second] = [
    byId.find((found) => found.continuedBy !== undefined),
    byId.find((found) => found.continues !== undefined),
  ];
  assert.ok(first !== undefined && second !== undefined);
  // To the session's own event from its id, and from there to its invocations.
  assert.equal(first.session?.action, "chat");
  assert.equal(first.session.sessions?.[0]?.own, true);
  assert.ok(first.invocations.length > 0);
  assert.ok(second.invocations.length > 0);
  assert.equal(
    first.invocations.length + second.invocations.length,
    4,
    "each turn belongs to one of the two sessions"
  );
  // And across: the first names the session that continues it, the second the one it continues.
  const idOf = (found: typeof first) => found.session?.sessions?.[0]?.id;
  assert.equal(first.continuedBy, idOf(second));
  assert.equal(second.continues, idOf(first));
  assert.equal(first.continues, undefined);
  assert.equal(second.continuedBy, undefined);
});
