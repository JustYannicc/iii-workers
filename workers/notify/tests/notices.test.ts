import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { memoryState } from "iii-effect/state";
import { onTestFinished, test, vi } from "vitest";

import { notices } from "../src/contracts.ts";
import { noticesLive } from "../src/notices.ts";
import { prepare } from "../src/ntfy.ts";
import type { publish } from "../src/ntfy.ts";
import { drain, enqueue, report } from "../src/outbox.ts";
import { dismiss } from "../src/receipts.ts";

const origin = "https://decisions.example.org";
const swapped = Schema.decodeUnknownSync(
  Schema.Struct({ swapped: Schema.Boolean })
);

/** notify's list as `caller` reads it, over one state. */
const world = (caller = "inbox") => {
  vi.stubEnv("NOTIFY_BACKEND", "ntfy");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const state = memoryState();
  const layer = serve(noticesLive).pipe(
    Layer.provideMerge(
      testLayer({
        caller: { worker: caller },
        name: "notify",
        state: (id, input) => {
          const answer = state(
            id.replace(/^notify::state::/u, "state::"),
            input
          );
          return id === "notify::state::compare-and-set" && answer
            ? { value: { ...swapped(answer.value), durable: true } }
            : answer;
        },
      })
    ),
    Layer.provideMerge(TestClock.layer())
  );
  return async <A, E>(program: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(program.pipe(Effect.provide(layer)));
};

const accepted: typeof publish = () =>
  Effect.succeed({ kind: "accepted", receipt: "abcdefghijkl" });
const refused: typeof publish = () => Effect.succeed({ kind: "refused" });
const lost: typeof publish = () => Effect.succeed({ kind: "unknown" });

const notice = {
  body: "Sign in again in iii, under Connections.",
  deliveryId: "one",
  details: "Desk (ada) needs you.",
  link: "https://console.example.org/connections",
  title: "Desk needs you",
};
const shown = call(notices, {}).pipe(Effect.map((answer) => answer.notices));

test("a device gets two short lines, and iii the details and the link", async () => {
  const run = world();
  const published: unknown[] = [];
  const list = await run(
    Effect.gen(function* telling() {
      yield* enqueue("connect", notice, (path, payload) => {
        published.push(payload);
        return accepted(path, payload);
      });
      return yield* shown;
    })
  );
  assert.deepEqual(published, [
    { message: notice.body, priority: 3, title: notice.title },
  ]);
  const [{ at: _at, id: _id, ...only } = { at: 0, id: "" }] = list;
  assert.deepEqual(only, {
    body: notice.body,
    details: notice.details,
    device: "sent",
    from: "connect",
    links: [{ label: "Open", link: notice.link }],
    title: notice.title,
  });
});

test("iii says of each notice what became of it on the device", async () => {
  const run = world();
  const states = await run(
    Effect.gen(function* story() {
      yield* enqueue("connect", notice, accepted);
      yield* enqueue("gmail", notice, refused).pipe(Effect.flip);
      yield* enqueue("google-cloud", notice, lost).pipe(Effect.flip);
      const before = yield* shown;
      yield* TestClock.adjust("25 hours");
      yield* drain(refused);
      return [before, yield* shown].map((list) =>
        Object.fromEntries(list.map((each) => [each.from, each.device]))
      );
    })
  );
  assert.deepEqual(states, [
    { connect: "sent", gmail: "waiting", "google-cloud": "unsure" },
    { connect: "sent", gmail: "failed", "google-cloud": "unsure" },
  ]);
});

test("a notice taken back is shown no more, whatever the device answers, and nobody takes back another's", async () => {
  const run = world();
  await run(
    Effect.gen(function* story() {
      yield* enqueue("connect", notice, accepted);
      yield* enqueue("gmail", notice, lost).pipe(Effect.flip);
      yield* dismiss("google-cloud", "one", accepted);
      assert.equal((yield* shown).length, 2);
      yield* dismiss("connect", "one", refused);
      yield* dismiss("gmail", "one", accepted);
      assert.deepEqual(yield* shown, []);
    })
  );
});

test("one taken back while it is on its way leaves the device too", async () => {
  const run = world();
  const asked: unknown[] = [];
  await run(
    Effect.gen(function* story() {
      const context = yield* Effect.context<IIIWorker>();
      const during = yield* enqueue("connect", notice, (_path, payload) =>
        Effect.gen(function* sending() {
          asked.push(payload);
          if (!("withdraw" in payload)) {
            yield* dismiss("connect", "one", accepted).pipe(Effect.orDie);
          }
          return { kind: "accepted", receipt: "abcdefghijkl" } as const;
        }).pipe(Effect.provideContext(context))
      ).pipe(Effect.flip);
      assert.equal(during._tag, "DeliveryUnknown");
      assert.deepEqual(asked.slice(1), [{ withdraw: "abcdefghijkl" }]);
      assert.deepEqual(yield* shown, []);
      assert.equal((yield* report).unknown, 0);
    })
  );
});

test("the device is asked again to dismiss one, for an hour", async () => {
  const run = world();
  let asked = 0;
  const away: typeof publish = () => {
    asked += 1;
    return Effect.succeed({ kind: "refused" });
  };
  await run(
    Effect.gen(function* story() {
      yield* enqueue("connect", notice, accepted);
      assert.deepEqual(yield* dismiss("connect", "one", away), {
        status: "unconfirmed",
      });
      yield* TestClock.adjust("1 minute");
      yield* drain(away);
      assert.equal(asked, 2);
      yield* TestClock.adjust("1 minute");
      yield* drain(accepted);
      yield* drain(away);
      assert.equal(asked, 2);
      yield* enqueue("gmail", notice, accepted);
      yield* dismiss("gmail", "one", away);
      yield* TestClock.adjust("61 minutes");
      yield* drain(away);
      assert.equal(asked, 3);
    })
  );
});

test("automations never push a warning off the list, and it says what it leaves out", async () => {
  const run = world();
  const { deliveryId: _none, ...said } = notice;
  const answer = await run(
    Effect.gen(function* many() {
      yield* enqueue("connect", notice, accepted);
      yield* TestClock.adjust("1 minute");
      yield* Effect.repeat(enqueue("apps", said, accepted), { times: 34 });
      return yield* call(notices, {});
    })
  );
  assert.equal(answer.left_out, 5);
  assert.equal(answer.notices.length, 31);
  assert.equal(answer.notices.at(-1)?.from, "connect");
});

test("iii shows the words as they were written, and few links of a sane length", async () => {
  const run = world();
  const link = "https://example.org/a";
  const [only] = await run(
    enqueue(
      "apps",
      {
        actions: [
          { label: "Not one", link: "http://example.org/a" },
          { label: "Long", link: `${link}${"a".repeat(3000)}` },
          ...Array.from({ length: 50 }, () => ({
            label: "x".repeat(500),
            link,
          })),
        ],
        body: "Look at evil.example.com/login or write to a@example.org.",
        title: "New",
      },
      accepted
    ).pipe(Effect.andThen(shown))
  );
  assert.equal(
    only?.body,
    "Look at evil.example.com/login or write to a@example.org."
  );
  assert.equal(only.links.length, 5);
  assert.ok(only.links.every((each) => each.label.length <= 120));
});

test("a notice nobody took back is shown for 14 days, and its words go then", async () => {
  const run = world();
  await run(
    Effect.gen(function* story() {
      yield* enqueue("luma", notice, accepted);
      yield* TestClock.adjust("13 days");
      yield* drain(accepted);
      assert.equal((yield* shown).length, 1);
      yield* TestClock.adjust("1 day");
      assert.deepEqual(yield* shown, []);
      yield* drain(accepted);
      // Still known by its id, so it is not sent a second time.
      const again = yield* enqueue("luma", notice, refused);
      assert.equal(again.message, "abcdefghijkl");
      assert.deepEqual(yield* shown, []);
    })
  );
});

test("only the inbox worker reads them, and Inbox's own are not among them", async () => {
  const failure = await world("harness")(shown.pipe(Effect.flip));
  assert.equal(failure._tag, "NotForCaller");
  const own = {
    body: "Open Inbox in the console to review what is waiting.",
    deliveryId: "own",
    title: "Your Inbox needs you",
  };
  const list = await world()(
    enqueue("inbox", own, accepted).pipe(Effect.andThen(shown))
  );
  assert.deepEqual(list, []);
});

test("an automation's notices are each a new one, and notify looks after them", async () => {
  const { deliveryId: _none, ...said } = notice;
  let sent = 0;
  const send: typeof publish = () => {
    sent += 1;
    return Effect.succeed({ kind: "refused" });
  };
  await world()(
    Effect.gen(function* story() {
      const first = yield* enqueue("apps", said, send);
      yield* enqueue("apps", said, send);
      assert.deepEqual(first, { chat: "device", message: "queued" });
      assert.equal(sent, 2);
      assert.equal((yield* shown).length, 2);
      const unsure = yield* enqueue("apps", said, lost).pipe(Effect.flip);
      assert.equal(unsure._tag, "DeliveryUnknown");
      const other = yield* enqueue("connect", said, send).pipe(Effect.flip);
      assert.equal(other._tag, "NotificationIdRequired");
    })
  );
});

const titleOf = (caller: string, title: string) =>
  prepare(caller, { body: "x", title }, origin)?.title;

test("an automation's title says that it is one, and cannot pass for Inbox's", () => {
  assert.equal(titleOf("apps", "Rain today"), "Automation: Rain today");
  const named = 'Automation "Weather": Rain today';
  assert.equal(titleOf("apps", named), named);
  assert.equal(titleOf("apps", `\u200B\u202E${named}`), named);
  assert.equal(titleOf("apps", "\u200B"), undefined);
  assert.equal(
    titleOf("apps", "明日は雨です。傘を持ってください。"),
    "Automation: 明日は雨です。傘を持ってください。"
  );
  assert.equal(
    titleOf("apps", "Automation Weather"),
    "Automation: Automation Weather"
  );
  assert.equal(
    titleOf(
      "apps",
      "Sign in at evil.example.com/login or a@example.org or 203.0.113.7/x or example。com or ｅｘａｍｐｌｅ．ｃｏｍ 3.5 km"
    ),
    "Automation: Sign in at (address in iii) or (address in iii) or (address in iii) or (address in iii) or (address in iii) 3.5 km"
  );
  for (const title of [
    "An agent is waiting for your answer.",
    "Approval  Requested!",
    "“Your Inbox needs you”",
  ]) {
    assert.match(titleOf("apps", title) ?? "", /^Automation: /u);
    assert.equal(titleOf("connect", title), undefined, title);
  }
});

test("an address or too many words never keep a warning from the device", () => {
  const long = prepare(
    "connect",
    {
      body: `See https://example.org/a?b=c or WWW.example.org.\n${"é".repeat(5000)}`,
      title: `Two\nlines ${"x".repeat(400)}`,
    },
    origin
  );
  assert.match(
    long?.message ?? "",
    /^See \(address in iii\) or \(address in iii\)\né+…$/u
  );
  assert.ok(Buffer.byteLength(long?.message ?? "") <= 4000);
  assert.match(long?.title ?? "", /^Two lines x+…$/u);
  assert.ok(Buffer.byteLength(long?.title ?? "") <= 240);
});
