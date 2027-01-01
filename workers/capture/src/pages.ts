// Every capture, newest first, a page at a time, for the apps and for agents that search. With words to find, a page looks
// through a bounded number of captures and says where to go on, so one request never reads all.
import { Effect } from "effect";
import type { CallFailed } from "iii-effect/contract";

import { CaptureError, cursorOf } from "./contracts.ts";
import type { Preview, TranscriptionStatus } from "./contracts.ts";
import { previewOf } from "./history.ts";
import { find, wordsOf } from "./search.ts";
import type { TransferFailed } from "./store-objects.ts";
import type { CaptureRecord } from "./store-record.ts";
import { newestRefs, orUnavailable, StoreBucket } from "./store.ts";

const READS = 8;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_QUERY = 200;
/** How many captures one page of a search looks through. */
const MAX_SEARCHED = 400;
/** How many recordings nobody has written down yet a search names by id. */
const MAX_UNHEARD = 20;

interface Row extends Preview {
  readonly marks?: number;
  readonly seconds?: number;
  readonly transcription?: TranscriptionStatus;
}

export interface Page {
  readonly items: readonly Row[];
  readonly next: string | null;
}

/** A page, and the recordings passed on the way whose words nobody has written down yet. */
interface Walk extends Page {
  readonly unheard: {
    readonly count: number;
    readonly newest: readonly string[];
  };
}

interface Asked {
  readonly before: string;
  /** Only captures made at or after this, in milliseconds. */
  readonly from?: number | undefined;
  readonly limit: number;
  /** Only captures made before this, in milliseconds. */
  readonly to?: number | undefined;
  readonly words: readonly string[];
}

const invalid = new CaptureError({ reason: "invalid" });

/** Whether `text` is a `next` this worker gave out. */
export const isCursor = (text: string) =>
  /^\d{1,16}\.[\da-f-]{36}$/u.test(text);

export const askedFor = (
  params: URLSearchParams
): Effect.Effect<Asked, CaptureError> => {
  const limit = params.get("limit") ?? String(DEFAULT_LIMIT);
  const before = params.get("before") ?? "";
  const query = params.get("q") ?? "";
  const known = [...params.keys()].every((name) =>
    ["before", "limit", "q"].includes(name)
  );
  const count = Number(limit);
  return known &&
    /^\d{1,3}$/u.test(limit) &&
    count >= 1 &&
    count <= MAX_LIMIT &&
    query.length <= MAX_QUERY &&
    (before === "" || isCursor(before))
    ? Effect.succeed({ before, limit: count, words: wordsOf(query) })
    : Effect.fail(invalid);
};

/** Whether `record` comes after `cursor` in the list, also when that capture is gone. */
const isAfter = (record: CaptureRecord, cursor: string) => {
  const [time = "", id = ""] = cursor.split(".");
  return (
    record.createdAt < Number(time) ||
    (record.createdAt === Number(time) && record.id.localeCompare(id) > 0)
  );
};

type RowDraft = { -readonly [Key in keyof Row]: Row[Key] };

const rowOf = (record: CaptureRecord, preview: Preview): Row => {
  const row: RowDraft = { ...preview };
  if (record.seconds !== undefined) {
    row.seconds = record.seconds;
  }
  if (record.marks !== undefined) {
    row.marks = record.marks.length;
  }
  if (record.transcription !== undefined && record.transcript === undefined) {
    row.transcription = record.transcription.status;
  }
  return row;
};

/**
 * A capture whose stored text is missing or damaged. It must not hide the older ones, and a person
 * should see that it is there. Storage that can't be reached at all still fails the page.
 */
const broken = (record: CaptureRecord): Preview => ({
  audio: record.audio,
  createdAt: record.createdAt,
  id: record.id,
  source: record.source,
  text: "The server can't read this capture right now.",
  title: "Unreadable capture",
  truncated: false,
});

const isBroken = (error: CallFailed | TransferFailed) =>
  error._tag === "TransferFailed" && error.reason !== "failed";

const isUnheard = (record: CaptureRecord) =>
  record.wav !== null && record.transcript === undefined;

export const walk = ({
  before,
  from = Number.NEGATIVE_INFINITY,
  limit,
  to = Number.POSITIVE_INFINITY,
  words,
}: Asked) =>
  Effect.gen(function* walkCaptures() {
    const bucket = yield* StoreBucket;
    const all = yield* newestRefs;
    const rest = all.filter(
      (record) =>
        record.createdAt >= from &&
        record.createdAt < to &&
        (before === "" || isAfter(record, before))
    );
    const looking = rest.slice(0, words.length === 0 ? limit : MAX_SEARCHED);
    const items: Row[] = [];
    let last = 0;
    while (last < looking.length && items.length < limit) {
      const batch = looking.slice(last, last + READS);
      const found = yield* Effect.forEach(
        batch,
        (record) =>
          (words.length === 0
            ? previewOf(bucket, record)
            : find(bucket, record, words)
          ).pipe(
            Effect.catchIf(isBroken, () =>
              Effect.logWarning("A capture's stored text is unreadable.").pipe(
                Effect.as(broken(record))
              )
            )
          ),
        { concurrency: READS }
      );
      for (const [at, record] of batch.entries()) {
        if (items.length === limit) {
          break;
        }
        last += 1;
        const preview = found[at];
        if (preview !== undefined) {
          items.push(rowOf(record, preview));
        }
      }
    }
    const end = looking[last - 1];
    const listed = new Set(items.map(({ id }) => id));
    const unheard = looking
      .slice(0, last)
      .filter((record) => isUnheard(record) && !listed.has(record.id));
    const answer: Walk = {
      items,
      next: end !== undefined && last < rest.length ? cursorOf(end) : null,
      unheard: {
        count: unheard.length,
        newest: unheard.slice(0, MAX_UNHEARD).map(({ id }) => id),
      },
    };
    return answer;
  }).pipe(orUnavailable);

/** What the devices get, in the shape WIRE.md gives it. */
export const page = (asked: Asked) =>
  walk(asked).pipe(Effect.map(({ items, next }): Page => ({ items, next })));
