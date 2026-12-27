import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, implement, memoryState, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { backendContracts } from "../src/backend.ts";
import {
  chatsGet,
  describeBlock,
  describeCreate,
  describeForward,
  describeProfile,
  describeStart,
  describeStory,
} from "../src/contracts.ts";
import { descriptions } from "../src/describe.ts";
import type { Chat } from "../src/model.ts";
import { hubWith } from "./testing.ts";

const first = "aaaaaaaa-0000-4000-8000-111111111111";
const second = "bbbbbbbb-0000-4000-8000-222222222222";
const lines = serve(...descriptions).pipe(
  Layer.provideMerge(testLayer({ name: "messages" }))
);

test("a forward distinguishes both chats without printing either UUID", async () => {
  const { summary } = await Effect.runPromise(
    call(describeForward, {
      arguments: {
        chat: `bridges:${second}`,
        from_chat: `bridges:${first}`,
        from: "bridges:acc",
        network: "Signal",
        to: "Club",
        message: "m1",
      },
    }).pipe(Effect.provide(lines))
  );
  assert.equal(
    summary,
    "This will be refused: no backend of messages does this yet; the person does it in Signal's own app, where that has it. Forward message m1 of chat bridges:#69b26a8a71ab to chat bridges:#f8a61aad9b0f (Club, Signal, from bridges:acc)"
  );
});

test("Signal account approvals keep the same reference instead of the login UUID", async () => {
  const account = `bridges:signal:${first}`;
  const as = {
    account,
    from: `Signal account (${account})`,
    network: "Signal",
  };
  const person = { id: "ada", name: "Ada" };
  const attachment = {
    file: { bucket: "messages", key: "image.png", etag: "version" },
    file_name: "image.png",
    mime_type: "image/png",
    size_bytes: 3,
  };
  const results = await Effect.runPromise(
    Effect.all([
      call(describeStart, { arguments: { ...as, person } }),
      call(describeCreate, {
        arguments: { ...as, people: [person], title: "Club" },
      }),
      call(describeBlock, { arguments: { ...as, person, blocked: true } }),
      call(describeProfile, { arguments: { ...as, name: "Example" } }),
      call(describeStory, { arguments: { ...as, attachment } }),
    ]).pipe(Effect.provide(lines))
  );
  for (const { summary } of results) {
    assert.ok(!summary.includes(first), summary);
    assert.ok(
      summary.includes(
        "as account bridges:signal:#69b26a8a71ab (Signal account)"
      ),
      summary
    );
  }
});

test("the hub removes UUID names from chat participants and the last sender, preserving ids", async () => {
  const backend = backendContracts("bridges");
  const sender = { id: `@signal_${first}:example.org`, name: first };
  const ada = { id: "ada", name: "Ada" };
  const room: Chat = {
    account: "acc",
    id: "room",
    kind: "group",
    last_message: {
      account: "acc",
      attachments: [],
      chat: "room",
      from_me: false,
      id: "m1",
      kind: "text",
      reactions: [],
      sender,
      sent_at: "2026-12-01T00:00:00Z",
    },
    network: "Signal",
    participant_count: 3,
    participants: [sender, ada],
    title: "Club",
    unread_count: 0,
  };
  const layer = serve(
    implement(backend.accounts, () => Effect.succeed({ accounts: [] })),
    implement(backend.chat, () => Effect.succeed({ chat: room }))
  ).pipe(Layer.provideMerge(hubWith(memoryState(), "bridges").layer));
  const { chat } = await Effect.runPromise(
    call(chatsGet, { chat: "bridges:room" }).pipe(Effect.provide(layer))
  );
  assert.deepEqual(chat.participants, [{ id: sender.id }, ada]);
  assert.deepEqual(chat.last_message?.sender, { id: sender.id });
});
