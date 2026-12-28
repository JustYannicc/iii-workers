import assert from "node:assert/strict";

import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { memoryState } from "iii-effect/state";
import { onTestFinished, test, vi } from "vitest";

import { chatNoticeLive, ring, takeBack } from "../src/chat-notice.ts";
import { chatNotice } from "../src/contracts.ts";
import {
  heldCallDeliveryIds,
  inboxDeliveryIds,
  inboxNoticeKey,
} from "../src/inbox-ids.ts";
import { prepare } from "../src/ntfy.ts";
import type { Outcome, publish } from "../src/ntfy.ts";
import { drain, enqueue, report } from "../src/outbox.ts";
import { receiptKey } from "../src/receipts.ts";
import { replace, rows } from "../src/store.ts";
import type { Row } from "../src/store.ts";

type Input = typeof chatNotice.input.Type;

const swapped = Schema.decodeUnknownSync(
  Schema.Struct({ swapped: Schema.Boolean })
);
/** One look at the raw store right before each swap. */
type AtSwap = (store: ReturnType<typeof memoryState>) => void;
const engine = (
  caller: { recognised?: "unanswered"; worker: string },
  isDurable: () => boolean,
  atSwap: AtSwap
) => {
  const state = memoryState();
  return testLayer({
    caller,
    name: "notify",
    state: (id, input) => {
      if (id === "notify::state::compare-and-set") {
        atSwap(state);
      }
      const answer = state(id.replace(/^notify::state::/u, "state::"), input);
      return id === "notify::state::compare-and-set" && answer
        ? { value: { ...swapped(answer.value), durable: isDurable() } }
        : answer;
    },
  });
};
const world = (
  settings: Record<string, string> = {},
  {
    caller = { worker: "harness" },
    isDurable = () => true,
    atSwap = () => {
      // Nothing else happens.
    },
  }: {
    atSwap?: AtSwap;
    caller?: Parameters<typeof engine>[0];
    isDurable?: () => boolean;
  } = {}
) => {
  for (const [name, value] of Object.entries({
    NOTIFY_BACKEND: "ntfy",
    ...settings,
  })) {
    vi.stubEnv(name, value);
  }
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const layer = serve(chatNoticeLive).pipe(
    Layer.provideMerge(engine(caller, isDurable, atSwap)),
    // The environment is read once in a process, and each test has its own.
    Layer.provideMerge(
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: settings }))
    ),
    Layer.provideMerge(TestClock.layer())
  );
  return async <A, E>(program: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(program.pipe(Effect.provide(layer)));
};

/** A device that keeps what it was asked, and answers `outcomes` in turn, then takes everything. */
const device = (...outcomes: Outcome["kind"][]) => {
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
  return { asked, send };
};

const done: Input = {
  id: "n1",
  kind: "done",
  op: "send",
  revision: 1,
  session_id: "s 1",
};
const callItem = { id: "ny_a_1_s.c", kind: "approval", raised_at: 0 };
const question = { id: "ny_q_1_s.q", kind: "question", raised_at: 0 };
const needs = (...items: NonNullable<Input["items"]>): Input => ({
  ...done,
  items,
  kind: "needs-you",
});
const off = { ...done, op: "take-back", revision: 9 } as const;

/** Inbox's own receipt under `id`. */
const inboxTold = (id: string, state: Row["state"]) =>
  replace({
    attempts: 1,
    created: 0,
    expires: Number.MAX_SAFE_INTEGER,
    key: receiptKey("inbox", id),
    receipt: "",
    retry: 0,
    state,
  });
const [askedId] = inboxDeliveryIds(
  inboxNoticeKey({ about: "other", askedAt: 0, id: question.id })
);

test("each kind has its own fixed words, and no other worker may use them", async () => {
  const { asked, send } = device();
  await world()(
    Effect.gen(function* run() {
      const kinds = ["needs-you", "done", "failed", "limit"] as const;
      for (const [at, kind] of kinds.entries()) {
        assert.equal(
          yield* ring({ ...done, id: `n${at}`, kind }, send),
          "sent"
        );
      }
      yield* ring({ ...done, count: 4, id: "many" }, send);
    })
  );
  const titles = asked.map((each) => ("title" in each ? each.title : ""));
  assert.deepEqual(titles, [
    "A chat needs you",
    "A chat is done",
    "A chat has failed",
    "A chat has reached its limit",
    "4 chats are done",
  ]);
  assert.doesNotMatch(JSON.stringify(asked), /s 1|click/u);
  for (const title of titles) {
    assert.equal(
      prepare("luma", { body: "x", title: `${title}!` }, ""),
      undefined
    );
  }
});

const origin = "https://console.example.org";
/** What a tap on one chat, on two and on one with a broken id opens. */
const clicks = async (settings: Record<string, string>) => {
  const { asked, send } = device();
  await world(settings)(
    Effect.gen(function* run() {
      yield* ring(done, send);
      yield* ring({ ...done, count: 2, id: "n2" }, send);
      yield* ring({ ...done, id: "n3", session_id: "\uD800" }, send);
    })
  );
  return asked.map((each) => ("click" in each ? each.click : undefined));
};

test("it opens the console, and the chat itself only where the console knows its address", async () => {
  const home = `${origin}/`;
  assert.deepEqual(await clicks({ NOTIFY_CONSOLE_URL: home }), [
    home,
    home,
    home,
  ]);
  assert.deepEqual(
    await clicks({ NOTIFY_CHAT_LINKS: "true", NOTIFY_CONSOLE_URL: origin }),
    [`${origin}/#/chat/s%201`, home, home]
  );
  assert.deepEqual(
    await clicks({
      NOTIFY_CHAT_LINKS: "true",
      NOTIFY_CONSOLE_URL: "http://console.example.org",
    }),
    [undefined, undefined, undefined]
  );
});

test("a held call rings only if Inbox left no receipt of it within a minute", async () => {
  const { asked, send } = device();
  await world()(
    Effect.gen(function* run() {
      assert.equal(yield* ring(needs(callItem), send), "refused");
      yield* TestClock.adjust("59 seconds");
      assert.equal(yield* ring(needs(callItem), send), "refused");
      assert.equal(asked.length, 0);
      yield* TestClock.adjust("1 second");
      assert.equal(yield* ring(needs(callItem), send), "sent");
      assert.equal(asked.length, 1);
    })
  );
});

const states = ["accepted", "unknown", "pending", "withdrawn"] as const;
const receipts = heldCallDeliveryIds({ askedAt: 0, id: callItem.id }).flatMap(
  (id) => states.map((state) => ({ id, state }))
);
test.each(receipts)(
  "any receipt of Inbox's for a held call is enough: $state",
  async ({ id, state }) => {
    const { asked, send } = device();
    await world()(
      Effect.gen(function* run() {
        yield* inboxTold(id, state);
        yield* TestClock.adjust("2 minutes");
        assert.equal(yield* ring(needs(callItem), send), "sent");
        assert.equal(asked.length, 0);
        // The same call asked again, for another thing: Inbox has not told of that.
        const again = { ...callItem, raised_at: 1 };
        assert.equal(
          yield* ring({ ...needs(again), revision: 2 }, send),
          "sent"
        );
        assert.equal(asked.length, 1);
      })
    );
  }
);

test.each([
  { rings: 0, state: "accepted" },
  { rings: 0, state: "withdrawn" },
  { rings: 1, state: "unknown" },
  { rings: 1, state: "pending" },
] as const)(
  "a question Inbox told of rings only if that may not have come: $state",
  async ({ rings, state }) => {
    const { asked, send } = device();
    await world()(
      Effect.gen(function* run() {
        yield* inboxTold(askedId, state);
        assert.equal(yield* ring(needs(question), send), "sent");
        assert.equal(asked.length, rings);
      })
    );
  }
);

test("what only the person can do is Inbox's to tell, until the chats tell of it themselves", async () => {
  const todo = { id: "ny_w_1_s.waits", kind: "action", raised_at: 0 };
  const left = device();
  await world()(
    Effect.gen(function* run() {
      yield* TestClock.setTime(3_600_000);
      assert.equal(yield* ring(needs(todo), left.send), "sent");
      assert.equal(left.asked.length, 0);
      // A question beside it rings all the same.
      const both = { ...needs(todo, question), revision: 2 };
      assert.equal(yield* ring(both, left.send), "sent");
      assert.equal(left.asked.length, 1);
    })
  );
  vi.unstubAllEnvs();
  const own = device();
  await world({ INBOX_CHAT_NOTICE: "true" })(ring(needs(todo), own.send));
  assert.equal(own.asked.length, 1);
});

test("a refused revision is judged by what waits when it comes again", async () => {
  const { asked, send } = device("refused");
  const other = { ...question, id: "ny_q_1_s.other" };
  await world({ INBOX_CHAT_NOTICE: "true" })(
    Effect.gen(function* run() {
      assert.equal(yield* ring(needs(callItem), send), "refused");
      assert.equal(asked.length, 0);
      assert.equal(yield* ring(needs(callItem, question), send), "refused");
      assert.equal(asked.length, 1);
      assert.equal(yield* ring(needs(other), send), "sent");
      assert.equal(asked.length, 2);
      assert.equal(yield* ring(needs(question), send), "sent");
      assert.equal(asked.length, 2);
    })
  );
});

test("a question Inbox has not told of yet waits a minute", async () => {
  const { asked, send } = device();
  await world()(
    Effect.gen(function* run() {
      assert.equal(yield* ring(needs(question), send), "refused");
      yield* TestClock.adjust("1 minute");
      assert.equal(yield* ring(needs(question), send), "sent");
    })
  );
  assert.equal(asked.length, 1);
});

test("with the rest left to chats a question rings at once, and a held call still waits for Inbox", async () => {
  const { asked, send } = device();
  await world({ INBOX_CHAT_NOTICE: "true" })(
    Effect.gen(function* run() {
      assert.equal(yield* ring(needs(callItem), send), "refused");
      assert.equal(yield* ring(needs(callItem, question), send), "sent");
      assert.equal(asked.length, 1);
    })
  );
});

test("a notice whose items are not named rings", async () => {
  const { asked, send } = device();
  await world()(
    Effect.gen(function* run() {
      assert.equal(yield* ring({ ...done, kind: "needs-you" }, send), "sent");
      assert.equal(yield* ring({ ...needs(), id: "n2" }, send), "sent");
    })
  );
  assert.equal(asked.length, 2);
});

test("one revision rings once, a refusal is tried again only by the harness, a lost answer never", async () => {
  const { asked, send } = device("refused", "accepted", "unknown");
  await world()(
    Effect.gen(function* run() {
      assert.equal(yield* ring(done, send), "refused");
      yield* TestClock.adjust("1 hour");
      yield* drain(send);
      assert.equal(asked.length, 1);
      assert.equal(yield* ring(done, send), "sent");
      assert.equal(yield* ring(done, send), "sent");
      assert.equal(asked.length, 2);
      const lost = { ...done, id: "n2" };
      assert.equal(yield* ring(lost, send), "unknown");
      assert.equal(yield* ring(lost, send), "unknown");
      assert.equal(asked.length, 3);
    })
  );
});

test("a higher revision replaces the older notice, and a late older one does not ring", async () => {
  const { asked, send } = device();
  await world()(
    Effect.gen(function* run() {
      yield* ring(done, send);
      assert.equal(yield* ring({ ...done, revision: 3 }, send), "sent");
      assert.equal(yield* ring({ ...done, revision: 2 }, send), "sent");
    })
  );
  assert.deepEqual(asked.slice(2), [{ withdraw: "000000000001" }]);
});

test("one that may not have come leaves the older notice on the device", async () => {
  const { asked, send } = device("accepted", "unknown");
  await world()(
    Effect.gen(function* run() {
      yield* ring(done, send);
      assert.equal(yield* ring({ ...done, revision: 2 }, send), "unknown");
      assert.equal(asked.length, 2);
      assert.equal(yield* takeBack(off, send), "sent");
    })
  );
  assert.deepEqual(asked.slice(2), [{ withdraw: "000000000001" }]);
});

test("the older notice goes too when Inbox has told of all that is left", async () => {
  const { asked, send } = device();
  await world()(
    Effect.gen(function* run() {
      yield* ring({ ...done, kind: "needs-you" }, send);
      yield* inboxTold(askedId, "accepted");
      assert.equal(
        yield* ring({ ...needs(question), revision: 2 }, send),
        "sent"
      );
    })
  );
  assert.deepEqual(asked.slice(1), [{ withdraw: "000000000001" }]);
});

test("a take-back is refused until the device confirmed it, and a late send stays silent", async () => {
  const { asked, send } = device("accepted", "refused");
  await world()(
    Effect.gen(function* run() {
      yield* ring(done, send);
      assert.equal(yield* takeBack(off, send), "refused");
      assert.equal(yield* takeBack(off, send), "sent");
      assert.equal(yield* takeBack(off, send), "sent");
      assert.equal(asked.length, 3);
      assert.equal(yield* ring({ ...done, revision: 8 }, send), "sent");
      // Nothing was ever sent under this one.
      const early = { ...off, id: "n2" };
      assert.equal(yield* takeBack(early, send), "sent");
      assert.equal(yield* ring({ ...done, id: "n2" }, send), "sent");
      assert.equal(asked.length, 3);
    })
  );
});

test("a claim that storage could not confirm is a clear refusal, and the next try rings", async () => {
  const { asked, send } = device();
  let isDurable = false;
  await world(
    {},
    { isDurable: () => isDurable }
  )(
    Effect.gen(function* run() {
      assert.equal(yield* ring(done, send), "refused");
      assert.equal(yield* ring(done, send), "refused");
      assert.equal(asked.length, 0);
      isDurable = true;
      assert.equal(yield* ring(done, send), "sent");
      assert.equal(asked.length, 1);
    })
  );
});

test("a refusal storage could not keep is still a refusal, and the next try rings", async () => {
  const { asked, send } = device("refused");
  let isDurable = true;
  await world(
    {},
    { isDurable: () => isDurable }
  )(
    Effect.gen(function* run() {
      const failing: typeof publish = (path, payload) => {
        isDurable = false;
        return send(path, payload);
      };
      assert.equal(yield* ring(done, failing), "refused");
      isDurable = true;
      assert.equal(yield* ring(done, send), "sent");
      assert.equal(asked.length, 2);
    })
  );
});

/** Another call's row that lands between a send's look and its claim. */
const meanwhile = (
  revision: number,
  state: "accepted" | "unknown" | "withdrawn"
) => {
  let isIn = false;
  const atSwap: AtSwap = (store) => {
    if (!isIn) {
      isIn = true;
      store("state::compare-and-set", {
        key: receiptKey(
          "harness",
          JSON.stringify(["chat-notice", "n1", revision])
        ),
        scope: "notify.delivery",
        value: {
          attempts: 1,
          chat: { id: "n1", revision },
          created: 0,
          expires: Number.MAX_SAFE_INTEGER,
          key: receiptKey(
            "harness",
            JSON.stringify(["chat-notice", "n1", revision])
          ),
          receipt: "abcdefghijkl",
          retry: 0,
          state,
        },
      });
    }
  };
  return { atSwap };
};

test("a take-back between a send's look and its claim keeps it silent", async () => {
  const { asked, send } = device();
  await world(
    {},
    meanwhile(2, "withdrawn")
  )(
    Effect.gen(function* run() {
      assert.equal(yield* ring(done, send), "sent");
      assert.equal(asked.length, 0);
      assert.deepEqual(
        (yield* rows).map(({ state }) => state),
        ["withdrawn", "withdrawn"]
      );
    })
  );
});

test("an older notice that came between is taken off too", async () => {
  const { asked, send } = device();
  await world(
    {},
    meanwhile(1, "accepted")
  )(
    Effect.gen(function* run() {
      assert.equal(yield* ring({ ...done, revision: 2 }, send), "sent");
    })
  );
  assert.deepEqual(asked.slice(1), [{ withdraw: "abcdefghijkl" }]);
});

test("one that came between is taken off by a take-back, and by what Inbox told of", async () => {
  const over = device();
  await world(
    {},
    meanwhile(1, "accepted")
  )(
    Effect.gen(function* run() {
      assert.equal(yield* takeBack(off, over.send), "sent");
    })
  );
  assert.deepEqual(over.asked, [{ withdraw: "abcdefghijkl" }]);
  const told = device();
  const between = meanwhile(1, "accepted");
  let isInboxDone = false;
  await world(
    {},
    {
      atSwap: (store) => {
        if (isInboxDone) {
          between.atSwap(store);
        }
      },
    }
  )(
    Effect.gen(function* run() {
      yield* inboxTold(askedId, "accepted");
      isInboxDone = true;
      assert.equal(
        yield* ring({ ...needs(question), revision: 2 }, told.send),
        "sent"
      );
    })
  );
  assert.deepEqual(told.asked, [{ withdraw: "abcdefghijkl" }]);
});

test("the older notice goes with the next try when the mark could not be kept", async () => {
  const { asked, send } = device();
  let isDurable = true;
  await world(
    {},
    { isDurable: () => isDurable }
  )(
    Effect.gen(function* run() {
      yield* ring({ ...done, kind: "needs-you" }, send);
      yield* inboxTold(askedId, "accepted");
      const next = { ...needs(question), revision: 2 };
      isDurable = false;
      assert.equal(yield* ring(next, send), "refused");
      isDurable = true;
      assert.equal(yield* ring(next, send), "sent");
    })
  );
  assert.deepEqual(asked.slice(1), [{ withdraw: "000000000001" }]);
});

test("a claim of another call is not put back, since that one may have rung", async () => {
  const { asked, send } = device();
  let isDurable = false;
  await world(
    {},
    { ...meanwhile(1, "unknown"), isDurable: () => isDurable }
  )(
    Effect.gen(function* run() {
      yield* TestClock.adjust("1 second");
      assert.equal(yield* ring(done, send), "refused");
      isDurable = true;
      assert.equal(yield* ring(done, send), "unknown");
    })
  );
  assert.equal(asked.length, 0);
});

test("an older one that comes late stays silent after Inbox told of the newer", async () => {
  const { asked, send } = device();
  await world()(
    Effect.gen(function* run() {
      yield* inboxTold(askedId, "accepted");
      assert.equal(
        yield* ring({ ...needs(question), revision: 2 }, send),
        "sent"
      );
      assert.equal(yield* ring({ ...done, kind: "needs-you" }, send), "sent");
    })
  );
  assert.equal(asked.length, 0);
});

test("a refused notice about a chat is no trouble of notify's own", async () => {
  const { send } = device("refused", "unknown");
  await world()(
    Effect.gen(function* run() {
      assert.equal(yield* ring(done, send), "refused");
      const { oldest, pending } = yield* report;
      assert.deepEqual({ oldest, pending }, { oldest: null, pending: 0 });
      yield* ring({ ...done, id: "n2" }, send);
      assert.equal((yield* report).unknown, 1);
      yield* TestClock.adjust("2 days");
      yield* drain(send);
      assert.deepEqual(
        (yield* rows).map(({ chat }) => chat?.id),
        ["n2"]
      );
    })
  );
});

test("a receipt lost after the send is not taken for a refusal", async () => {
  let isDurable = true;
  await world(
    {},
    { isDurable: () => isDurable }
  )(
    Effect.gen(function* run() {
      const result = yield* ring(done, () => {
        isDurable = false;
        return Effect.succeed({ kind: "accepted", receipt: "abcdefghijkl" });
      });
      assert.equal(result, "unknown");
    })
  );
});

test("what is off the device is forgotten after two days, the rest after two weeks", async () => {
  const { send } = device();
  await world()(
    Effect.gen(function* run() {
      yield* ring(done, send);
      yield* ring({ ...done, id: "n2" }, send);
      yield* takeBack({ ...off, revision: 1 }, send);
      yield* enqueue(
        "luma",
        { body: "x", deliveryId: "one", title: "x" },
        send
      );
      const left = rows.pipe(
        Effect.map((all) => all.map(({ chat }) => chat?.id ?? ""))
      );
      yield* TestClock.adjust("47 hours");
      yield* drain(send);
      assert.equal((yield* left).length, 3);
      yield* TestClock.adjust("1 hour");
      yield* drain(send);
      assert.deepEqual((yield* left).toSorted(), ["", "n2"]);
      yield* TestClock.adjust("13 days");
      yield* drain(send);
      assert.deepEqual(yield* left, [""]);
    })
  );
});

test("while the engine does not say who called, the harness is told to try again", async () => {
  assert.deepEqual(
    await world(
      {},
      { caller: { recognised: "unanswered", worker: "harness" } }
    )(
      Effect.gen(function* run() {
        const answer = yield* call(chatNotice, done);
        // Refused before anything was tried: not even its receipt is there.
        return { ...answer, kept: (yield* rows).length };
      })
    ),
    { kept: 0, result: "refused" }
  );
});

test("only the harness is answered, and without a device it is refused", async () => {
  const other = await world(
    {},
    { caller: { worker: "inbox" } }
  )(call(chatNotice, done).pipe(Effect.flip));
  assert.equal(other._tag, "NotForCaller");
  assert.deepEqual(
    await world({ NOTIFY_BACKEND: "chat" })(call(chatNotice, done)),
    { result: "refused" }
  );
  // The path is not set here, so nothing can be reached: surely not sent.
  assert.deepEqual(await world()(call(chatNotice, done)), {
    result: "refused",
  });
});
