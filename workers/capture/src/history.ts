import { Effect } from "effect";

import type { Item, Preview } from "./contracts.ts";
import { prefix, suffix } from "./sample.ts";
import { getObject, getSample, putObject, refOf } from "./store-objects.ts";
import type { CaptureRecord, ObjectRef } from "./store-record.ts";

const PREVIEW_LENGTH = 280;
const TITLE_LENGTH = 39;

const collapse = (text: string) => text.replaceAll(/\s+/gu, " ").trim();

export const displayTitle = (text: string, audio: Item["audio"]) => {
  const first = collapse(
    text.slice(0, PREVIEW_LENGTH).trimStart().split(/\r?\n/u, 1)[0] ?? ""
  );
  if (!first) {
    return audio === "wav" ? "Voice note" : "Text note";
  }
  if (first.length <= TITLE_LENGTH) {
    return first;
  }
  const start = prefix(first, TITLE_LENGTH - 1);
  const space = start.lastIndexOf(" ");
  return `${space > 12 ? start.slice(0, space) : start}…`;
};

export const putDerived = (
  bucket: string,
  id: string,
  kind: "sample" | "title" | "transcript",
  value: string
) => {
  const bytes = new TextEncoder().encode(value);
  const ref = refOf(`${id}/${kind}`, "text", bytes);
  return putObject(bucket, "text", ref, bytes).pipe(Effect.as(ref));
};

export const readText = (bucket: string, ref: ObjectRef) =>
  getObject(bucket, ref).pipe(
    Effect.map((bytes) => new TextDecoder().decode(bytes))
  );

export const readTitle = (bucket: string, record: CaptureRecord) =>
  record.title === undefined
    ? Effect.succeed("")
    : getSample(bucket, record.title).pipe(
        Effect.map((value) => prefix(collapse(value), TITLE_LENGTH)),
        Effect.orElseSucceed(() => "")
      );

const excerpt = (bucket: string, ref: ObjectRef | null | undefined) =>
  ref ? getSample(bucket, ref) : Effect.succeed("");

const contextEnds = (text: string, limit: number) => {
  if (text.length <= limit) {
    return text;
  }
  const half = Math.floor((limit - 3) / 2);
  return `${prefix(text, half)}\n…\n${suffix(text, half)}`;
};

export const titleContext = (bucket: string, record: CaptureRecord) =>
  Effect.gen(function* titleContextFor() {
    const note = yield* excerpt(bucket, record.sample ?? record.text);
    const speech = yield* excerpt(bucket, record.transcript);
    if (!(note.trim() && speech.trim())) {
      return contextEnds(note.trim() ? note : speech, 2000);
    }
    return `${contextEnds(note, 990)}\nTranscript\n${contextEnds(speech, 990)}`;
  });

const summary = (
  record: CaptureRecord,
  content: string,
  title: string
): Preview => {
  const sample = content.trimStart();
  const clipped = prefix(sample, PREVIEW_LENGTH);
  const text = clipped.trim() || (record.audio === "wav" ? "" : "…");
  return {
    audio: record.audio,
    createdAt: record.createdAt,
    id: record.id,
    source: record.source,
    text,
    title: title || displayTitle(text, record.audio),
    truncated:
      record.sample !== undefined ||
      content !== text ||
      (record.transcript !== undefined && record.text !== null),
  };
};

export const previewOf = (bucket: string, record: CaptureRecord) =>
  Effect.gen(function* preview() {
    const content = yield* excerpt(
      bucket,
      record.sample ?? record.text ?? record.transcript
    );
    const title = yield* readTitle(bucket, record);
    return summary(record, content, title);
  }).pipe(
    // A missing object must not make all other notes disappear. Opening it still reports the failure.
    Effect.orElseSucceed(() => ({
      ...summary(record, "", "Preview unavailable"),
      truncated: true,
    }))
  );
