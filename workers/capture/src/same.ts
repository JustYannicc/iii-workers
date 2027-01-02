// One digest over everything a capture was sent with. A device asks whether this server still has
// exactly that, and hears only yes or no, before it deletes its own copy.
import { createHash } from "node:crypto";

import { Effect, Option } from "effect";

import { readBack } from "./store-objects.ts";
import type { CaptureRecord } from "./store-record.ts";
import { enrich, getRef } from "./store-state.ts";
import { orUnavailable, StoreBucket, unavailable } from "./store.ts";

const ABSENT = "-";
/** SHA-256 of no bytes: an empty text is kept as none. */
const EMPTY = createHash("sha256").digest("hex");

/** The digest of a capture. Every line is there, so nothing can stand in for something else. */
export const digestOf = (record: CaptureRecord) =>
  createHash("sha256")
    .update(
      [
        "iii capture 1",
        record.id,
        String(record.createdAt),
        record.source,
        record.text?.sha256 ?? EMPTY,
        record.quote?.sha256 ?? ABSENT,
        record.wav?.sha256 ?? ABSENT,
        ...(record.pictures ?? []).map(({ sha256 }) => `picture ${sha256}`),
      ].join("\n")
    )
    .digest("hex");

/**
 * Whether the capture `id` is kept and has this digest, its contents read back from storage for
 * this answer. An unknown id is a plain no. Contents that can't be read are no answer at all.
 */
export const hasExactly = (id: string, digest: string) =>
  Effect.gen(function* compareCapture() {
    const found = yield* getRef(id);
    if (Option.isNone(found) || digestOf(found.value) !== digest) {
      return false;
    }
    const record = found.value;
    // The state worker may hold the record in memory only: on disk first.
    if (!(yield* enrich(record, record))) {
      return yield* unavailable;
    }
    const bucket = yield* StoreBucket;
    for (const ref of [
      record.text,
      record.quote,
      record.wav,
      ...(record.pictures ?? []),
    ]) {
      if (ref) {
        yield* readBack(bucket, ref);
      }
    }
    return true;
  }).pipe(orUnavailable);
