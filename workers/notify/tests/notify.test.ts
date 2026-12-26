import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import {
  call,
  CallFailed,
  implement,
  neverLanded,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker, Recognition } from "iii-effect";
import { NoOwnChat, notesSend, OutcomeUnknown } from "messages/contracts";
import { engineInfo, GateStandIn } from "person-approval/testing";
import { test, vi } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { NowhereToTell, notify } from "../src/contracts.ts";
import { notifyLive } from "../src/send.ts";

// notify on a test worker, with messages::notes::send and approval-gate standing in. Calls come
// from another worker, unattended: no session, nobody's allow, so a call that asked the gate
// would be refused.
const sent: string[] = [];
const gate = new GateStandIn();

/**
 * What messages::notes::send answers: delivered, no own chat that holds only the person, or that it
 * may have arrived; or how the call ends in the engine: messages is away, or its answer got lost.
 */
type OwnChat = "alone" | "away" | "lost" | "none" | "unsure";

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  own: OwnChat = "alone",
  caller = "automation",
  recognised: Recognition = "recognised"
) => {
  sent.length = 0;
  gate.clear();
  const worker = serve(
    notifyLive,
    gate.consume,
    engineInfo(true),
    implement(notesSend, ({ text }) => {
      if (own === "none") {
        return Effect.fail(
          new NoOwnChat({
            reason: "no chat named as the person's own holds only the person",
          })
        );
      }
      sent.push(text);
      if (own === "unsure") {
        return Effect.fail(
          new OutcomeUnknown({
            backend: "bridges",
            reason: "no answer in 30 seconds",
          })
        );
      }
      return Effect.succeed({
        chat: "bridges:!self:example.org",
        message: "m1",
      });
    })
  ).pipe(
    Layer.provideMerge(
      testLayer({
        caller: { recognised, worker: caller },
        intercept: ({ functionId }, proceed) => {
          const code = { away: "function_not_found", lost: "TIMEOUT" };
          return functionId === notesSend.id &&
            (own === "away" || own === "lost")
            ? Effect.fail(
                new CallFailed({ code: code[own], functionId, message: own })
              )
            : proceed;
        },
        name: manifest.name,
      })
    )
  );
  return await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
};

const urgent = {
  actions: [
    { label: "Approve", link: "https://example.com/a" },
    { label: "Decline", link: "https://example.com/d" },
  ],
  body: "A payment of 20 francs waits for you.",
  link: "https://example.com/p",
  title: "Approval waiting",
  urgency: "urgent" as const,
};

test("unattended, it tells the person in their own chat without asking anyone: title, body, link and each action, urgent marked", async () => {
  const result = await run(call(notify, urgent));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    chat: "bridges:!self:example.org",
    message: "m1",
  });
  assert.deepEqual(sent, [
    [
      "‼️ Approval waiting",
      "A payment of 20 francs waits for you.",
      "https://example.com/p",
      "→ Approve: https://example.com/a",
      "→ Decline: https://example.com/d",
    ].join("\n"),
  ]);
  assert.deepEqual(gate.asked, []);
});

test("with no own chat that holds only the person, nothing is delivered", async () => {
  const result = await run(call(notify, { body: "x", title: "x" }), "none");
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NowhereToTell,
    JSON.stringify(result)
  );
  assert.match(result.failure.reason, /holds only the person/u);
  assert.deepEqual(sent, []);
});

test("a notice the chat may have got is said as that, not as the device's: a chat keeps no record of it, so whoever must be heard says it again", async () => {
  const result = await run(call(notify, { body: "x", title: "x" }), "unsure");
  assert.ok(
    result._tag === "Failure" && result.failure instanceof OutcomeUnknown,
    JSON.stringify(result)
  );
  assert.equal(sent.length, 1);
});

test("with messages away nothing was sent, and the same notice may go again; a lost answer says neither", async () => {
  const notice = { body: "x", title: "x" };
  const away = await run(call(notify, notice), "away");
  assert.ok(away._tag === "Failure");
  assert.ok(away.failure instanceof NowhereToTell);
  assert.equal(away.failure.passing, true);

  const lost = await run(call(notify, notice), "lost");
  assert.ok(lost._tag === "Failure");
  assert.ok(lost.failure instanceof CallFailed);
  assert.equal(neverLanded(lost.failure, notify), false);
});

test("the personal chat gets the details too", async () => {
  await run(call(notify, { body: "x", details: "All of it.", title: "y" }));
  assert.deepEqual(sent, ["y\nx\nAll of it."]);
});

test.each(["connect", "google-cloud", "gmail", "apps", "harness"])(
  "in device mode nothing %s says goes to a chat",
  async (worker) => {
    vi.stubEnv("NOTIFY_BACKEND", "ntfy");
    try {
      const result = await run(call(notify, urgent), "alone", worker);
      assert.equal(result._tag, "Failure");
      assert.deepEqual(sent, []);
    } finally {
      vi.unstubAllEnvs();
    }
  }
);

test("connect's notice with a delivery ID never reaches chat in device mode", async () => {
  vi.stubEnv("NOTIFY_BACKEND", "ntfy");
  try {
    const plain = {
      body: "Half is used.",
      deliveryId: "limit-1",
      title: "Limit",
    };
    await run(call(notify, plain), "alone", "connect");
    assert.deepEqual(sent, []);
  } finally {
    vi.unstubAllEnvs();
  }
  await run(
    call(notify, { body: "x", deliveryId: "limit-1", title: "x" }),
    "alone",
    "connect"
  );
  assert.equal(sent.length, 1);
});

test("while the engine does not say who called, nothing is sent, and the sender knows it", async () => {
  vi.stubEnv("NOTIFY_BACKEND", "ntfy");
  try {
    const refused = await run(
      call(notify, urgent),
      "alone",
      "google-cloud",
      "unanswered"
    );
    assert.ok(refused._tag === "Failure");
    assert.ok(neverLanded(refused.failure, notify));
    assert.deepEqual(sent, []);
  } finally {
    vi.unstubAllEnvs();
  }
});

test.each(["inbox", "disk-warning", "gateway", "automation"])(
  "%s cannot turn a device refusal into a chat send",
  async (worker) => {
    vi.stubEnv("NOTIFY_BACKEND", "ntfy");
    try {
      const refused = await run(call(notify, urgent), "alone", worker);
      assert.equal(refused._tag, "Failure");
      assert.deepEqual(sent, []);
    } finally {
      vi.unstubAllEnvs();
    }
  }
);
