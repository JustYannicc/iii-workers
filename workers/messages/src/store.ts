// The message history: one SQLite database on iii's `database` worker (the connection
// MESSAGES_DATABASE names, `messages` unless set), reached through Effect's SqlClient. It is the
// system of record for reads: what backends delivered, what reads went through to a backend for,
// and what the backfill paged in. Ids are the hub's (`<backend>:<native>`) for accounts and chats;
// a message is its chat and the network's id within it, as everywhere in the hub. Each message
// keeps its whole answer (`body`) beside the columns reads filter on, and its text in an FTS5
// index for search. A deleted message keeps its row with its content gone.
import { Effect, Schema } from "effect";
import { Migrator, SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql";

import { split } from "./ids.ts";
import { BackendUnavailable, Message } from "./model.ts";
import type { Chat, Person } from "./model.ts";

/** Where a chat's history stands: never read, being paged back, paused at backfillDays, or all of it. */
export type History = "none" | "paging" | "reached" | "complete";

const MIGRATIONS = {
  "1_history": Effect.gen(function* historyTables() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE accounts (id TEXT PRIMARY KEY, backend TEXT NOT NULL, network TEXT, chats TEXT NOT NULL DEFAULT 'none' CHECK (chats IN ('none', 'paging', 'complete')), chats_cursor TEXT, seen_at TEXT NOT NULL)`;
    yield* sql`CREATE TABLE chats (id TEXT PRIMARY KEY, account TEXT, backend TEXT NOT NULL, network TEXT, last_activity TEXT, history TEXT NOT NULL DEFAULT 'none' CHECK (history IN ('none', 'paging', 'reached', 'complete')), history_cursor TEXT, seen_at TEXT NOT NULL)`;
    yield* sql`CREATE INDEX chats_by_history ON chats (history, last_activity)`;
    yield* sql`CREATE TABLE messages (n INTEGER PRIMARY KEY, chat TEXT NOT NULL, id TEXT NOT NULL, account TEXT NOT NULL, backend TEXT NOT NULL, sender_id TEXT NOT NULL, sender_label TEXT, from_me INTEGER NOT NULL, text TEXT, kind TEXT NOT NULL, sent_at TEXT NOT NULL, sent_ms INTEGER NOT NULL, edited_at TEXT, deleted INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 0, media TEXT NOT NULL, reactions TEXT NOT NULL, attachments TEXT NOT NULL, body TEXT NOT NULL, stored_at TEXT NOT NULL, UNIQUE (chat, id))`;
    yield* sql`CREATE INDEX messages_by_chat ON messages (chat, sent_ms, n)`;
    yield* sql`CREATE INDEX messages_by_account ON messages (account, sent_ms, n)`;
    yield* sql`CREATE INDEX messages_by_time ON messages (sent_ms, n)`;
    // The text again, indexed for words; its rowid is the message's n.
    yield* sql`CREATE VIRTUAL TABLE messages_text USING fts5(text, tokenize = 'unicode61 remove_diacritics 2')`;
  }),
};

/** Creates or updates the tables; each migration runs once. Run before anything is served. */
export const migrate = Migrator.make({})({
  loader: Migrator.fromRecord(MIGRATIONS),
  table: "messages_migrations",
});

/** A store that cannot be read or written, as the reads' failures say it. */
export const storeFailed = (error: SqlError.SqlError | Schema.SchemaError) =>
  new BackendUnavailable({
    backend: "history",
    reason: `the message history could not be read or written: ${error.message}`,
  });

const now = () => new Date().toISOString();

const LINK = /https?:\/\//iu;
const MEDIA_OF = {
  audio: "file",
  file: "file",
  image: "image",
  sticker: "image",
  video: "video",
  voice: "file",
} as const;

/** The kinds of media a message has, as search filters on them: `,image,link,`, or empty. */
const mediaOf = (message: Message) => {
  const kinds = new Set<string>(
    message.attachments.map((each) => MEDIA_OF[each.kind])
  );
  if (message.text !== undefined && LINK.test(message.text)) {
    kinds.add("link");
  }
  return kinds.size === 0 ? "" : `,${[...kinds].toSorted().join(",")},`;
};

const labelOf = (person: Person) =>
  person.name ?? person.username ?? person.phone ?? person.email ?? null;

/** A deleted message as the store keeps it: the ids and when, nothing it said or carried. */
export const withoutContent = (message: Message): Message => {
  const { text: _text, reply_to: _reply, ...kept } = message;
  return { ...kept, attachments: [], deleted: true, reactions: [] };
};

const timeOf = (at: string) => {
  const parsed = Date.parse(at);
  return Number.isNaN(parsed) ? 0 : parsed;
};

const encodeBody = Schema.encodeEffect(Schema.fromJsonString(Message));
export const decodeBody = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Message)
);

/** SQLite leaves freed pages' bytes in the file; with this on it overwrites them as it frees them. */
const overwriteFreed = Effect.gen(function* overwriteFreedRun() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.unsafe("PRAGMA secure_delete = ON");
});

/**
 * Keeps one message the hub tagged, its account and chat recorded as seen. A message stored
 * deleted stays deleted: a later copy of it changes nothing.
 */
const upsertOne = (backend: string, given: Message) =>
  Effect.gen(function* upserting() {
    const sql = yield* SqlClient.SqlClient;
    const message = given.deleted === true ? withoutContent(given) : given;
    const at = now();
    const body = yield* encodeBody(message);
    yield* sql`INSERT INTO accounts ${sql.insert({ backend, id: message.account, seen_at: at })} ON CONFLICT (id) DO NOTHING`;
    yield* sql`INSERT INTO chats ${sql.insert({ account: message.account, backend, id: message.chat, seen_at: at })} ON CONFLICT (id) DO UPDATE SET account = COALESCE(chats.account, excluded.account)`;
    const row = {
      account: message.account,
      attachments: JSON.stringify(message.attachments),
      backend,
      body,
      chat: message.chat,
      deleted: message.deleted === true ? 1 : 0,
      edited_at: message.edited_at ?? null,
      from_me: message.from_me ? 1 : 0,
      id: message.id,
      kind: message.kind,
      media: mediaOf(message),
      pending: message.status === "pending" ? 1 : 0,
      reactions: JSON.stringify(message.reactions),
      sender_id: message.sender.id,
      sender_label: labelOf(message.sender),
      sent_at: message.sent_at,
      sent_ms: timeOf(message.sent_at),
      stored_at: at,
      text: message.text ?? null,
    };
    const written = yield* sql<{
      readonly n: number;
    }>`INSERT INTO messages ${sql.insert(row)} ON CONFLICT (chat, id) DO UPDATE SET account = excluded.account, attachments = excluded.attachments, body = excluded.body, deleted = excluded.deleted, edited_at = excluded.edited_at, from_me = excluded.from_me, kind = excluded.kind, media = excluded.media, pending = excluded.pending, reactions = excluded.reactions, sender_id = excluded.sender_id, sender_label = excluded.sender_label, sent_at = excluded.sent_at, sent_ms = excluded.sent_ms, stored_at = excluded.stored_at, text = excluded.text WHERE messages.deleted = 0 RETURNING n`;
    const [kept] = written;
    if (kept === undefined) {
      return;
    }
    yield* sql`DELETE FROM messages_text WHERE rowid = ${kept.n}`;
    if (row.text !== null && row.deleted === 0) {
      yield* sql`INSERT INTO messages_text (rowid, text) VALUES (${kept.n}, ${row.text})`;
    }
  });

/** Keeps messages of one backend, all or none. */
export const keepMessages = (backend: string, messages: readonly Message[]) =>
  Effect.gen(function* keeping() {
    if (messages.length === 0) {
      return;
    }
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(
      Effect.gen(function* all() {
        // An edit or a deletion frees the old text's bytes: overwrite them.
        yield* overwriteFreed;
        for (const message of messages) {
          yield* upsertOne(backend, message);
        }
      })
    );
  });

/** One stored message of a chat, by the network's id; none when the store has none. */
export const storedMessage = (chat: string, id: string) =>
  Effect.gen(function* finding() {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      readonly body: string;
      readonly pending: number;
    }>`SELECT body, pending FROM messages WHERE chat = ${chat} AND id = ${id}`;
    const [row] = rows;
    if (row === undefined) {
      return;
    }
    return { message: yield* decodeBody(row.body), pending: row.pending === 1 };
  });

/** What the network said went away: the row keeps its ids and loses its content. */
export const forget = (backend: string, chat: string, id: string) =>
  Effect.gen(function* forgetting() {
    const stored = yield* storedMessage(chat, id);
    if (stored === undefined) {
      return false;
    }
    yield* keepMessages(backend, [{ ...stored.message, deleted: true }]);
    return true;
  });

/** Accounts a backend reports, recorded as seen; the backfill then pages their chats. */
export const recordAccounts = (
  accounts: readonly {
    readonly backend: string;
    readonly id: string;
    readonly network: string;
  }[]
) =>
  Effect.gen(function* recording() {
    const sql = yield* SqlClient.SqlClient;
    const at = now();
    for (const each of accounts) {
      yield* sql`INSERT INTO accounts ${sql.insert({ backend: each.backend, id: each.id, network: each.network, seen_at: at })} ON CONFLICT (id) DO UPDATE SET network = excluded.network`;
    }
  });

/** Chats a listing gave, recorded with their network and latest activity; their history waits for the backfill. */
export const recordChats = (chats: readonly Chat[]) =>
  Effect.gen(function* recording() {
    const sql = yield* SqlClient.SqlClient;
    const at = now();
    for (const each of chats) {
      const { backend } = yield* split(each.id).pipe(Effect.orDie);
      yield* sql`INSERT INTO chats ${sql.insert({ account: each.account, backend, id: each.id, last_activity: each.last_activity ?? null, network: each.network, seen_at: at })} ON CONFLICT (id) DO UPDATE SET account = excluded.account, network = excluded.network, last_activity = excluded.last_activity`;
    }
  });

/** Where a chat's history stands, and the backend's cursor to page further back from. */
export const historyOf = (chat: string) =>
  Effect.gen(function* reading() {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      readonly history: History;
      readonly history_cursor: string | null;
    }>`SELECT history, history_cursor FROM chats WHERE id = ${chat}`;
    const [row] = rows;
    return {
      cursor: row?.history_cursor ?? undefined,
      history: row?.history ?? "none",
    };
  });

/**
 * Moves a chat's history on, only from where the caller read it: two that paged the same chat at
 * once do not move its cursor back. Answers whether it moved.
 */
export const moveHistory = (
  chat: string,
  account: string | undefined,
  from: { readonly cursor: string | undefined },
  to: { readonly history: History; readonly cursor: string | undefined }
) =>
  Effect.gen(function* moving() {
    const sql = yield* SqlClient.SqlClient;
    const { backend } = yield* split(chat).pipe(Effect.orDie);
    yield* sql`INSERT INTO chats ${sql.insert({ account: account ?? null, backend, id: chat, seen_at: now() })} ON CONFLICT (id) DO NOTHING`;
    const moved = yield* sql<{
      readonly id: string;
    }>`UPDATE chats SET history = ${to.history}, history_cursor = ${to.cursor ?? null} WHERE id = ${chat} AND history_cursor IS ${from.cursor ?? null} RETURNING id`;
    return moved.length > 0;
  });

/** Chats whose history the backfill still pages, newest activity first. */
export const chatsToBackfill = (most: number) =>
  Effect.gen(function* listing() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{
      readonly account: string;
      readonly history_cursor: string | null;
      readonly id: string;
    }>`SELECT id, account, history_cursor FROM chats WHERE history IN ('none', 'paging') ORDER BY last_activity IS NULL, last_activity DESC LIMIT ${most}`;
  });

/** Accounts whose chats the backfill has not listed to the end. */
export const accountsToBackfill = (most: number) =>
  Effect.gen(function* listing() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{
      readonly chats_cursor: string | null;
      readonly id: string;
    }>`SELECT id, chats_cursor FROM accounts WHERE chats != 'complete' ORDER BY seen_at LIMIT ${most}`;
  });

/** Moves an account's listing of chats on. */
export const moveAccount = (
  account: string,
  to: { readonly done: boolean; readonly cursor: string | undefined }
) =>
  Effect.gen(function* moving() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE accounts SET chats = ${to.done ? "complete" : "paging"}, chats_cursor = ${to.cursor ?? null} WHERE id = ${account}`;
  });
