import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { chatsOwn, send } from "messages/contracts";

import manifest from "../package.json" with { type: "json" };
import { NowhereToTell, notify } from "../src/contracts.ts";
import { notifyLive } from "../src/send.ts";

// notify on a test worker, with messages standing in: the chats the person named as their own,
// none unless a test names one.
const sent: unknown[] = [];
/** A chat the person named as their own, as messages::chats::own lists it. */
type OwnChat = (typeof chatsOwn.output.Type)["chats"][number];
const named: OwnChat = {
  alone: true,
  chat: "beeper:!self:beeper.com",
  network: "WhatsApp",
  title: "Notes",
};

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  own: readonly (typeof named)[]
) => {
  sent.length = 0;
  const worker = serve(
    notifyLive,
    implement(chatsOwn, () => Effect.succeed({ chats: own })),
    implement(send, (input) => {
      sent.push(input);
      return Effect.succeed({ chat: input.chat, message: "m1" });
    })
  ).pipe(Layer.provideMerge(testLayer({ name: manifest.name })));
  return await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
};

await test("delivers to the chat the person named as their own: title, body, link and each action, urgent marked", async () => {
  const result = await run(
    call(notify, {
      actions: [
        { label: "Approve", link: "https://example.com/a" },
        { label: "Decline", link: "https://example.com/d" },
      ],
      body: "A payment of 20 francs waits for you.",
      link: "https://example.com/p",
      title: "Approval waiting",
      urgency: "urgent",
    }),
    [named]
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(sent, [
    {
      chat: "beeper:!self:beeper.com",
      network: "WhatsApp",
      text: [
        "‼️ Approval waiting",
        "A payment of 20 francs waits for you.",
        "https://example.com/p",
        "→ Approve: https://example.com/a",
        "→ Decline: https://example.com/d",
      ].join("\n"),
      to: "Notes",
    },
  ]);
});

await test("with no chat named as the person's own, nothing is delivered", async () => {
  const unset = await run(call(notify, { body: "x", title: "x" }), []);
  assert.ok(unset._tag === "Failure" && unset.failure instanceof NowhereToTell);
  assert.deepEqual(sent, []);
});

await test("a named chat that holds someone else now is not used", async () => {
  const shared = await run(call(notify, { body: "x", title: "x" }), [
    { ...named, alone: false },
  ]);
  assert.ok(
    shared._tag === "Failure" && shared.failure instanceof NowhereToTell
  );
  assert.deepEqual(sent, []);
});
