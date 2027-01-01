// The message history on the database stand-in (PostgreSQL, in PGlite): what a backend delivers is fetched
// once and stored before the event; edits and deletions change the row; the backfill pages a
// chat's history and resumes from the store's cursor; list, get and search answer from the store;
// a chat never read goes through its backend once. One backend, `alpha`, stands in.
import assert from "node:assert/strict";

import { Effect, Layer, Predicate } from "effect";
import { SqlClient } from "effect/sql";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { fire } from "iii-effect-adapters/testing/schedule";
import { onTestFinished, test } from "vitest";

import { backendContracts } from "../src/backend.ts";
import { listFunctions } from "../src/backends.ts";
import { backfill, fillGapsNow, gapTurn } from "../src/backfill.ts";
import { deliver, get, list, NotRaised, search } from "../src/contracts.ts";
import { deliverLive, onMessageLive } from "../src/events.ts";
import { historyLayer, historyReady } from "../src/history-state.ts";
import { BackendUnavailable, BadId } from "../src/model.ts";
import type { Message } from "../src/model.ts";
import { knownLayer } from "../src/networks.ts";
import {
  accountsListLive,
  chatsListLive,
  getLive,
  listLive,
  searchLive,
} from "../src/reads.ts";
import { settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";
import { keepMessages, migrate, moveHistory } from "../src/store.ts";
import { chatOnWhatsApp } from "./support/chat.ts";
import { postgresInMemory } from "./support/postgres.ts";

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
  agentsMayRead: {
    otherNetworks: false,
    signal: true,
    telegram: false,
    whatsapp: true,
    x: true,
  },
  attachmentHours: 24,
  backendSeconds: 5,
  backfillDays: 36_500,
  backfillPages: 10,
  historyGapDeletions: 100,
  historyGaps: 1000,
  historyPage: 3,
  historyRetryMostSeconds: 300,
  historyRetrySeconds: 5,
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
  const network = {
    /** Whether the newest page of a chat holds reactions alone, so no message. */
    reactionsFirst: false,
    /** The chats nothing can be read of: the bridge of their network does not answer. */
    silent: new Set<string>(),
  };
  const answering = (chat: string) =>
    network.silent.has(chat)
      ? Effect.fail(
          new BackendUnavailable({
            backend: "alpha",
            reason: "WhatsApp did not answer just now",
          })
        )
      : Effect.void;
  /** What the backend was asked, by function, with the cursor a page was asked from. */
  const asked: { cursor: string | undefined; id: string }[] = [];
  const events: WideEvent[] = [];
  const database = postgresInMemory();
  onTestFinished(database.close);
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
    chatOnWhatsApp(b),
    implement(b.list, (input) => {
      seen(b.list.id, input);
      if (network.reactionsFirst && input.cursor === undefined) {
        return Effect.succeed({ has_more: true, messages: [], older: "0" });
      }
      const all = (chats[input.chat] ?? []).toReversed();
      const from = input.cursor === undefined ? 0 : Number(input.cursor);
      const page = all.slice(from, from + 3);
      const more = from + 3 < all.length;
      return answering(input.chat).pipe(
        Effect.as(
          more
            ? { has_more: true, messages: page, older: String(from + 3) }
            : { has_more: false, messages: page }
        )
      );
    }),
    implement(b.get, (input) => {
      seen(b.get.id, {});
      const found = chats[input.chat]?.find(
        (each) => each.id === input.message
      );
      return found === undefined
        ? Effect.die("no such message")
        : answering(input.chat).pipe(Effect.as({ message: found }));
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
    Layer.provideMerge(historyLayer("messages", fillGapsNow)),
    Layer.provideMerge(knownLayer),
    Layer.provideMerge(sqlClient({ dialect: "postgres" })),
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
      Effect.andThen(historyReady, Effect.orDie(effect)).pipe(
        Effect.provide(live)
      )
    );
  const attempt = async <A, E>(effect: Effect.Effect<A, E, Provided>) =>
    await Effect.runPromise(
      Effect.andThen(historyReady, Effect.result(effect)).pipe(
        Effect.provide(live)
      )
    );
  const askedFor = (id: string) => asked.filter((each) => each.id === id);
  /** What the database holds of a chat's messages, read directly. */
  const rows = async (chat: string) => {
    const db = await database.pg;
    const read = await db.query<{
      deleted: boolean;
      id: string;
      text: string | null;
    }>(
      "SELECT id, body->>'text' AS text, deleted FROM messages WHERE chat = $1 ORDER BY sent_ms, n",
      [chat]
    );
    return read.rows.map((row) => ({ ...row }));
  };
  /** How many messages of a chat the database holds. */
  const stored = async (chat: string) => {
    const held = await rows(chat);
    return held.length;
  };
  return {
    askedFor,
    asked,
    attempt,
    database,
    events,
    network,
    rows,
    run,
    stored,
  };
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
  const db = await database.pg;
  const tables = await db.query<{ name: string }>(
    "SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename"
  );
  assert.deepEqual(
    tables.rows.map((row) => row.name),
    ["accounts", "chats", "messages", "messages_migrations"]
  );
  // Words are a generated tsvector of the folded text, under a GIN index.
  const index = await db.query<{ definition: string }>(
    "SELECT indexdef AS definition FROM pg_indexes WHERE indexname = 'messages_by_words'"
  );
  assert.match(index.rows[0]?.definition ?? "", /USING gin \(search\)/u);
});

test("a delivered message is fetched once and stored before its event; reads then come from the store", async () => {
  const room = [said("room", "m1", 5, "the parcel came")];
  const { askedFor, events, rows, run } = setup({ room });
  const answer = await run(call(deliver, handed("new", "m1")));
  assert.equal(answer.event_id, "alpha:new/room/m1");
  assert.equal(askedFor(b.get.id).length, 1);
  assert.deepEqual(await rows("alpha:room"), [
    { deleted: false, id: "m1", text: "the parcel came" },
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

test("one of the person's own messages is read as it is now, though nobody handed its edit over", async () => {
  const first = { ...said("room", "m1", 5, "see you at noon"), from_me: true };
  const room = [first];
  const { rows, run } = setup({ room });
  await run(call(deliver, handed("new", "m1")));
  room[0] = { ...first, text: "see you at one" };
  const read = await run(call(get, { chat: "alpha:room", message: "m1" }));
  assert.equal(read.message.text, "see you at one");
  assert.deepEqual(await rows("alpha:room"), [
    { deleted: false, id: "m1", text: "see you at one" },
  ]);
  // A backend that no longer has it leaves what is stored.
  room.length = 0;
  const kept = await run(call(get, { chat: "alpha:room", message: "m1" }));
  assert.equal(kept.message.text, "see you at one");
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
  assert.deepEqual(await rows("alpha:room"), [
    { deleted: true, id: "m1", text: null },
  ]);
  const gone = await run(call(get, { chat: "alpha:room", message: "m1" }));
  assert.equal(gone.message.deleted, true);
  assert.equal(gone.message.text, undefined);
  const unsaid = await run(call(search, { query: "one" }));
  assert.equal(unsaid.messages.length, 0);
  // A late copy of the message does not bring its content back.
  await run(call(deliver, handed("new", "m1")));
  assert.deepEqual(await rows("alpha:room"), [
    { deleted: true, id: "m1", text: null },
  ]);
});

const history = (chat: string, count: number) =>
  Array.from({ length: count }, (_, index) =>
    said(chat, `m${index + 1}`, index, `note ${index + 1}`)
  );

test("the backfill lists a new account's chats, pages their history within its budget, and resumes from the store's cursor", async () => {
  const { askedFor, run, stored } = setup(
    { room: history("room", 7) },
    { settings: { backfillPages: 2 } }
  );
  const firstRun = await run(fire(backfill));
  assert.equal(firstRun.ran, true);
  // One page of the account's chats, then one of the room's history: the budget of two.
  assert.equal(askedFor(b.chats.id).length, 1);
  assert.equal(await stored("alpha:room"), 3);
  await run(fire(backfill));
  assert.equal(await stored("alpha:room"), 6);
  await run(fire(backfill));
  assert.equal(await stored("alpha:room"), 7);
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
  const { askedFor, run, stored } = setup(
    { room: history("room", 7) },
    { settings: { backfillDays: 1, historyPage: 6 } }
  );
  await run(fire(backfill));
  await run(fire(backfill));
  // Its first page is older than a day already, so the backfill asks for no second one.
  assert.equal(await stored("alpha:room"), 3);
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
  assert.deepEqual(await rows("alpha:room"), []);
  assert.deepEqual(
    events.filter((event) => event.action === "messages::on-message"),
    []
  );
});

/** The ids of a page's messages, in order. */
const ids = (page: { readonly messages: readonly Message[] }) =>
  page.messages.map((each) => each.id);

/** A message as the hub keeps it: its chat and account in the hub's ids. */
const kept = (
  id: string,
  minute: number,
  text: string,
  chat = "room"
): Message => ({
  ...said(`alpha:${chat}`, id, minute, text),
  account: "alpha:acc",
});

test("get, list and search hide a UUID sender name already stored in history", async () => {
  const { run } = setup({});
  const id = "dddddddd-1111-4000-8000-444444444444";
  const prior = { ...kept("m1", 5, "parcel"), sender: { id, name: id } };
  // Seed the old body directly, without going through the hub's backend mapping.
  await run(keepMessages("alpha", [prior]));
  const got = await run(call(get, { chat: prior.chat, message: prior.id }));
  const listed = await run(call(list, { chat: prior.chat }));
  const found = await run(call(search, { query: "parcel", from: id }));
  for (const item of [got.message, listed.messages[0], found.messages[0]]) {
    assert.equal(item?.sender.id, id);
    assert.notEqual(item.sender.name, id);
    assert.equal(item.text, prior.text);
  }
});

test("history drops generated sender names but keeps real names and handles", async () => {
  const { database, run } = setup({});
  await run(migrate);
  const db = await database.pg;
  const sender = { id: "@signal_ghost:example.org", phone: "+15550123" };
  // Seed pre-filter rows without passing through the current write path, beside the account and
  // chat every stored message has.
  await db.query(
    "INSERT INTO accounts (id, backend, seen_ms) VALUES ('alpha:acc', 'alpha', 1)"
  );
  await db.query(
    "INSERT INTO chats (id, account, backend, seen_ms) VALUES ('alpha:room', 'alpha:acc', 'alpha', 1)"
  );
  await Promise.all(
    ["a Signal contact", "a contact", "A Contact"].map(async (name, index) => {
      const body = {
        ...kept(`m${index}`, index, "parcel"),
        sender: { ...sender, name },
      };
      return await db.query(
        `INSERT INTO messages (chat, id, account, backend, sender_id, sender_label, from_me, words, kind, sent_at, sent_ms, media, reactions, attachments, body, stored_ms)
       VALUES ($1, $2, $3, 'alpha', $4, $5, false, 'parcel', 'text', $6, $7, '', '[]', '[]', $8, $7)`,
        [
          body.chat,
          body.id,
          body.account,
          sender.id,
          name,
          body.sent_at,
          Date.parse(body.sent_at),
          JSON.stringify(body),
        ]
      );
    })
  );
  const got = await run(call(get, { chat: "alpha:room", message: "m0" }));
  assert.deepEqual(got.message.sender, sender);
  const listed = await run(call(list, { chat: "alpha:room" }));
  const found = await run(call(search, { query: "parcel", from: sender.id }));
  for (const { messages } of [listed, found]) {
    assert.deepEqual(
      messages.map((item) => item.sender),
      [{ ...sender, name: "A Contact" }, sender, sender]
    );
  }
});

test("search finds a word through the tsvector's GIN index, accents and case aside", async () => {
  const { database, run } = setup({});
  await run(
    keepMessages("alpha", [
      kept("m1", 1, "Le café est fermé"),
      kept("m2", 2, "the cafeteria opens at nine"),
    ])
  );
  const cafe = await run(call(search, { query: "CAFE" }));
  // Whole words: `cafeteria` is not `cafe`.
  assert.deepEqual(
    cafe.messages.map((each) => each.id),
    ["m1"]
  );
  const closed = await run(call(search, { query: "fermé café" }));
  assert.deepEqual(
    closed.messages.map((each) => each.id),
    ["m1"]
  );
  const none = await run(call(search, { query: "café nine" }));
  assert.deepEqual(none.messages, []);
  // The search is the indexed column's, and PostgreSQL can answer it from the GIN index alone.
  assert.ok(
    database.bound.some(({ sql }) =>
      sql.includes("search @@ plainto_tsquery('simple'")
    )
  );
  const db = await database.pg;
  await db.exec("SET enable_seqscan = off");
  const plan = await db.query<{ "QUERY PLAN": string }>(
    "EXPLAIN SELECT n FROM messages WHERE search @@ plainto_tsquery('simple', 'cafe')"
  );
  assert.match(
    plan.rows.map((row) => row["QUERY PLAN"]).join("\n"),
    /Index Scan on messages_by_words/u
  );
});

test("the same message kept twice is one row holding its latest copy", async () => {
  const { run } = setup({});
  await run(keepMessages("alpha", [kept("m1", 5, "first words")]));
  await run(keepMessages("alpha", [kept("m1", 5, "second words")]));
  const counted = await run(
    Effect.gen(function* counting() {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql<{
        readonly count: unknown;
      }>`SELECT count(*) AS count FROM messages WHERE chat = ${"alpha:room"}`;
    })
  );
  // count(*) is a BIGINT: the worker answers it as an exact string.
  assert.deepEqual(counted, [{ count: "1" }]);
  const got = await run(call(get, { chat: "alpha:room", message: "m1" }));
  assert.equal(got.message.text, "second words");
  const found = await run(call(search, { query: "first" }));
  assert.deepEqual(found.messages, []);
});

test("a BIGINT past 2^53 is refused as unreadable, never rounded; so is a cursor naming one", async () => {
  const { attempt, database, run } = setup({});
  await run(keepMessages("alpha", [kept("m1", 5, "an ordinary time")]));
  await run(
    moveHistory(
      "alpha:room",
      "alpha:acc",
      { cursor: undefined },
      { cursor: undefined, history: "complete" }
    )
  );
  const db = await database.pg;
  // 2^53 + 1, which a JavaScript number cannot hold.
  await db.exec(
    "UPDATE messages SET sent_ms = 9007199254740993 WHERE id = 'm1'"
  );
  const read = await attempt(call(list, { chat: "alpha:room" }));
  assert.ok(
    read._tag === "Failure" && read.failure instanceof BackendUnavailable,
    "the read fails"
  );
  assert.match(read.failure.reason, /did not read back/u);
  const far = Buffer.from(
    JSON.stringify({ history: { at: 2 ** 60, n: 1 } })
  ).toString("base64url");
  const paged = await attempt(call(list, { chat: "alpha:room", cursor: far }));
  assert.ok(paged._tag === "Failure" && paged.failure instanceof BadId);
});

test("pages hold still: ties on the time keep one order, and a message arriving between pages moves nothing", async () => {
  const { run } = setup({}, { settings: { historyPage: 2 } });
  // Five messages sent in the same minute, kept in this order.
  await run(
    keepMessages(
      "alpha",
      ["a", "b", "c", "d", "e"].map((id) => kept(id, 7, `tie ${id}`))
    )
  );
  await run(
    moveHistory(
      "alpha:room",
      "alpha:acc",
      { cursor: undefined },
      { cursor: undefined, history: "complete" }
    )
  );
  const first = await run(call(search, { limit: 2, query: "tie" }));
  const listed = await run(call(list, { chat: "alpha:room" }));
  // One arrives in the same minute between pages: it sorts above every cursor given out.
  await run(keepMessages("alpha", [kept("f", 7, "tie f")]));
  assert.ok(first.older !== undefined && listed.older !== undefined);
  const second = await run(
    call(search, { cursor: first.older, limit: 2, query: "tie" })
  );
  assert.ok(second.older !== undefined);
  const third = await run(
    call(search, { cursor: second.older, limit: 2, query: "tie" })
  );
  assert.deepEqual([first, second, third].map(ids), [
    ["e", "d"],
    ["c", "b"],
    ["a"],
  ]);
  assert.equal(third.has_more, false);
  const back = await run(
    call(list, { chat: "alpha:room", cursor: listed.older })
  );
  assert.deepEqual(
    [ids(listed), ids(back)],
    [
      ["e", "d"],
      ["c", "b"],
    ]
  );
  // Forward from the newest message read: only what arrived after it.
  assert.ok(listed.newer !== undefined);
  const newer = await run(
    call(list, { chat: "alpha:room", cursor: listed.newer, direction: "newer" })
  );
  assert.deepEqual(ids(newer), ["f"]);
});

test("every parameter binds as the worker binds it: no bigint, Date or bytes, times as exact numbers", async () => {
  const room = [said("room", "m1", 5, "the parcel came")];
  const { attempt, database, run } = setup(
    { room, other: history("other", 4) },
    { settings: { backfillPages: 3 } }
  );
  await run(fire(backfill));
  await run(call(deliver, handed("new", "m1")));
  await run(call(deliver, handed("deleted", "m1")));
  const page = await run(call(list, { chat: "alpha:other" }));
  assert.ok(page.older !== undefined);
  await run(call(list, { chat: "alpha:other", cursor: page.older }));
  await run(
    call(search, {
      after: "2026-12-01T09:00:00Z",
      before: "2026-12-02T00:00:00Z",
      from: "others",
      media: "any",
      query: "note",
    })
  );
  assert.ok(database.bound.some(({ type }) => type === "int8"));
  // The adapter turns a bigint, a Date or bytes into a string before the wire, and the worker
  // writes a string bound as a number, a time or bytes wrongly: none may reach those types.
  for (const { sql, type, value } of database.bound) {
    const where = `${type} bound ${String(value)} in ${sql}`;
    assert.ok(
      !["bytea", "date", "timestamp", "timestamptz"].includes(type),
      where
    );
    assert.ok(
      !(
        Predicate.isBigInt(value) ||
        Predicate.isDate(value) ||
        Predicate.isUint8Array(value)
      ),
      where
    );
    if (["int2", "int4", "int8"].includes(type)) {
      assert.ok(value === null || Number.isSafeInteger(value), where);
    }
  }
  // The stand-in refuses what the worker would write wrongly, and takes its cast.
  const wrong = await attempt(
    Effect.gen(function* binding() {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.unsafe("SELECT $1::int8 AS n", ["12345678"]);
    })
  );
  assert.equal(wrong._tag, "Failure");
  const cast = await run(
    Effect.gen(function* binding() {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.unsafe("SELECT $1::text::bigint AS n", ["12345678"]);
    })
  );
  assert.deepEqual(cast, [{ n: "12345678" }]);
});

test("a transaction that loses to another is run again whole", async () => {
  const room = [said("room", "m1", 5, "the parcel came")];
  const { database, rows, run } = setup({ room });
  let before = 0;
  await run(
    Effect.andThen(
      Effect.sync(() => {
        // After this run's migration, whose own transaction would take the conflict.
        before = database.calls.length;
        database.conflictCommits(1);
      }),
      call(deliver, handed("new", "m1"))
    )
  );
  const during = database.calls.slice(before);
  assert.equal(
    during.filter((id) => id === "database::beginTransaction").length,
    2
  );
  assert.equal(
    during.filter((id) => id === "database::commitTransaction").length,
    2
  );
  assert.deepEqual(await rows("alpha:room"), [
    { deleted: false, id: "m1", text: "the parcel came" },
  ]);
});

test("a message whose network does not answer is raised all the same, and read once it does", async () => {
  const room = [said("room", "m1", 5, "the parcel came")];
  const { events, network, rows, run } = setup({ room });
  await run(
    Effect.gen(function* silence() {
      network.silent.add("room");
      yield* call(deliver, handed("new", "m1"));
      assert.equal(
        events.filter((event) => event.action === "messages::on-message")
          .length,
        1
      );
      assert.deepEqual(
        yield* Effect.promise(async () => await rows("alpha:room")),
        []
      );
      // Nothing of the chat was ever read: a search in it says so, never that nothing matches.
      const unread = yield* Effect.flip(
        call(search, { chat: "alpha:room", query: "parcel" })
      );
      assert.ok(unread instanceof BackendUnavailable, JSON.stringify(unread));
      assert.equal(unread.reason, "WhatsApp did not answer just now");
      network.silent.clear();
      network.reactionsFirst = true;
      yield* fire(backfill);
      const held = yield* Effect.promise(async () => await rows("alpha:room"));
      assert.deepEqual(
        held.map(({ id }) => id),
        ["m1"]
      );
    })
  );
});

/** How many of the gaps waiting so many runs of the backfill try, when each fails. */
const tried = (pages: number, waiting: number, runs: number) => {
  const seen = new Set<number>();
  for (let turn = 0; turn < runs; turn += 1) {
    const { first, mayFail } = gapTurn(pages, waiting, turn * 600_000);
    for (let next = 0; next < mayFail; next += 1) {
      seen.add((first + next) % waiting);
    }
  }
  return seen.size;
};

test("chats that stay silent leave half the backfill to the others, and each is tried in time", async () => {
  const silent = ["s1", "s2", "s3", "s4"];
  const { network, run, stored } = setup(
    {
      ...Object.fromEntries(
        silent.map((chat) => [chat, [said(chat, "m1", 5, "waits")]])
      ),
      other: [said("other", "m1", 9, "the parcel came")],
    },
    { settings: { backfillPages: 4 } }
  );
  await run(
    Effect.gen(function* waiting() {
      for (const chat of silent) {
        network.silent.add(chat);
        const { event } = handed("new", "m1");
        yield* call(deliver, {
          event: { ...event, chat, event_id: `new/${chat}/m1` },
        });
      }
      yield* fire(backfill);
      yield* fire(backfill);
      assert.equal(
        yield* Effect.promise(async () => await stored("alpha:other")),
        1
      );
    })
  );
  assert.equal(tried(4, 4, 2), 4);
  assert.equal(tried(4, 5, 3), 5);
  assert.equal(tried(1, 4, 8), 4);
  // One page a run: every second run is the others'.
  assert.deepEqual(
    [0, 1, 2, 3].map((turn) => gapTurn(1, 4, turn * 600_000).mayFail),
    [0, 1, 0, 1]
  );
});

test("a store failure says what failed without the row PostgreSQL quotes", async () => {
  const room = [said("room", "m1", 5, "a secret plan")];
  const { attempt, database, events, run } = setup({ room });
  await run(Effect.void);
  const db = await database.pg;
  // PostgreSQL's refusal quotes the failing row: `Failing row contains (…, a secret plan, …)`.
  await db.exec(
    "ALTER TABLE messages ADD CONSTRAINT no_secrets CHECK (words NOT LIKE '%secret%')"
  );
  const result = await attempt(call(deliver, handed("new", "m1")));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotRaised);
  assert.equal(result.failure.code, "not_stored");
  assert.match(result.failure.reason, /ConstraintError/u);
  assert.ok(!JSON.stringify(result.failure).includes("secret plan"));
  // The hub's own wide events; the stand-in's are the database worker's own log.
  const hubs = events.filter(
    (event) => !String(event.action).startsWith("database::")
  );
  assert.ok(hubs.length > 0);
  assert.ok(!JSON.stringify(hubs).includes("secret plan"));
});
