// The index: one SQLite file the worker owns. Conversations and their messages as imported,
// SQLite's full-text index over titles and messages (kept by triggers, so it can never disagree
// with the rows), and the passages that are embedded for search by meaning, with their vectors
// once they have them. A conversation is replaced whole when an import brings a changed copy.
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { NotKept } from "./contracts/shapes.ts";
import { asRole } from "./history.ts";
import type { Conversation, Message, Source } from "./history.ts";
import {
  addColumns,
  filterSql,
  metaText,
  num,
  numOrNull,
  text,
  setMeta,
  STORE_VERSION,
  stored,
  TABLES,
  transaction,
} from "./tables.ts";
import type { Filter, Stored } from "./tables.ts";
import { passagesOf, vectorsOf } from "./vectors.ts";
import { searchText, snippetOf } from "./words.ts";
import type { TextSearch } from "./words.ts";

export interface Batch {
  readonly added: readonly string[];
  readonly changed: readonly string[];
  /** Stored copies that stayed, the one handed in being worse. */
  readonly kept: number;
  readonly unchanged: number;
  readonly messages: number;
}

export interface SourceStatus {
  readonly source: Source;
  readonly conversations: number;
  readonly messages: number;
  readonly newest: number | null;
  readonly lastImport: {
    readonly at: number;
    readonly file: string;
    readonly kept: number | null;
    readonly notKept: NotKept | null;
    readonly notRemoved: number | null;
    readonly skipped: number | null;
  } | null;
}

/** One import, as the index records it: the last one of each source. */
export interface Imported {
  readonly source: Source;
  readonly file: string;
  /** Unix milliseconds. */
  readonly at: number;
  /** When its export was uploaded (Unix milliseconds), or null when the source did not say. */
  readonly uploadedAt: number | null;
  readonly kept: number;
  readonly notKept: NotKept;
  readonly notRemoved: number;
  readonly skipped: number;
}

/** Where the newest upload that began to go in is kept, for each source. */
const UPLOAD = "upload:";

/** Where it is kept when a source was last emptied; without a source's name, when all were. */
const EMPTIED = "emptied:";

const digestOf = (conversation: Conversation) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        conversation.title,
        conversation.createdAt,
        conversation.updatedAt,
        conversation.url,
        conversation.archived,
        conversation.messages,
      ])
    )
    .digest("base64url");

export const openStore = (location: string) => {
  if (location !== ":memory:") {
    mkdirSync(path.dirname(location), { recursive: true });
  }
  const db = new DatabaseSync(location);
  // A deleted row's bytes are overwritten, not left in free pages: forgetting a conversation
  // must leave nothing of it on disk.
  db.exec(
    "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;"
  );
  db.exec(TABLES);
  addColumns(db);
  // The same for the full-text indexes: a deleted row's words leave the index at once, instead
  // of lingering in older segments until a merge (FTS5's secure-delete, kept in its config).
  db.exec(
    "INSERT INTO message_text (message_text, rank) VALUES ('secure-delete', 1); INSERT INTO title_text (title_text, rank) VALUES ('secure-delete', 1);"
  );
  /** Writes the log back into the file and empties it, so no deleted page survives in the log. */
  const flush = () => {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  };
  const version = metaText(db, "version");
  if (version === null) {
    setMeta(db, "version", String(STORE_VERSION));
  } else if (Number(version) !== STORE_VERSION) {
    db.close();
    throw new Error(
      `${location} was written by store version ${version}; this worker reads ${STORE_VERSION}`
    );
  }

  const insertConversation = db.prepare(
    `INSERT INTO conversations (source, id, title, created_at, updated_at, url, archived, messages, digest)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertMessage = db.prepare(
    "INSERT INTO messages (conversation, seq, id, role, created_at, text) VALUES (?, ?, ?, ?, ?, ?)"
  );
  const insertPassage = db.prepare(
    "INSERT INTO passages (conversation, first_seq, text) VALUES (?, ?, ?)"
  );

  const add = (
    conversation: Conversation,
    digest: string,
    passageSize: number
  ) => {
    const { lastInsertRowid } = insertConversation.run(
      conversation.source,
      conversation.id,
      conversation.title,
      conversation.createdAt,
      conversation.updatedAt,
      conversation.url,
      conversation.archived ? 1 : 0,
      conversation.messages.length,
      digest
    );
    const key = Number(lastInsertRowid);
    for (const [seq, message] of conversation.messages.entries()) {
      insertMessage.run(
        key,
        seq,
        message.id,
        message.role,
        message.createdAt,
        message.text
      );
    }
    for (const passage of passagesOf(conversation, passageSize)) {
      insertPassage.run(key, passage.firstSeq, passage.text);
    }
  };

  return {
    close: () => {
      db.close();
    },

    /** One conversation's stored record, of `source` or of whichever holds the id; or null. */
    conversation: (source: Source | null, id: string): Stored | null => {
      const row =
        source === null
          ? db
              .prepare(
                "SELECT * FROM conversations WHERE id = ? ORDER BY updated_at DESC LIMIT 1"
              )
              .get(id)
          : db
              .prepare(
                "SELECT * FROM conversations WHERE source = ? AND id = ?"
              )
              .get(source, id);
      return row === undefined ? null : stored(row);
    },

    /** Records by key, in the order given; keys no longer stored are left out. */
    conversations: (keys: readonly number[]): readonly Stored[] => {
      if (keys.length === 0) {
        return [];
      }
      const rows = db
        .prepare(
          `SELECT * FROM conversations WHERE key IN (${keys.map(() => "?").join(", ")})`
        )
        .all(...keys);
      const byKey = new Map(rows.map((row) => [num(row, "key"), stored(row)]));
      return keys.flatMap((key) => {
        const found = byKey.get(key);
        return found === undefined ? [] : [found];
      });
    },

    /** Newest first by last activity. */
    list: (filter: Filter, offset: number, limit: number) => {
      const where = filterSql(filter, "c");
      const total = db
        .prepare(`SELECT count(*) AS n FROM conversations c WHERE ${where.sql}`)
        .get(...where.values);
      const rows = db
        .prepare(
          `SELECT * FROM conversations c WHERE ${where.sql}
           ORDER BY c.updated_at DESC, c.key DESC LIMIT ? OFFSET ?`
        )
        .all(...where.values, limit, offset);
      return { rows: rows.map(stored), total: num(total, "n") };
    },

    // Messages of one conversation, oldest first, one at a time so a caller can stop early.
    *messages(key: number, offset: number, limit: number): Generator<Message> {
      const rows = db
        .prepare(
          "SELECT id, role, created_at, text FROM messages WHERE conversation = ? ORDER BY seq LIMIT ? OFFSET ?"
        )
        .iterate(key, limit, offset);
      for (const row of rows) {
        yield {
          createdAt: numOrNull(row, "created_at"),
          id: text(row, "id"),
          role: asRole(text(row, "role")),
          text: text(row, "text"),
        };
      }
    },

    /** Where a message sits in its conversation, or null. */
    position: (key: number, messageId: string): number | null => {
      const row = db
        .prepare("SELECT seq FROM messages WHERE conversation = ? AND id = ?")
        .get(key, messageId);
      return row === undefined ? null : num(row, "seq");
    },

    /**
     * Puts conversations in: new ones added, changed ones replaced whole, the same ones left
     * alone. A worse copy never replaces the one that is there, whatever made it so: one of which a
     * part could not be read, an older one, or one with fewer messages than its other versions
     * account for. One batch is one transaction.
     */
    put: (conversations: readonly Conversation[], passageSize: number): Batch =>
      transaction(db, () => {
        const find = db.prepare(
          "SELECT key, digest, messages, updated_at FROM conversations WHERE source = ? AND id = ?"
        );
        const remove = db.prepare("DELETE FROM conversations WHERE key = ?");
        const added: string[] = [];
        const changed: string[] = [];
        let kept = 0;
        let unchanged = 0;
        let messages = 0;
        for (const conversation of conversations) {
          messages += conversation.messages.length;
          const digest = digestOf(conversation);
          const before = find.get(conversation.source, conversation.id);
          if (before !== undefined && text(before, "digest") === digest) {
            unchanged += 1;
            continue;
          }
          const lost = num(before, "messages") - conversation.messages.length;
          if (
            before !== undefined &&
            (conversation.incomplete === true ||
              conversation.updatedAt < num(before, "updated_at") ||
              lost > (conversation.otherVersions ?? 0))
          ) {
            kept += 1;
            continue;
          }
          if (before === undefined) {
            added.push(conversation.id);
          } else {
            remove.run(num(before, "key"));
            changed.push(conversation.id);
          }
          add(conversation, digest, passageSize);
        }
        return { added, changed, kept, messages, unchanged };
      }),

    /**
     * The conversations of a source whose ids are not in `seen`, by key, how many it has in all, and
     * when the newest was last active.
     */
    missing: (source: Source, seen: ReadonlySet<string>) => {
      const rows = db
        .prepare(
          "SELECT key, id, updated_at FROM conversations WHERE source = ? ORDER BY updated_at DESC"
        )
        .all(source);
      return {
        keys: rows.flatMap((row) =>
          seen.has(text(row, "id")) ? [] : [num(row, "key")]
        ),
        newest: num(rows[0], "updated_at"),
        stored: rows.length,
      };
    },

    /** Removes these conversations, all of them or none. */
    remove: (keys: readonly number[]) => {
      transaction(db, () => {
        const remove = db.prepare("DELETE FROM conversations WHERE key = ?");
        for (const key of keys) {
          remove.run(key);
        }
      });
    },

    /** Removes one conversation and all it holds (messages, words, passages), off the disk. */
    forget: (key: number) => {
      db.prepare("DELETE FROM conversations WHERE key = ?").run(key);
      flush();
    },

    /**
     * Removes every conversation of `source` (every source when null) and its import records,
     * off the disk, and keeps when; how many conversations it removed.
     */
    forgetAll: (source: Source | null, now: number): number => {
      const removed = transaction(db, () => {
        setMeta(db, `${EMPTIED}${source ?? ""}`, String(now));
        const count = num(
          source === null
            ? db.prepare("SELECT count(*) AS n FROM conversations").get()
            : db
                .prepare(
                  "SELECT count(*) AS n FROM conversations WHERE source = ?"
                )
                .get(source),
          "n"
        );
        if (source === null) {
          db.exec(
            `DELETE FROM conversations; DELETE FROM imports; DELETE FROM meta WHERE key LIKE '${UPLOAD}%';`
          );
        } else {
          db.prepare("DELETE FROM conversations WHERE source = ?").run(source);
          db.prepare("DELETE FROM imports WHERE source = ?").run(source);
          db.prepare("DELETE FROM meta WHERE key = ?").run(
            `${UPLOAD}${source}`
          );
        }
        return count;
      });
      flush();
      return removed;
    },

    /**
     * Whether a source was emptied since `startedAt` (Unix milliseconds). A time still to come is a
     * clock that was wrong, and says nothing.
     */
    wasEmptiedSince: (source: Source, startedAt: number, now: number) =>
      [EMPTIED, `${EMPTIED}${source}`].some((key) => {
        const at = Number(metaText(db, key) ?? -1);
        return startedAt <= at && at <= now;
      }),

    /** The sources the index holds conversations or an import of. */
    sources: (): readonly Source[] =>
      db
        .prepare(
          "SELECT source FROM conversations UNION SELECT source FROM imports ORDER BY source"
        )
        .all()
        .map((row) => text(row, "source")),

    /** Records an import, in place of the one before it of the same source. */
    recordImport: ({
      at,
      file,
      kept,
      notKept,
      notRemoved,
      skipped,
      source,
      uploadedAt,
    }: Imported) => {
      db.prepare(
        `INSERT OR REPLACE INTO imports
           (source, at, file, uploaded_at, skipped, files_left, versions_left, tool_texts_left,
            kept, not_removed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        source,
        at,
        file,
        uploadedAt,
        skipped,
        notKept.files,
        notKept.otherVersions,
        notKept.toolTexts,
        kept,
        notRemoved
      );
    },

    /**
     * Keeps that an export uploaded then began to go in, so an older one stays out although this
     * worker restarts before the import ends.
     */
    noteUpload: (source: Source, uploadedAt: number) => {
      setMeta(db, `${UPLOAD}${source}`, String(uploadedAt));
    },

    /**
     * When the newest export of a source that went in, or began to, was uploaded (Unix
     * milliseconds): never later than its import, whatever its date says, and when it was imported
     * where that is not known. Null before any. A time still to come is a clock that was wrong, and
     * says nothing.
     */
    lastUpload: (source: Source, now: number): number | null => {
      const imported = numOrNull(
        db
          .prepare(
            "SELECT min(coalesce(uploaded_at, at), at) AS at FROM imports WHERE source = ?"
          )
          .get(source),
        "at"
      );
      const begun = metaText(db, `${UPLOAD}${source}`);
      const past = [imported, begun === null ? null : Number(begun)].flatMap(
        (at) => (at !== null && at <= now ? [at] : [])
      );
      return past.length === 0 ? null : Math.max(...past);
    },

    status: (sources: readonly Source[]): readonly SourceStatus[] =>
      sources.map((source) => {
        const counts = db
          .prepare(
            "SELECT count(*) AS n, coalesce(sum(messages), 0) AS m, max(updated_at) AS newest FROM conversations WHERE source = ?"
          )
          .get(source);
        const last = db
          .prepare("SELECT * FROM imports WHERE source = ?")
          .get(source);
        return {
          conversations: num(counts, "n"),
          lastImport:
            last === undefined
              ? null
              : {
                  at: num(last, "at"),
                  file: text(last, "file"),
                  kept: numOrNull(last, "kept"),
                  notKept:
                    numOrNull(last, "files_left") === null
                      ? null
                      : {
                          files: num(last, "files_left"),
                          otherVersions: num(last, "versions_left"),
                          toolTexts: num(last, "tool_texts_left"),
                        },
                  notRemoved: numOrNull(last, "not_removed"),
                  skipped: numOrNull(last, "skipped"),
                },
          messages: num(counts, "m"),
          newest: numOrNull(counts, "newest"),
          source,
        };
      }),

    /** When the newest import of these sources ran (Unix milliseconds), or null before any. */
    lastImportAt: (sources: readonly Source[] | null): number | null =>
      numOrNull(
        sources === null
          ? db.prepare("SELECT max(at) AS at FROM imports").get()
          : db
              .prepare(
                `SELECT max(at) AS at FROM imports WHERE source IN (${sources.map(() => "?").join(", ")})`
              )
              .get(...sources),
        "at"
      ),

    searchText: (expression: string, options: TextSearch) =>
      searchText(db, expression, options),

    snippetOf: (expression: string, message: number, snippetWords: number) =>
      snippetOf(db, expression, message, snippetWords),

    ...vectorsOf(db),
  };
};

export type Store = ReturnType<typeof openStore>;
