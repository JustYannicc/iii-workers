import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { call, eventText, memoryState, serve, testLayer } from "iii-effect";
import type { TestLayerOptions } from "iii-effect";
import { IIIWorker } from "iii-effect/client";
import type { Registration } from "iii-effect/client";
import { onTestFinished, test, vi } from "vitest";

import { chatNoticeLive, ring, takeBack } from "../src/chat-notice.ts";
import { chatNotice, tellWay } from "../src/contracts.ts";
import type { Outcome, publish } from "../src/ntfy.ts";
import { drain } from "../src/outbox.ts";
import { rows } from "../src/store.ts";
import { tellWayLive, WAY_WORDS } from "../src/tell-way.ts";

const notice: typeof tellWay.input.Type = {
  id: "private-notice-id",
  kind: "told",
  op: "send",
  revision: 1,
  title: "iii has something for you",
  urgent: false,
};
const off: typeof tellWay.input.Type = {
  id: notice.id,
  kind: notice.kind,
  op: "take-back",
  revision: 2,
  urgent: false,
};
const sent = { result: "sent" };
const refused = { result: "refused" };
const unknown = { result: "unknown" };

const swapped = Schema.decodeUnknownSync(
  Schema.Struct({ swapped: Schema.Boolean })
);

/** Call the served function with in-memory receipts and a publisher that answers in order. */
const world = ({
  backend = "ntfy",
  caller = { worker: "notifications" },
  origin,
  outcomes = [],
}: {
  backend?: string;
  caller?: TestLayerOptions["caller"];
  origin?: string;
  outcomes?: readonly Outcome["kind"][];
} = {}) => {
  vi.stubEnv("NOTIFY_BACKEND", backend);
  vi.stubEnv("NOTIFY_CONSOLE_URL", origin);
  vi.stubEnv("NOTIFY_NTFY_GENERATION_FILE", undefined);
  vi.stubEnv("NOTIFY_NTFY_SOCKET", undefined);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const events: WideEvent[] = [];
  const asked: Parameters<typeof publish>[1][] = [];
  const send: typeof publish = (_path, payload) => {
    asked.push(payload);
    const kind = outcomes[asked.length - 1] ?? "accepted";
    return Effect.succeed(
      kind === "accepted"
        ? { kind, receipt: String(asked.length).padStart(12, "0") }
        : { kind }
    );
  };
  const state = memoryState();
  const worker = testLayer({
    caller,
    name: "notify",
    onEvent: (event) => {
      events.push(event);
    },
    state: (id, input) => {
      const answer = state(id.replace(/^notify::state::/u, "state::"), input);
      return id === "notify::state::compare-and-set" && answer
        ? { value: { ...swapped(answer.value), durable: true } }
        : answer;
    },
  });
  const layer = serve(tellWayLive(send)).pipe(
    Layer.provideMerge(worker),
    Layer.provideMerge(TestClock.layer())
  );
  const run = async <A, E>(program: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(program.pipe(Effect.provide(layer)));
  return { asked, events, run, send };
};

test("only the way advertises itself, with no observer access", async () => {
  const registered = new Map<string, Registration>();
  const recording = Layer.effect(
    IIIWorker,
    Effect.gen(function* capture() {
      const worker = yield* IIIWorker;
      return IIIWorker.of({
        ...worker,
        register: (id, handler, options) => {
          registered.set(id, options);
          return worker.register(id, handler, options);
        },
      });
    })
  ).pipe(Layer.provide(testLayer({ name: "notify" })));
  const app = serve(tellWayLive(), chatNoticeLive).pipe(
    Layer.provide(recording)
  );
  await Effect.runPromise(Effect.scoped(Layer.build(app)));
  const offer = registered.get(tellWay.id);
  assert.equal(offer?.observable, false);
  assert.deepEqual(offer?.metadata?.notification_way, {
    name: "Phone",
    titles: false,
  });
  assert.equal(offer?.metadata?.caller_bound, true);
  assert.equal(
    registered.get(chatNotice.id)?.metadata?.notification_way,
    undefined
  );
});

test.each([
  { worker: "harness", recognised: "recognised" },
  { worker: "notifications", recognised: "elsewhere" },
  { worker: "notifications", recognised: "unidentified" },
] as const)("rejects $worker when $recognised", async (caller) => {
  const { asked, run } = world({ caller });
  await run(
    Effect.gen(function* check() {
      for (const input of [notice, off]) {
        const error = yield* call(tellWay, input).pipe(Effect.flip);
        assert.equal(error._tag, "NotForCaller");
      }
      assert.deepEqual(yield* rows, []);
    })
  );
  assert.deepEqual(asked, []);
});

test.each([
  { backend: "chat", recognised: "recognised" },
  { backend: "ntfy", recognised: "unanswered" },
] as const)(
  "refuses without a device or an answer from the engine ($backend, $recognised)",
  async ({ backend, recognised }) => {
    const { asked, run } = world({
      backend,
      caller: { recognised, worker: "notifications" },
    });
    await run(
      Effect.gen(function* check() {
        assert.deepEqual(yield* call(tellWay, notice), refused);
        assert.deepEqual(yield* call(tellWay, off), refused);
        assert.deepEqual(yield* rows, []);
      })
    );
    assert.deepEqual(asked, []);
  }
);

test("a custom title stays off the phone, out of storage and out of logs", async () => {
  const { asked, events, run } = world({
    origin: "https://console.example.org",
  });
  const input = {
    ...notice,
    kind: "needs-you",
    title:
      "  Build finished\nhttps://example.org/a  a@example.org example.org ",
    urgent: true,
  };
  const saved = await run(
    Effect.gen(function* check() {
      assert.deepEqual(yield* call(tellWay, input), sent);
      assert.deepEqual(yield* call(tellWay, input), sent);
      return yield* rows;
    })
  );
  assert.deepEqual(asked, [
    {
      click: "https://console.example.org/",
      message: "Open iii to see it.",
      priority: 4,
      title: "A chat has something for you",
    },
  ]);
  assert.equal(saved.length, 1);
  assert.doesNotMatch(JSON.stringify(saved), /Build finished|example.org/u);
  assert.ok(events.length > 0);
  assert.doesNotMatch(
    eventText(events),
    /Build finished|example.org|private-notice-id|needs-you/u
  );
});

test("the publisher gets the exact eight notices at both urgencies", async () => {
  const origin = "https://console.example.org";
  const { asked, run } = world({ origin });
  const cases = [
    [
      "hello",
      "This device now gets notices from iii",
      "It was switched on in iii's settings.",
      3,
    ],
    ["test", "A test from iii", "It works. There is nothing to do.", 3],
    ["told", "A chat has something for you", "Open iii to see it.", 4],
    ["told", "iii has something for you", "Open iii to see it.", 4],
    ["needs-you", "A chat needs you", "Open iii to see it.", 4],
    ["failed", "A chat failed", "Open iii to see it.", 4],
    ["limit", "A chat stands at a usage limit", "Open iii to see it.", 4],
    ["done", "A chat is finished", "Open iii to see it.", 4],
  ] as const;
  assert.equal(WAY_WORDS.length, cases.length);
  await run(
    Effect.gen(function* check() {
      for (const [kind, title, message, priority] of cases) {
        for (const urgent of [false, true]) {
          const id = String(asked.length);
          const input = { ...notice, id, kind, title, urgent };
          assert.deepEqual(yield* call(tellWay, input), sent);
          assert.deepEqual(asked.at(-1), {
            click: `${origin}/`,
            message,
            priority: urgent ? priority : 3,
            title,
          });
        }
      }
    })
  );
  assert.equal(asked.length, 16);
});

test.each([
  " A chat failed",
  "A chat failed\n",
  "a chat failed",
  "",
  "x".repeat(81),
])("uses the fixed fallback for %j", async (title) => {
  const { asked, run } = world();
  assert.deepEqual(await run(call(tellWay, { ...notice, title })), sent);
  assert.deepEqual(asked, [
    {
      message: "Open iii to see it.",
      priority: 3,
      title: "A chat has something for you",
    },
  ]);
});

test("a replacement takes back the old notice, and late sends stay silent", async () => {
  const { asked, run } = world();
  const newer = {
    ...notice,
    revision: 3,
    title: "A chat failed",
    urgent: true,
  };
  await run(
    Effect.gen(function* check() {
      for (const input of [notice, newer, { ...notice, revision: 2 }, newer]) {
        assert.deepEqual(yield* call(tellWay, input), sent);
      }
    })
  );
  assert.deepEqual(asked, [
    {
      message: "Open iii to see it.",
      priority: 3,
      title: "iii has something for you",
    },
    { message: "Open iii to see it.", priority: 4, title: "A chat failed" },
    { withdraw: "000000000001" },
  ]);
});

test("a take-back before delivery blocks late sends through its revision", async () => {
  const { asked, run } = world();
  await run(
    Effect.gen(function* check() {
      for (const input of [off, notice, { ...notice, revision: 2 }]) {
        assert.deepEqual(yield* call(tellWay, input), sent);
      }
      assert.deepEqual(asked, []);
      assert.deepEqual(yield* call(tellWay, { ...notice, revision: 3 }), sent);
    })
  );
  assert.equal(asked.length, 1);
});

test("a take-back after delivery retries only until the publisher confirms it", async () => {
  const { asked, run } = world({ outcomes: ["accepted", "refused"] });
  await run(
    Effect.gen(function* check() {
      assert.deepEqual(yield* call(tellWay, notice), sent);
      assert.deepEqual(yield* call(tellWay, off), refused);
      assert.deepEqual(yield* call(tellWay, off), sent);
      assert.deepEqual(yield* call(tellWay, off), sent);
    })
  );
  assert.deepEqual(asked.slice(1), [
    { withdraw: "000000000001" },
    { withdraw: "000000000001" },
  ]);
});

test("only notifications retries a refusal, and a lost answer never rings again", async () => {
  const { asked, run, send } = world({ outcomes: ["refused", "unknown"] });
  await run(
    Effect.gen(function* check() {
      assert.deepEqual(yield* call(tellWay, notice), refused);
      yield* TestClock.adjust("1 hour");
      yield* drain(send);
      assert.equal(asked.length, 1);
      assert.deepEqual(yield* call(tellWay, notice), unknown);
      assert.deepEqual(yield* call(tellWay, notice), unknown);
      assert.deepEqual(yield* call(tellWay, off), sent);
    })
  );
  assert.equal(asked.length, 2);
});

test("the same id and revision belong to each sender separately", async () => {
  const { asked, run, send } = world();
  const chat = { ...notice, kind: "done", session_id: "chat" } as const;
  await run(
    Effect.gen(function* check() {
      assert.equal(yield* ring(chat, send), "sent");
      assert.deepEqual(yield* call(tellWay, notice), sent);
      assert.deepEqual(yield* call(tellWay, off), sent);
      assert.equal(yield* ring(chat, send), "sent");
      assert.equal(
        yield* takeBack({ ...chat, revision: 4, op: "take-back" }, send),
        "sent"
      );
      assert.deepEqual(yield* call(tellWay, { ...notice, revision: 3 }), sent);
    })
  );
  assert.equal(asked.length, 5);
  assert.deepEqual(asked.slice(2), [
    { withdraw: "000000000002" },
    { withdraw: "000000000001" },
    {
      message: "Open iii to see it.",
      priority: 3,
      title: "iii has something for you",
    },
  ]);
});
