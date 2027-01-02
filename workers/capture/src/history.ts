import { Effect, Result, Schema } from "effect";

import type { Item, Preview } from "./contracts.ts";
import { graphemePrefix, prefix, suffix, SAMPLE_LIMIT } from "./sample.ts";
import {
  getObject,
  getSample,
  getSampleInfo,
  putObject,
  refOf,
} from "./store-objects.ts";
import type { CaptureRecord, ObjectRef } from "./store-record.ts";
import { enrich } from "./store-state.ts";
import { TimedWords } from "./words.ts";

const PREVIEW_LENGTH = 280;
const TITLE_LENGTH = 39;

const collapse = (text: string) => text.replaceAll(/\s+/gu, " ").trim();

export const displayTitle = (text: string, audio: Item["audio"]) => {
  const first = collapse(
    graphemePrefix(text, PREVIEW_LENGTH).trimStart().split(/\r?\n/u, 1)[0] ?? ""
  );
  if (!first) {
    return audio === "wav" ? "Voice note" : "Text note";
  }
  if (first.length <= TITLE_LENGTH) {
    return first;
  }
  const start = graphemePrefix(first, TITLE_LENGTH - 1);
  const space = start.lastIndexOf(" ");
  return `${space > 12 ? start.slice(0, space) : start}…`;
};

/** Whether a note is so short that its own words are its title, whole. */
export const isOwnTitle = (text: string) =>
  text.trim().length <= TITLE_LENGTH && !/[\r\n]/u.test(text.trim());

/**
 * The title of a capture that has none of its own. Text marked in another app never makes one: a
 * title reads like the person's words.
 */
export const labelOf = (
  text: string,
  {
    audio,
    pictures,
    quote,
  }: Pick<CaptureRecord, "audio" | "pictures" | "quote">
) => {
  if (audio === "" && !text.trim()) {
    if (quote !== undefined) {
      return "Marked text";
    }
    if (pictures !== undefined) {
      return "Picture";
    }
  }
  return displayTitle(text, audio);
};

/** What this worker keeps beside the text of a capture. */
type Derived = "quote" | "sample" | "title" | "transcript" | "words";

export const derivedText = (id: string, kind: Derived, value: string) => {
  const bytes = new TextEncoder().encode(value);
  const ref = refOf(`${id}/${kind}`, "text", bytes);
  return { bytes, ref };
};

export const putDerived = (
  bucket: string,
  id: string,
  kind: Derived,
  value: string
) => {
  const { bytes, ref } = derivedText(id, kind, value);
  return putObject(bucket, "text", ref, bytes).pipe(Effect.as(ref));
};

export const readText = (bucket: string, ref: ObjectRef) =>
  getObject(bucket, ref).pipe(
    Effect.map((bytes) => new TextDecoder().decode(bytes))
  );

/**
 * The times of a transcript's words, or none when they can't be read. They are an extra: clean-up
 * may just have replaced them, and a note is worth showing without them.
 */
export const wordTimes = (bucket: string, ref: ObjectRef | undefined) =>
  ref === undefined
    ? Effect.succeed([])
    : readText(bucket, ref).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(TimedWords)),
        Effect.catch(() =>
          Effect.logWarning("Could not read a transcript's word times.").pipe(
            Effect.as([])
          )
        )
      );

export const readTitle = (bucket: string, record: CaptureRecord) =>
  record.title === undefined
    ? Effect.succeed("")
    : getSample(bucket, record.title).pipe(
        Effect.map((value) => graphemePrefix(collapse(value), TITLE_LENGTH))
      );

// Old records predate stored samples. Cache by UTF-16 units, the same bound used
// when new notes are saved. Keep a verified in-memory sample if storage is read-only
// or the metadata CAS loses, and never include it in the durable record by accident.
export const withSample = (bucket: string, record: CaptureRecord) =>
  Effect.gen(function* cacheSample() {
    if (record.sample || !record.text || record.text.bytes <= SAMPLE_LIMIT) {
      return { record };
    }
    const result = yield* getSampleInfo(bucket, record.text);
    if (!result.truncated) {
      return { record, sample: result.text };
    }
    const saved = yield* Effect.result(
      putDerived(bucket, record.id, "sample", result.text)
    );
    if (Result.isFailure(saved)) {
      return { record, sample: result.text };
    }
    const cached = { ...record, sample: saved.success };
    const indexed = yield* Effect.result(enrich(record, cached));
    return Result.isSuccess(indexed) && indexed.success
      ? { record: cached, sample: result.text }
      : { record, sample: result.text };
  });

const excerpt = (bucket: string, ref: ObjectRef | null | undefined) =>
  ref ? getSample(bucket, ref) : Effect.succeed("");

const contextEnds = (text: string, limit: number) => {
  if (text.length <= limit) {
    return text;
  }
  const half = Math.floor((limit - 3) / 2);
  return `${prefix(text, half)}\n…\n${suffix(text, half)}`;
};

/** The most of a note that goes to the title model, in UTF-16 code units. */
export const MAX_TITLE_CONTEXT = 600;
const TRANSCRIPT_LINE = "\nTranscript\n";

/** `context` goes to the title model. `read` is all that was looked at to make it. */
export const titleContext = (
  bucket: string,
  record: CaptureRecord,
  sampledText?: string
) =>
  Effect.gen(function* titleContextFor() {
    const note =
      sampledText ?? (yield* excerpt(bucket, record.sample ?? record.text));
    const speech = yield* excerpt(bucket, record.transcript);
    if (!(note.trim() && speech.trim())) {
      const only = note.trim() ? note : speech;
      return { context: contextEnds(only, MAX_TITLE_CONTEXT), read: only };
    }
    const half = (MAX_TITLE_CONTEXT - TRANSCRIPT_LINE.length) / 2;
    return {
      context: `${contextEnds(note, half)}${TRANSCRIPT_LINE}${contextEnds(speech, half)}`,
      read: `${note}\n${speech}`,
    };
  });

/** What a list says of pictures: that they are there. */
export const counted = ({ pictures }: CaptureRecord) =>
  pictures === undefined ? {} : { pictureCount: pictures.length };

/** The beginning of marked text, in a field of its own wherever a capture is shown. */
export const clippedQuote = (quote: string) => ({
  quote: graphemePrefix(quote, PREVIEW_LENGTH),
});

const summary = (
  record: CaptureRecord,
  content: string,
  title: string,
  quote: string
): Preview => {
  const clipped = graphemePrefix(content, PREVIEW_LENGTH);
  const text = record.audio === "" && !clipped.trim() ? "…" : clipped;
  const preview = {
    audio: record.audio,
    createdAt: record.createdAt,
    id: record.id,
    source: record.source,
    text,
    title: title || labelOf(clipped, record),
    truncated: clipped.length < content.length,
    ...counted(record),
  };
  return quote === "" ? preview : { ...preview, ...clippedQuote(quote) };
};

export const previewOf = (bucket: string, record: CaptureRecord) =>
  Effect.gen(function* preview() {
    const sampled = yield* withSample(bucket, record);
    const indexed = sampled.record;
    const content =
      sampled.sample ??
      (yield* excerpt(
        bucket,
        indexed.sample ?? indexed.text ?? indexed.transcript
      ));
    const title = yield* readTitle(bucket, indexed);
    const quote = yield* excerpt(bucket, indexed.quote);
    return summary(indexed, content, title, quote);
  });
