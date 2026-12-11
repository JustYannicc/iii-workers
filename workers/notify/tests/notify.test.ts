import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { chatsGet, send } from "messages/contracts";

import manifest from "../package.json" with { type: "json" };
import { NowhereToTell, notify } from "../src/contracts.ts";
import { notifyLive } from "../src/send.ts";
import { settings } from "../src/settings.ts";

// notify on a test worker, with messages standing in: a chat of the person's own and one shared
// with someone else.
const sent: unknown[] = [];
const chat = (id: string, own: boolean) => ({
  account: "beeper:whatsapp",
  id,
  kind: "direct" as const,
  network: "WhatsApp",
  participant_count: own ? 1 : 2,
  participants: own
    ? [{ id: "me", is_self: true, name: "Me" }]
    : [
        { id: "me", is_self: true, name: "Me" },
        { id: "ada", name: "Ada" },
      ],
  title: own ? "Notes" : "Ada",
  unread_count: 0,
});

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  at: string
) => {
  sent.length = 0;
  const worker = serve(
    notifyLive,
    implement(chatsGet, (input) =>
      Effect.succeed({ chat: chat(input.chat, input.chat.includes("self")) })
    ),
    implement(send, (input) => {
      sent.push(input);
      return Effect.succeed({ chat: input.chat, message: "m1" });
    })
  ).pipe(
    Layer.provide(settings.of({ chat: at })),
    Layer.provideMerge(testLayer({ name: manifest.name }))
  );
  return await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
};

await test("delivers to the person's own chat: title, body, link and each action, urgent marked", async () => {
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
    "beeper:!self:beeper.com"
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

await test("a chat that is not the person's own, or none set, delivers nothing", async () => {
  const shared = await run(
    call(notify, { body: "x", title: "x" }),
    "beeper:!ada:beeper.com"
  );
  assert.ok(
    shared._tag === "Failure" && shared.failure instanceof NowhereToTell
  );
  const unset = await run(call(notify, { body: "x", title: "x" }), "");
  assert.ok(unset._tag === "Failure" && unset.failure instanceof NowhereToTell);
  assert.deepEqual(sent, []);
});
