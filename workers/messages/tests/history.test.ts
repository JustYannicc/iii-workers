// The message history on the database stand-in (node:sqlite): what a backend delivers is fetched
// once and stored before the event; edits and deletions change the row; the backfill pages a
// chat's history and resumes from the store's cursor; list, get and search answer from the store;
// a chat never read goes through its backend once. One backend, `alpha`, stands in.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { fire } from "iii-effect-adapters/testing/schedule";
import { test } from "vitest";

import { backendContracts } from "../src/backend.ts";
import { listFunctions } from "../src/backends.ts";
import { backfill } from "../src/backfill.ts";
import { deliver, get, list, NotRaised, search } from "../src/contracts.ts";
import { deliverLive, onMessageLive } from "../src/events.ts";
import type { Message } from "../src/model.ts";
import {
  accountsListLive,
  chatsListLive,
  getLive,
  listLive,
  searchLive,
} from "../src/reads.ts";
import { settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";
import { migrate } from "../src/store.ts";

const b = backendContracts("alpha");

/** A message of the stand-in's network, in its own ids, sent `minute` minutes into 1 Dec. */
const said = (
  chat: string,
  id: string,
  minute: number,
  text: string
): Message => ({
  account: "acc",
  attachments: [],
  chat,
  from_me: false,
  id,
  kind: "text",
  reactions: [],
  sender: { id: "ada", name: "Ada" },
  sent_at: new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString(),
  text,
});

const defaults: Settings = {
  attachmentHours: 24,
  backendSeconds: 5,
  backfillDays: 36_500,
  backfillPages: 10,
  historyPage: 3,
  mostFileMegabytes: 10,
  sendsPerHour: 60,
  sendsPerMinute: 6,
};

/**
 * The hub's history on a fresh database, with `alpha` serving `chats` (each chat's messages,
 * oldest first) in pages of three, newest first, its cursor the number of messages already given.
 */
const setup = (
  chats: Record<string, Message[]>,
  options: { readonly settings?: Partial<Settings> } = {}
) => {
  /** What the backend was asked, by function, with the cursor a page was asked from. */
  const asked: { cursor: string | undefined; id: string }[] = [];
  const events: WideEvent[] = [];
  const database = databaseInMemory();
  const chosen: Settings = { ...defaults, ...options.settings };
  const seen = (id: string, input: { readonly cursor?: string }) =>
    asked.push({ cursor: input.cursor, id });
  const backend = [
    implement(b.accounts, () =>
      Effect.succeed({
        accounts: [
          {
            backend: "alpha",
            id: "acc",
            network: "WhatsApp",
            status: "connected" as const,
          },
        ],
      })
    ),
    implement(b.chats, (input) => {
      seen(b.chats.id, input);
      return Effect.succeed({
        chats: Object.keys(chats).map((id) => ({
          account: "acc",
          id,
          kind: "direct" as const,
          last_activity: chats[id]?.at(-1)?.sent_at ?? "2026-12-01T00:00:00Z",
          network: "WhatsApp",
          participant_count: 2,
          participants: [],
          title: id,
          unread_count: 0,
        })),
        has_more: false,
      });
    }),
    implement(b.list, (input) => {
      seen(b.list.id, input);
      const all = (chats[input.chat] ?? []).toReversed();
      const from = input.cursor === undefined ? 0 : Number(input.cursor);
      const page = all.slice(from, from + 3);
      const more = from + 3 < all.length;
      return Effect.succeed(
        more
          ? { has_more: true, messages: page, older: String(from + 3) }
          : { has_more: false, messages: page }
      );
    }),
    implement(b.get, (input) => {
      seen(b.get.id, {});
      const found = chats[input.chat]?.find(
        (each) => each.id === input.message
      );
      return found === undefined
        ? Effect.die("no such message")
        : Effect.succeed({ message: found });
    }),
    implement(b.search, (input) => {
      seen(b.search.id, input);
      return Effect.succeed({ has_more: false, messages: [] });
    }),
  ];
  const live = Layer.mergeAll(
    serve(
      deliverLive,
      onMessageLive,
      listLive,
      getLive,
      searchLive,
      chatsListLive,
      accountsListLive,
      implement(listFunctions, () =>
        Effect.succeed({
          functions: [{ function_id: "messages-alpha::accounts::list" }],
        })
      ),
      ...backend
    ),
    backfill.layer
  ).pipe(
    Layer.provideMerge(sqlClient()),
    Layer.provideMerge(database.layer),
    Layer.provide(settings.of(chosen)),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "messages-alpha" },
        name: "messages",
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  type Provided = Layer.Success<typeof live>;
  const run = async <A, E>(effect: Effect.Effect<A, E, Provided>) =>
    await Effect.runPromise(
      Effect.andThen(Effect.orDie(migrate), Effect.orDie(effect)).pipe(
        Effect.provide(live)
      )
    );
  const attempt = async <A, E>(effect: Effect.Effect<A, E, Provided>) =>
    await Effect.runPromise(
      Effect.andThen(Effect.orDie(migrate), Effect.result(effect)).pipe(
        Effect.provide(live)
      )
    );
  const askedFor = (id: string) => asked.filter((each) => each.id === id);
  const rows = (chat: string) =>
    database.main
      .prepare(
        "SELECT id, text, deleted FROM messages WHERE chat = ? ORDER BY sent_ms"
      )
      .all(chat)
      .map((row) => ({ ...row }));
  return { askedFor, asked, attempt, database, events, rows, run };
};

const handed = (kind: "new" | "edited" | "deleted", message: string) => ({
  event: {
    account: "acc",
    chat: "room",
    event_id: `${kind}/room/${message}`,
    from_me: false,
    kind,
    message_id: message,
    network: "WhatsApp",
    sent_at: "2026-12-01T10:05:00Z",
  },
});

test("migrating an empty database creates the tables and the word index once", async () => {
  const { database, run } = setup({});
  const again = await run(migrate);
  // The first run (in `run`) applied it; the second finds nothing to do.
  assert.deepEqual(again, []);
  const tables = database.main
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
    )
    .all()
    .map((row) => row.name);
  for (const table of [
    "accounts",
    "chats",
    "messages",
    "messages_migrations",
    "messages_text",
  ]) {
    assert.ok(tables.includes(table), `${table} in ${tables.join(", ")}`);
  }
});

test("a delivered message is fetched once and stored before its event; reads then come from the store", async () => {
  const room = [said("room", "m1", 5, "the parcel came")];
  const { askedFor, events, rows, run } = setup({ room });
  const answer = await run(call(deliver, handed("new", "m1")));
  assert.equal(answer.event_id, "alpha:new/room/m1");
  assert.equal(askedFor(b.get.id).length, 1);
  assert.deepEqual(rows("alpha:room"), [
    { deleted: 0, id: "m1", text: "the parcel came" },
  ]);
  const raised = events.filter(
    (event) => event.action === "messages::on-message"
  );
  assert.equal(raised.length, 1);
  // The event and the wide events stay ids only.
  assert.ok(!JSON.stringify(events).includes("the parcel came"));
  const got = await run(call(get, { chat: "alpha:room", message: "m1" }));
  assert.equal(got.message.text, "the parcel came");
  assert.equal(got.message.chat, "alpha:room");
  assert.equal(askedFor(b.get.id).length, 1);
  const found = await run(call(search, { query: "parcel" }));
  assert.deepEqual(
    found.messages.map((each) => each.id),
    ["m1"]
  );
  assert.equal(askedFor(b.search.id).length, 0);
});

test("an edit replaces the stored text and its words; a deletion keeps the row without its content", async () => {
  const first = said("room", "m1", 5, "see you at noon");
  const room = [first];
  const { rows, run } = setup({ room });
  await run(call(deliver, handed("new", "m1")));
  room[0] = {
    ...first,
    edited_at: "2026-12-01T10:06:00Z",
    text: "see you at one",
  };
  await run(call(deliver, handed("edited", "m1")));
  const edited = await run(call(get, { chat: "alpha:room", message: "m1" }));
  assert.equal(edited.message.text, "see you at one");
  const before = await run(call(search, { query: "noon" }));
  assert.equal(before.messages.length, 0);
  const after = await run(call(search, { query: "one" }));
  assert.equal(after.messages.length, 1);
  await run(call(deliver, handed("deleted", "m1")));
  assert.deepEqual(rows("alpha:room"), [{ deleted: 1, id: "m1", text: null }]);
  const gone = await run(call(get, { chat: "alpha:room", message: "m1" }));
  assert.equal(gone.message.deleted, true);
  assert.equal(gone.message.text, undefined);
  const unsaid = await run(call(search, { query: "one" }));
  assert.equal(unsaid.messages.length, 0);
  // A late copy of the message does not bring its content back.
  await run(call(deliver, handed("new", "m1")));
  assert.deepEqual(rows("alpha:room"), [{ deleted: 1, id: "m1", text: null }]);
});

const history = (chat: string, count: number) =>
  Array.from({ length: count }, (_, index) =>
    said(chat, `m${index + 1}`, index, `note ${index + 1}`)
  );

test("the backfill lists a new account's chats, pages their history within its budget, and resumes from the store's cursor", async () => {
  const { askedFor, rows, run } = setup(
    { room: history("room", 7) },
    { settings: { backfillPages: 2 } }
  );
  const firstRun = await run(fire(backfill));
  assert.equal(firstRun.ran, true);
  // One page of the account's chats, then one of the room's history: the budget of two.
  assert.equal(askedFor(b.chats.id).length, 1);
  assert.equal(rows("alpha:room").length, 3);
  await run(fire(backfill));
  assert.equal(rows("alpha:room").length, 6);
  await run(fire(backfill));
  assert.equal(rows("alpha:room").length, 7);
  // The account's chats were listed to the end once; each history page started where the last stopped.
  assert.equal(askedFor(b.chats.id).length, 1);
  assert.deepEqual(
    askedFor(b.list.id).map((each) => each.cursor),
    [undefined, "3", "6"]
  );
  // Complete: a fourth run asks the backend for nothing more.
  await run(fire(backfill));
  assert.equal(askedFor(b.list.id).length, 3);
});

test("the backfill stops a chat at backfillDays; a reader paging back still reads further through", async () => {
  const { askedFor, rows, run } = setup(
    { room: history("room", 7) },
    { settings: { backfillDays: 1, historyPage: 6 } }
  );
  await run(fire(backfill));
  await run(fire(backfill));
  // Its first page is older than a day already, so the backfill asks for no second one.
  assert.equal(rows("alpha:room").length, 3);
  assert.equal(askedFor(b.list.id).length, 1);
  const page = await run(call(list, { chat: "alpha:room" }));
  assert.equal(page.messages.length, 6);
  assert.equal(askedFor(b.list.id).length, 2);
});

test("a chat never read goes through its backend once; then list pages it from the store, both ways", async () => {
  const { askedFor, run } = setup(
    { room: history("room", 5) },
    { settings: { backfillPages: 0 } }
  );
  const newest = await run(call(list, { chat: "alpha:room" }));
  assert.deepEqual(
    newest.messages.map((each) => each.id),
    ["m5", "m4", "m3"]
  );
  assert.equal(newest.has_more, true);
  assert.equal(askedFor(b.list.id).length, 1);
  assert.ok(newest.older !== undefined);
  // Paging back past what the store holds reads the backend's next page, once, and keeps it.
  const older = await run(
    call(list, { chat: "alpha:room", cursor: newest.older })
  );
  assert.deepEqual(
    older.messages.map((each) => each.id),
    ["m2", "m1"]
  );
  assert.equal(older.has_more, false);
  assert.equal(askedFor(b.list.id).length, 2);
  // Everything is stored now: reading it again, either way, asks the backend nothing.
  const again = await run(call(list, { chat: "alpha:room" }));
  assert.deepEqual(
    again.messages.map((each) => each.id),
    ["m5", "m4", "m3"]
  );
  assert.ok(older.newer !== undefined);
  const forward = await run(
    call(list, { chat: "alpha:room", cursor: older.newer, direction: "newer" })
  );
  assert.deepEqual(
    forward.messages.map((each) => each.id),
    ["m5", "m4", "m3"]
  );
  assert.equal(askedFor(b.list.id).length, 2);
});

test("search reads the store: words, sender, time, one chat, and pages by its own cursor", async () => {
  const { askedFor, run } = setup(
    {
      room: history("room", 5),
      other: [said("other", "x1", 30, "a note elsewhere")],
    },
    {
      settings: { backfillPages: 0 },
    }
  );
  const newest = await run(call(list, { chat: "alpha:room" }));
  assert.ok(newest.older !== undefined);
  await run(call(list, { chat: "alpha:room", cursor: newest.older }));
  await run(call(list, { chat: "alpha:other" }));
  const everywhere = await run(call(search, { limit: 4, query: "note" }));
  assert.deepEqual(
    everywhere.messages.map((each) => each.id),
    ["x1", "m5", "m4", "m3"]
  );
  assert.equal(everywhere.has_more, true);
  assert.ok(everywhere.older !== undefined);
  const rest = await run(
    call(search, { cursor: everywhere.older, limit: 4, query: "note" })
  );
  assert.deepEqual(
    rest.messages.map((each) => each.id),
    ["m2", "m1"]
  );
  const inRoom = await run(
    call(search, { chat: "alpha:room", query: "note 3" })
  );
  assert.deepEqual(
    inRoom.messages.map((each) => each.id),
    ["m3"]
  );
  const before = await run(
    call(search, { before: "2026-12-01T10:02:00Z", from: "ada" })
  );
  assert.deepEqual(
    before.messages.map((each) => each.id),
    ["m2", "m1"]
  );
  const mine = await run(call(search, { from: "me" }));
  assert.equal(mine.messages.length, 0);
  assert.equal(askedFor(b.search.id).length, 0);
});

test("a delivery whose message cannot be fetched is not raised, and the backend is told it did not land", async () => {
  const { attempt, events, rows } = setup({ room: [] });
  const result = await attempt(call(deliver, handed("new", "m1")));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotRaised);
  assert.equal(result.failure.code, "not_stored");
  assert.equal(result.failure.landed, "no");
  assert.deepEqual(rows("alpha:room"), []);
  assert.deepEqual(
    events.filter((event) => event.action === "messages::on-message"),
    []
  );
});
