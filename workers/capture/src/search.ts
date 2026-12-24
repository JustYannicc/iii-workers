// Search reads the notes themselves, newest first, so there is no second copy of a person's words
// to keep in step. It stops as soon as it has enough.
import { Effect } from "effect";

import type { Preview } from "./contracts.ts";
import { displayTitle, readText, readTitle } from "./history.ts";
import { graphemePrefix } from "./sample.ts";
import { getSample } from "./store-objects.ts";
import type { CaptureRecord, ObjectRef } from "./store-record.ts";
import { newestRefs, orUnavailable, StoreBucket } from "./store.ts";

const READS = 8;
const EXCERPT_LENGTH = 280;
const LEAD = 80;
/** A longer text is searched only at its beginning and end. */
const MAX_WHOLE_BYTES = 4 * 1024 * 1024;

const contents = (bucket: string, ref: ObjectRef | null | undefined) => {
  if (!ref) {
    return Effect.succeed("");
  }
  return ref.bytes > MAX_WHOLE_BYTES
    ? getSample(bucket, ref)
    : readText(bucket, ref);
};

const fold = (text: string) => text.normalize("NFC").toLowerCase();

/** The words of `query`, as they are looked for. */
export const wordsOf = (query: string) =>
  fold(query).split(/\s+/u).filter(Boolean);

/** The stretch of `text` around the first of `words` in it. */
const excerpt = (text: string, words: readonly string[]) => {
  const folded = fold(text);
  let hit = Number.POSITIVE_INFINITY;
  for (const word of words) {
    const at = folded.indexOf(word);
    hit = at === -1 ? hit : Math.min(hit, at);
  }
  // Only the title matched: show the beginning.
  if (hit === Number.POSITIVE_INFINITY || hit <= LEAD) {
    return graphemePrefix(text, EXCERPT_LENGTH);
  }
  const space = text.indexOf(" ", hit - LEAD);
  const start = space !== -1 && space < hit ? space + 1 : hit;
  return graphemePrefix(text.slice(start), EXCERPT_LENGTH);
};

/** `record` as a search result, when it holds every one of `words`. */
export const find = (
  bucket: string,
  record: CaptureRecord,
  words: readonly string[]
) =>
  Effect.gen(function* matchOne() {
    const [note, speech, title] = yield* Effect.all([
      contents(bucket, record.text),
      contents(bucket, record.transcript),
      readTitle(bucket, record),
    ]);
    const all = fold(`${title}\n${note}\n${speech}`);
    if (!words.every((word) => all.includes(word))) {
      return;
    }
    const spoken = words.some((word) => fold(note).includes(word))
      ? note
      : speech || note;
    const text = excerpt(spoken, words);
    const found: Preview = {
      audio: record.audio,
      createdAt: record.createdAt,
      id: record.id,
      source: record.source,
      text,
      title: title || displayTitle(note || speech, record.audio),
      truncated: text.length < note.length + speech.length,
    };
    return found;
  });

/** Notes whose title, text or transcript hold every word of `query`, newest first. */
export const search = (query: string, limit: number) =>
  Effect.gen(function* searchCaptures() {
    const words = wordsOf(query);
    const bucket = yield* StoreBucket;
    const records = yield* newestRefs;
    const found: Preview[] = [];
    for (let at = 0; at < records.length && found.length < limit; at += READS) {
      const batch = yield* Effect.forEach(
        records.slice(at, at + READS),
        (record) => find(bucket, record, words),
        { concurrency: READS }
      );
      found.push(...batch.filter((one) => one !== undefined));
    }
    return found.slice(0, limit);
  }).pipe(orUnavailable);
