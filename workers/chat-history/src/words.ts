// Search by words: SQLite's full-text index over titles and messages, each query word matched
// as a word's start, accents ignored.
import type { DatabaseSync } from "node:sqlite";

import { filterSql, num, text } from "./tables.ts";
import type { Filter } from "./tables.ts";

export interface TextHit {
  readonly key: number;
  readonly inTitle: boolean;
  /** The best matching message (its row), null for a title-only match: see `snippetOf`. */
  readonly message: number | null;
}

/**
 * Words of a query as an FTS5 expression: each word a quoted prefix, all of them (`and`) or any
 * (`or`). Null when the query has no word.
 */
export const matchExpression = (
  query: string,
  join: "and" | "or"
): string | null => {
  const words = query.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0) {
    return null;
  }
  return words
    .slice(0, 32)
    .map((word) => `"${word}"*`)
    .join(join === "and" ? " " : " OR ");
};

/** What narrows a search by words and how much it returns. */
export interface TextSearch {
  readonly filter: Filter;
  readonly limit: number;
  /** Words a snippet shows; the settings keep it between 4 and 64. */
  readonly snippetWords: number;
}

/**
 * Full-text search: conversations whose title or a message holds the words, titles first, then
 * by their best message's rank. Each conversation counts once however many of its messages
 * match, so one long chat never crowds the others out. Each word matches as a word's start.
 */
export const searchText = (
  db: DatabaseSync,
  expression: string,
  { filter, limit }: TextSearch
): readonly TextHit[] => {
  const where = filterSql(filter, "c");
  const titles = db
    .prepare(
      `SELECT c.key FROM title_text JOIN conversations c ON c.key = title_text.rowid
       WHERE title_text MATCH ? AND ${where.sql}
       ORDER BY bm25(title_text), c.updated_at DESC LIMIT ?`
    )
    .all(expression, ...where.values, limit)
    .map((row) => num(row, "key"));
  // The best message of each conversation in one scan: the titled conversations' first (they
  // lead the hits whatever their rank), then the best of the rest.
  const titled = new Set(titles);
  const titleList =
    titles.length === 0 ? "NULL" : titles.map(() => "?").join(", ");
  const best = db
    .prepare(
      `WITH ranked AS (
         SELECT m.conversation AS key, m.rowid AS message, bm25(message_text) AS rank
         FROM message_text JOIN messages m ON m.rowid = message_text.rowid
         JOIN conversations c ON c.key = m.conversation
         WHERE message_text MATCH ? AND ${where.sql}
       ), numbered AS (
         SELECT key, message, rank,
                row_number() OVER (PARTITION BY key ORDER BY rank) AS place
         FROM ranked
       )
       SELECT key, message FROM numbered WHERE place = 1
       ORDER BY key IN (${titleList}) DESC, rank LIMIT ?`
    )
    .all(expression, ...where.values, ...titles, limit + titles.length)
    .map((row) => ({ key: num(row, "key"), message: num(row, "message") }));
  const bestByKey = new Map(best.map((row) => [row.key, row.message]));
  const hits: TextHit[] = titles.map((key) => ({
    inTitle: true,
    key,
    message: bestByKey.get(key) ?? null,
  }));
  for (const row of best) {
    if (hits.length >= limit) {
      break;
    }
    if (!titled.has(row.key)) {
      hits.push({ inTitle: false, key: row.key, message: row.message });
    }
  }
  return hits.slice(0, limit);
};

/**
 * One message's id and its words around the match, in **bold**: made only for the hits a page
 * shows, since the ranking reaches far deeper than one page.
 */
export const snippetOf = (
  db: DatabaseSync,
  expression: string,
  message: number,
  snippetWords: number
): { readonly messageId: string; readonly snippet: string } | null => {
  const row = db
    .prepare(
      `SELECT m.id, snippet(message_text, 0, '**', '**', '…', ?) AS snippet
       FROM message_text JOIN messages m ON m.rowid = message_text.rowid
       WHERE message_text MATCH ? AND message_text.rowid = ?`
    )
    .get(snippetWords, expression, message);
  return row === undefined
    ? null
    : { messageId: text(row, "id"), snippet: text(row, "snippet") };
};
