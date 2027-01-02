// Search by meaning: the passages a conversation is embedded as, their vectors, and the nearest
// passages to a query's vector. Vectors are stored at unit length and compared by brute force:
// a dot product per passage, with no text read until the winners are known.
import type { DatabaseSync } from "node:sqlite";

import type { Conversation } from "./history.ts";
import {
  filterSql,
  metaText,
  num,
  setMeta,
  text,
  textOrNull,
  transaction,
} from "./tables.ts";
import type { Filter } from "./tables.ts";

export interface MeaningHit {
  readonly key: number;
  readonly score: number;
  readonly passage: string;
  readonly messageId: string | null;
}

/** The best conversations by meaning, and how many passages in the search have no vector yet. */
interface Ranked {
  readonly hits: readonly MeaningHit[];
  readonly unprepared: number;
}

/**
 * The passages a conversation is embedded as: its messages in order, cut at message boundaries
 * into pieces of at most `size` characters (a longer message is cut inside), each led by the
 * title so a passage keeps what the conversation was about.
 */
export const passagesOf = (
  conversation: Conversation,
  size: number
): readonly { readonly firstSeq: number; readonly text: string }[] => {
  const lead = `${conversation.title}\n`;
  const room = Math.max(200, size - lead.length);
  const pieces: { firstSeq: number; text: string }[] = [];
  let current: { firstSeq: number; text: string } | null = null;
  for (const [seq, message] of conversation.messages.entries()) {
    const line = `${message.role}: ${message.text}`;
    for (let at = 0; at < line.length; at += room) {
      const part = line.slice(at, at + room);
      if (current !== null && current.text.length + 1 + part.length <= room) {
        current.text += `\n${part}`;
      } else {
        current = { firstSeq: seq, text: part };
        pieces.push(current);
      }
    }
  }
  if (pieces.length === 0) {
    return [{ firstSeq: 0, text: conversation.title }];
  }
  return pieces.map((piece) => ({ ...piece, text: lead + piece.text }));
};

const toVector = (blob: unknown): Float32Array | null => {
  if (!(blob instanceof Uint8Array) || blob.byteLength % 4 !== 0) {
    return null;
  }
  const copy = new Uint8Array(blob);
  return new Float32Array(copy.buffer);
};

/** `vector` scaled to length 1, so the cosine of two is their dot product. */
export const unit = (vector: readonly number[]): Float32Array => {
  const scaled = Float32Array.from(vector);
  let length = 0;
  for (const value of scaled) {
    length += value * value;
  }
  length = Math.sqrt(length);
  if (length > 0) {
    for (let index = 0; index < scaled.length; index += 1) {
      scaled[index] = (scaled[index] ?? 0) / length;
    }
  }
  return scaled;
};

const dot = (a: Float32Array, b: Float32Array) => {
  if (a.length !== b.length) {
    return -1;
  }
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) {
    sum += (a[index] ?? 0) * (b[index] ?? 0);
  }
  return sum;
};

export const vectorsOf = (db: DatabaseSync) => ({
  /**
   * The model the stored vectors are in, when they were asked for with `wanted` (the provider
   * and model settings); null before any, or when the settings changed since.
   */
  currentModel: (wanted: string): string | null =>
    metaText(db, "vector_setting") === wanted
      ? metaText(db, "vector_model")
      : null,

  /**
   * Passages to embed next, in the order they were stored. With no current model every passage
   * is due; otherwise those without a vector (setVectors clears every other model's).
   */
  pending: (current: string | null, limit: number) =>
    db
      .prepare(
        current === null
          ? "SELECT rowid, text FROM passages ORDER BY rowid LIMIT ?"
          : "SELECT rowid, text FROM passages WHERE model IS NULL ORDER BY rowid LIMIT ?"
      )
      .all(limit)
      .map((row) => ({ rowid: num(row, "rowid"), text: text(row, "text") })),

  /** How many passages have no vector yet. */
  remaining: (): number =>
    num(
      db
        .prepare("SELECT count(*) AS n FROM passages WHERE model IS NULL")
        .get(),
      "n"
    ),

  /**
   * Stores vectors in `model`. A model other than the stored one means a new vector space:
   * every older vector is dropped first, so search never compares across spaces.
   */
  setVectors: (
    model: string,
    setting: string,
    vectors: readonly {
      readonly rowid: number;
      readonly vector: readonly number[];
    }[]
  ) => {
    transaction(db, () => {
      if (metaText(db, "vector_model") !== model) {
        db.exec("UPDATE passages SET model = NULL, vector = NULL");
        setMeta(db, "vector_model", model);
      }
      setMeta(db, "vector_setting", setting);
      const update = db.prepare(
        "UPDATE passages SET model = ?, vector = ? WHERE rowid = ?"
      );
      for (const { rowid, vector } of vectors) {
        update.run(model, new Uint8Array(unit(vector).buffer), rowid);
      }
    });
  },

  /** How many passages there are, and how many have a vector in `model`. */
  coverage: (model: string | null) => {
    const row = db
      .prepare(
        "SELECT count(*) AS n, count(CASE WHEN model IS ? THEN 1 END) AS v FROM passages"
      )
      .get(model);
    return {
      embedded: model === null ? 0 : num(row, "v"),
      passages: num(row, "n"),
    };
  },

  /** Conversations whose passages are closest in meaning to `query`, best first. */
  searchMeaning: (
    model: string,
    query: readonly number[],
    filter: Filter,
    limit: number
  ): Ranked => {
    const where = filterSql(filter, "c");
    const target = unit(query);
    // The best passage of each conversation, by rowid; its text is read only if it wins.
    const best = new Map<number, { passage: number; score: number }>();
    let unprepared = 0;
    const rows = db
      .prepare(
        `SELECT p.conversation AS key, p.rowid,
                CASE WHEN p.model = ? THEN p.vector END AS vector
         FROM passages p
         JOIN conversations c ON c.key = p.conversation
         WHERE ${where.sql}`
      )
      .iterate(model, ...where.values);
    for (const row of rows) {
      const vector = toVector(row.vector);
      if (vector === null) {
        unprepared += 1;
        continue;
      }
      const score = dot(vector, target);
      const key = num(row, "key");
      const known = best.get(key);
      if (known === undefined || score > known.score) {
        best.set(key, { passage: num(row, "rowid"), score });
      }
    }
    const ranked = [...best.entries()]
      .toSorted((a, b) => b[1].score - a[1].score)
      .slice(0, limit);
    const passageAt = db.prepare(
      `SELECT p.text, m.id FROM passages p
       LEFT JOIN messages m ON m.conversation = p.conversation AND m.seq = p.first_seq
       WHERE p.rowid = ?`
    );
    const hits = ranked.map(([key, { passage, score }]) => {
      const row = passageAt.get(passage);
      return {
        key,
        messageId: textOrNull(row, "id"),
        passage: text(row, "text"),
        score,
      };
    });
    return { hits, unprepared };
  },
});
