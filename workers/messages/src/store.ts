// The message history: one PostgreSQL database on iii's `database` worker (the connection
// MESSAGES_DATABASE names; with none named the history is off and none of this runs), reached
// through Effect's SqlClient. It is the system of record for reads: what backends delivered,
// what reads went through to a backend for, and what the backfill paged in. Ids are the hub's
// (`<backend>:<native>`) for accounts and chats; a message is its chat and the network's id
// within it, as everywhere in the hub. Each message keeps its whole answer (`body`, JSONB) beside
// the columns reads filter on, and its words in a tsvector with a GIN index for search. A deleted
// message keeps its row with its content gone.
//
// What the worker binds: a JSON number as an integer, a string as text, an array or object as
// JSON. So times are epoch milliseconds in BIGINT columns, bound as numbers (never bigints, Dates
// or decimal strings), and nothing is bytea. BIGINT comes back as a decimal string.
import { Effect, flow, Schema } from "effect";
import { Migrator, SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql";

import { storedSender } from "./display.ts";
import { split } from "./ids.ts";
import { mediaIn } from "./media.ts";
import { Message } from "./model.ts";
import type { Chat, Person } from "./model.ts";

/** Where a chat's history stands: never read, being paged back, paused at backfillDays, or all of it. */
export type History = "none" | "paging" | "reached" | "complete";

const MIGRATIONS = {
  "1_history": Effect.gen(function* historyTables() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE accounts (id TEXT PRIMARY KEY, backend TEXT NOT NULL, network TEXT, chats TEXT NOT NULL DEFAULT 'none' CHECK (chats IN ('none', 'paging', 'complete')), chats_cursor TEXT, seen_ms BIGINT NOT NULL)`;
    yield* sql`CREATE TABLE chats (id TEXT PRIMARY KEY, account TEXT, backend TEXT NOT NULL, network TEXT, last_activity TEXT, history TEXT NOT NULL DEFAULT 'none' CHECK (history IN ('none', 'paging', 'reached', 'complete')), history_cursor TEXT, seen_ms BIGINT NOT NULL)`;
    yield* sql`CREATE INDEX chats_by_history ON chats (history, last_activity)`;
    // `words` is the text as search reads it (accents taken off); `search` is its tsvector.
    yield* sql`CREATE TABLE messages (n BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, chat TEXT NOT NULL, id TEXT NOT NULL, account TEXT NOT NULL, backend TEXT NOT NULL, sender_id TEXT NOT NULL, sender_label TEXT, from_me BOOLEAN NOT NULL, words TEXT, kind TEXT NOT NULL, sent_at TEXT NOT NULL, sent_ms BIGINT NOT NULL, edited_at TEXT, deleted BOOLEAN NOT NULL DEFAULT FALSE, pending BOOLEAN NOT NULL DEFAULT FALSE, media TEXT NOT NULL, reactions JSONB NOT NULL, attachments JSONB NOT NULL, body JSONB NOT NULL, stored_ms BIGINT NOT NULL, search TSVECTOR GENERATED ALWAYS AS (to_tsvector('simple', coalesce(words, ''))) STORED, UNIQUE (chat, id))`;
    yield* sql`CREATE INDEX messages_by_chat ON messages (chat, sent_ms, n)`;
    yield* sql`CREATE INDEX messages_by_account ON messages (account, sent_ms, n)`;
    yield* sql`CREATE INDEX messages_by_time ON messages (sent_ms, n)`;
    yield* sql`CREATE INDEX messages_by_words ON messages USING GIN (search)`;
  }),
};

/**
 * Creates or updates the tables with Effect's Migrator, which on PostgreSQL locks its table and
 * runs every pending migration in one transaction. Each is recorded once; a retry after a
 * rollback can run its body again. Run in the background from the start (history-state.ts); the
 * store is used only once it worked.
 */
export const migrate = Migrator.make({})({
  loader: Migrator.fromRecord(MIGRATIONS),
  table: "messages_migrations",
});

/**
 * What went wrong, in words that hold nothing stored: PostgreSQL's own message can quote a row
 * (`Failing row contains (…)`), and a decoding failure can quote the message it read.
 */
export const whatFailed = (error: SqlError.SqlError | Schema.SchemaError) =>
  error._tag === "SqlError"
    ? `the database refused it (${error.reason._tag})`
    : "a stored message did not read back as one";

/** The kinds of media a message has, as search filters on them: `,image,link,`, or empty. */
const mediaOf = (message: Message) => {
  const kinds = mediaIn(message);
  return kinds.size === 0 ? "" : `,${[...kinds].toSorted().join(",")},`;
};

const MARKS = /\p{M}/gu;

/** Text as search compares it: accents taken off, so `café` and `cafe` are one word. */
export const foldWords = (text: string) =>
  text.normalize("NFKD").replaceAll(MARKS, "");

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

/** A BIGINT as the worker answers it, a decimal string, read as a number only while it is exact. */
export const Exact = Schema.NumberFromString.check(Schema.isInt());

const encodeBody = Schema.encodeEffect(Message);
// Older rows can predate display-name filtering at the backend boundary.
export const decodeBody = flow(
  Schema.decodeUnknownEffect(Message),
  Effect.map((message) => ({
    ...message,
    sender: storedSender(message.sender),
  }))
);

/** A transaction PostgreSQL gave up on for another's sake: run again whole, never in part. */
const conflicted = (error: SqlError.SqlError | Schema.SchemaError) =>
  error._tag === "SqlError" &&
  (error.reason._tag === "SerializationError" ||
    error.reason._tag === "DeadlockError");

/** How many times a transaction that lost to another is run again. */
const CONFLICT_RETRIES = 3;

/**
 * Keeps one message the hub tagged, its account and chat recorded as seen. A message stored
 * deleted stays deleted: a later copy of it changes nothing.
 */
const upsertOne = (backend: string, given: Message) =>
  Effect.gen(function* upserting() {
    const sql = yield* SqlClient.SqlClient;
    const message = given.deleted === true ? withoutContent(given) : given;
    const at = Date.now();
    const body = yield* encodeBody(message);
    yield* sql`INSERT INTO accounts ${sql.insert({ backend, id: message.account, seen_ms: at })} ON CONFLICT (id) DO NOTHING`;
    yield* sql`INSERT INTO chats ${sql.insert({ account: message.account, backend, id: message.chat, seen_ms: at })} ON CONFLICT (id) DO UPDATE SET account = COALESCE(chats.account, excluded.account)`;
    const row = {
      account: message.account,
      attachments: body.attachments,
      backend,
      body,
      chat: message.chat,
      deleted: message.deleted === true,
      edited_at: message.edited_at ?? null,
      from_me: message.from_me,
      id: message.id,
      kind: message.kind,
      media: mediaOf(message),
      pending: message.status === "pending",
      reactions: body.reactions,
      sender_id: message.sender.id,
      sender_label: labelOf(message.sender),
      sent_at: message.sent_at,
      sent_ms: timeOf(message.sent_at),
      stored_ms: at,
      words: message.text === undefined ? null : foldWords(message.text),
    };
    yield* sql`INSERT INTO messages ${sql.insert(row)} ON CONFLICT (chat, id) DO UPDATE SET account = excluded.account, attachments = excluded.attachments, body = excluded.body, deleted = excluded.deleted, edited_at = excluded.edited_at, from_me = excluded.from_me, kind = excluded.kind, media = excluded.media, pending = excluded.pending, reactions = excluded.reactions, sender_id = excluded.sender_id, sender_label = excluded.sender_label, sent_at = excluded.sent_at, sent_ms = excluded.sent_ms, stored_ms = excluded.stored_ms, words = excluded.words WHERE NOT messages.deleted`;
  });

/**
 * Keeps messages of one backend, all or none. PostgreSQL runs it SERIALIZABLE; one that lost to
 * another writer is run again whole, a few times.
 */
export const keepMessages = (backend: string, messages: readonly Message[]) =>
  Effect.gen(function* keeping() {
    if (messages.length === 0) {
      return;
    }
    const sql = yield* SqlClient.SqlClient;
    yield* sql
      .withTransaction(
        Effect.forEach(messages, (message) => upsertOne(backend, message), {
          discard: true,
        })
      )
      .pipe(Effect.retry({ times: CONFLICT_RETRIES, while: conflicted }));
  });

const StoredRow = Schema.Struct({
  body: Schema.Unknown,
  pending: Schema.Boolean,
});
const decodeStored = Schema.decodeUnknownEffect(StoredRow);

/** One stored message of a chat, by the network's id; none when the store has none. */
export const storedMessage = (chat: string, id: string) =>
  Effect.gen(function* finding() {
    const sql = yield* SqlClient.SqlClient;
    const rows =
      yield* sql`SELECT body, pending FROM messages WHERE chat = ${chat} AND id = ${id}`;
    const [found] = rows;
    if (found === undefined) {
      return;
    }
    const row = yield* decodeStored(found);
    return { message: yield* decodeBody(row.body), pending: row.pending };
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
    const at = Date.now();
    for (const each of accounts) {
      yield* sql`INSERT INTO accounts ${sql.insert({ backend: each.backend, id: each.id, network: each.network, seen_ms: at })} ON CONFLICT (id) DO UPDATE SET network = excluded.network`;
    }
  });

/** Chats a listing gave, recorded with their network and latest activity; their history waits for the backfill. */
export const recordChats = (chats: readonly Chat[]) =>
  Effect.gen(function* recording() {
    const sql = yield* SqlClient.SqlClient;
    const at = Date.now();
    for (const each of chats) {
      const { backend } = yield* split(each.id).pipe(Effect.orDie);
      yield* sql`INSERT INTO chats ${sql.insert({ account: each.account, backend, id: each.id, last_activity: each.last_activity ?? null, network: each.network, seen_ms: at })} ON CONFLICT (id) DO UPDATE SET account = excluded.account, network = excluded.network, last_activity = excluded.last_activity`;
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
    yield* sql`INSERT INTO chats ${sql.insert({ account: account ?? null, backend, id: chat, seen_ms: Date.now() })} ON CONFLICT (id) DO NOTHING`;
    const moved = yield* sql<{
      readonly id: string;
    }>`UPDATE chats SET history = ${to.history}::text, history_cursor = ${to.cursor ?? null}::text WHERE id = ${chat} AND history_cursor IS NOT DISTINCT FROM ${from.cursor ?? null}::text RETURNING id`;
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
    }>`SELECT id, account, history_cursor FROM chats WHERE history IN ('none', 'paging') ORDER BY last_activity DESC NULLS LAST, id LIMIT ${most}`;
  });

/** Accounts whose chats the backfill has not listed to the end. */
export const accountsToBackfill = (most: number) =>
  Effect.gen(function* listing() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{
      readonly chats_cursor: string | null;
      readonly id: string;
    }>`SELECT id, chats_cursor FROM accounts WHERE chats != 'complete' ORDER BY seen_ms, id LIMIT ${most}`;
  });

/** Moves an account's listing of chats on. */
export const moveAccount = (
  account: string,
  to: { readonly done: boolean; readonly cursor: string | undefined }
) =>
  Effect.gen(function* moving() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE accounts SET chats = ${to.done ? "complete" : "paging"}::text, chats_cursor = ${to.cursor ?? null}::text WHERE id = ${account}`;
  });

const Named = Schema.Struct({ network: Schema.NullOr(Schema.String) });
const decodeNetworks = Schema.decodeUnknownEffect(Schema.Array(Named));

/** A chat's network as the store has it, its own or its account's; none when neither is known. */
export const chatNetwork = (chat: string) =>
  Effect.gen(function* finding() {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* decodeNetworks(
      yield* sql`SELECT COALESCE(chats.network, accounts.network) AS network FROM chats LEFT JOIN accounts ON accounts.id = chats.account WHERE chats.id = ${chat}`
    );
    return row?.network ?? undefined;
  });

/** An account's network as the store has it; none when it does not know. */
export const accountNetwork = (account: string) =>
  Effect.gen(function* finding() {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* decodeNetworks(
      yield* sql`SELECT network FROM accounts WHERE id = ${account}`
    );
    return row?.network ?? undefined;
  });

/** The chat of a stored message that holds an attachment; none when no message does. */
export const attachmentChat = (attachment: string) =>
  Effect.gen(function* finding() {
    const { backend } = yield* split(attachment).pipe(Effect.orDie);
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{
      readonly chat: string;
    }>`SELECT chat FROM messages WHERE backend = ${backend} AND media != '' AND attachments @> ${JSON.stringify([{ id: attachment }])}::text::jsonb LIMIT 1`;
    return row?.chat;
  });

/** Every network the store has chats of. */
export const networksHeld = Effect.gen(function* listing() {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* decodeNetworks(
    yield* sql`SELECT DISTINCT COALESCE(chats.network, accounts.network) AS network FROM chats LEFT JOIN accounts ON accounts.id = chats.account`
  );
  return rows.flatMap(({ network }) => (network === null ? [] : [network]));
});

/** The backends with a stored account whose network is not known yet: a message came first. */
export const backendsUnnamed = Effect.gen(function* listing() {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly backend: string;
  }>`SELECT DISTINCT backend FROM accounts WHERE network IS NULL ORDER BY backend`;
  return rows.map(({ backend }) => backend);
});

/** Only messages of chats on these networks; a chat whose network is not known is left out. */
export const onNetworks = (networks: readonly string[]) =>
  Effect.gen(function* filtering() {
    const sql = yield* SqlClient.SqlClient;
    return networks.length === 0
      ? sql`FALSE`
      : sql`chat IN (SELECT chats.id FROM chats LEFT JOIN accounts ON accounts.id = chats.account WHERE COALESCE(chats.network, accounts.network) IN ${sql.in(networks)})`;
  });
