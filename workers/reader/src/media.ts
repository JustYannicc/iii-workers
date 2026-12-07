// A video or audio link as text, through the media worker: media::transcript gives its words,
// from captions or from speech, and this makes them a reading. A long transcript takes minutes:
// the read asks again while the media worker answers working, and shows its stage meanwhile.
import { Data, Duration, Effect } from "effect";
import { call } from "iii-effect";
import { transcript } from "signalbox-media/contracts";
import type {
  MediaFailed,
  Step,
  TranscriptDone,
} from "signalbox-media/contracts";

import { Progress, setKind, stage, step } from "./progress.ts";
import { plainReading } from "./reading.ts";
import type { Reading } from "./reading.ts";
import { transcript as asText } from "./transcript.ts";
import { Trouble } from "./trouble.ts";

/** The media worker knows no video or audio at this link: it is to be read as a page. */
export class NotMedia extends Data.TaggedError("NotMedia")<{
  readonly message: string;
}> {}

// Each call waits this long for the media worker, well inside its own call timeout.
const ASK_SECONDS = 20;
// A media worker that answers working at once is asked again no sooner than this.
const ASK_AGAIN = Duration.seconds(1);
const CALL_TIMEOUT = Duration.seconds(ASK_SECONDS + 15);

/** The longest the reader waits for one video or audio: the media worker's own limit is two hours at most. */
export const MEDIA_LIMIT = Duration.minutes(125);

const toReading = (done: TranscriptDone, link: string): Reading => {
  const said = asText(done.segments);
  const { details } = done;
  return {
    ...plainReading(details?.kind ?? "audio", details?.url ?? link, said.text),
    author: details?.author ?? null,
    description: details?.description ?? null,
    durationSeconds:
      details?.duration_seconds ??
      (done.segments.length === 0
        ? null
        : Math.round(done.segments.at(-1)?.end ?? 0)),
    language: done.language,
    notes: [...done.notes],
    published: details?.published ?? null,
    site: details?.site ?? null,
    timedText: said.timedText,
    title: details?.title ?? null,
    warnings: [...done.warnings],
  };
};

// What the reader's callers branch on: the media worker's reasons that are not the reader's
// become the nearest of the reader's.
const readerReason = (reason: MediaFailed["reason"]): Trouble["reason"] => {
  if (reason === "no_captions") {
    return "no_text";
  }
  return reason === "not_media" ? "failed" : reason;
};

/** The media worker's steps among the read's own, so `steps` still says everything tried. */
const record = (steps: readonly Step[]) =>
  Effect.gen(function* recordMediaSteps() {
    const progress = yield* Progress;
    progress.steps.push(
      ...steps.map((each) => ({ ...each, step: `media: ${each.step}` }))
    );
  });

/** One ask of the media worker, as the reader's own failures. */
const ask = (link: string, youtube: boolean) =>
  call(
    transcript,
    { link, wait_seconds: ASK_SECONDS },
    { timeout: CALL_TIMEOUT }
  ).pipe(
    Effect.catchTags({
      CallFailed: (error) =>
        Effect.fail(
          error.code === "function_not_found"
            ? new Trouble({
                message:
                  "The media worker is not on this engine; the reader needs it for video and audio (iii call compose::add worker=signalbox-media).",
                reason: "unavailable",
              })
            : new Trouble({
                message: `media::transcript: ${error.message}`.slice(0, 600),
                reason: error.code === "TIMEOUT" ? "timeout" : "failed",
              })
        ),
      MediaFailed: (failure) =>
        Effect.gen(function* mediaFailed() {
          yield* record(failure.steps);
          if (failure.reason === "not_media" && !youtube) {
            return yield* new NotMedia({ message: failure.message });
          }
          const reason = readerReason(failure.reason);
          return yield* new Trouble({ message: failure.message, reason });
        }),
    })
  );

/**
 * Read a video or audio link. `youtube` is true when the link is known to be a YouTube video;
 * for any other link the media worker may answer that it knows no media there, which fails
 * with NotMedia.
 */
export const readMedia = (url: string, youtube: boolean) =>
  Effect.gen(function* readMediaLink() {
    yield* stage("asking the media worker");
    const done = yield* step(
      "media::transcript",
      Effect.gen(function* untilDone() {
        for (;;) {
          const [took, answer] = yield* Effect.timed(ask(url, youtube));
          if (answer.status === "done") {
            yield* record(answer.steps);
            return answer;
          }
          // Its stage is the read's stage, so a caller told "working" sees what is happening.
          yield* stage(answer.stage, answer.expected_seconds ?? undefined);
          if (Duration.isLessThan(took, ASK_AGAIN)) {
            yield* Effect.sleep(Duration.subtract(ASK_AGAIN, took));
          }
        }
      }),
      (got) =>
        `${got.segments.length} segments from ${got.source}${got.cached ? ", kept from before" : ""}`
    );
    if (done.details !== null) {
      yield* setKind(done.details.kind);
    }
    return toReading(done, url);
  });
