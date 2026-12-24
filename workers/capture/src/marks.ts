// Moments a person marked while recording, in whole seconds from the start. They arrive after the
// recording, from a device that keeps them until they are confirmed.
import { Effect, Option, Schema } from "effect";

import { CaptureError } from "./contracts.ts";
import { enrich, getRef } from "./store-state.ts";
import type { TimedWord } from "./words.ts";

const MAX_MARKS = 1000;
const MAX_SECONDS = 31_536_000;

const Body = Schema.fromJsonString(
  Schema.Struct({
    marks: Schema.Array(
      Schema.Int.check(Schema.isBetween({ maximum: MAX_SECONDS, minimum: 0 }))
    ).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_MARKS)),
  })
);
const invalid = new CaptureError({ reason: "invalid" });
const unavailable = new CaptureError({ reason: "unavailable" });

export const marksIn = (body: Buffer) =>
  Schema.decodeUnknownEffect(Body)(body.toString("utf-8")).pipe(
    Effect.mapError(() => invalid),
    Effect.filterOrFail(
      ({ marks }) =>
        marks.every((mark, at) => at === 0 || mark > (marks[at - 1] ?? mark)),
      () => invalid
    ),
    Effect.map(({ marks }) => marks)
  );

/** Keep `marks` with the recording `id`, instead of any it had. */
export const keepMarks = (id: string, marks: readonly number[]) =>
  Effect.gen(function* saveMarks() {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const record = Option.getOrUndefined(yield* getRef(id));
      if (record === undefined) {
        return yield* new CaptureError({ reason: "missing" });
      }
      if (record.wav === null) {
        return yield* invalid;
      }
      if (yield* enrich(record, { ...record, marks })) {
        return;
      }
    }
    return yield* unavailable;
  }).pipe(Effect.catchTag("CallFailed", () => Effect.fail(unavailable)));

const BEFORE = 10;
const AFTER = 5;

/** What was said around each mark: people press the button at, or just after, what matters. */
export const markedPassages = (
  marks: readonly number[],
  words: readonly TimedWord[]
) =>
  marks.map((at) => {
    const said: string[] = [];
    for (const word of words) {
      if (word.end >= at - BEFORE && word.start <= at + AFTER) {
        said.push(word.text);
      }
    }
    return { at, text: said.join(" ") };
  });
