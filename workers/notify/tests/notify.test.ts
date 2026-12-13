import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { NoOwnChat, notesSend } from "messages/contracts";
import { NeedsPersonApproval } from "person-approval/contract";
import { engineInfo, GateStandIn } from "person-approval/testing";

import manifest from "../package.json" with { type: "json" };
import { describeNotify, NowhereToTell, notify } from "../src/contracts.ts";
import { describeNotifyLive, notifyLive } from "../src/send.ts";

// notify on a test worker, with messages::notes::send and approval-gate standing in. Calls come
// from the agent harness, in session s_1, unless a test says otherwise.
const sent: string[] = [];
const gate = new GateStandIn();
const fromSession = { metadata: { __harness_session: "s_1" } };

/** What messages::notes::send answers: delivered, or no own chat that holds only the person. */
type OwnChat = "alone" | "none";

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  own: OwnChat = "alone"
) => {
  sent.length = 0;
  const worker = serve(
    notifyLive,
    describeNotifyLive,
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
      return Effect.succeed({ chat: "beeper:!self:beeper.com", message: "m1" });
    })
  ).pipe(
    Layer.provideMerge(
      testLayer({ caller: { worker: "harness" }, name: manifest.name })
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

await test("without the person's approval nothing is sent", async () => {
  gate.clear();
  const result = await run(call(notify, urgent, fromSession));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NeedsPersonApproval
  );
  assert.deepEqual(sent, []);
});

await test("on the person's approval it tells them in their own chat: title, body, link and each action, urgent marked", async () => {
  gate.clear();
  gate.allow(notify, urgent, "s_1");
  const result = await run(call(notify, urgent, fromSession));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    chat: "beeper:!self:beeper.com",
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
});

await test("with no own chat that holds only the person, nothing is delivered", async () => {
  gate.clear();
  const plain = { body: "x", title: "x" };
  gate.allow(notify, plain, "s_1");
  const result = await run(call(notify, plain, fromSession), "none");
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NowhereToTell
  );
  assert.deepEqual(sent, []);
});

await test("the person approving reads how urgent it is, its title and its body", async () => {
  const result = await run(call(describeNotify, { arguments: urgent }));
  assert.ok(result._tag === "Success");
  assert.equal(
    result.success.summary,
    'Tell the person, in their own chat, marked urgent: "Approval waiting": A payment of 20 francs waits for you.'
  );
});
