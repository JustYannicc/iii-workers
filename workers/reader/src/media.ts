// A video or audio link as text, through the media worker: media::transcript gives its words,
// from captions or from speech, and this makes them a reading. A long transcript takes minutes:
// the read asks again while the media worker answers working, and shows its stage meanwhile.
import { Data, Duration, Effect } from "effect";
import { call } from "iii-effect";
import { transcript } from "media/contracts";
import type { MediaFailed, Step, TranscriptDone } from "media/contracts";

import { Host } from "./host.ts";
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

/**
 * What the reader says of the media worker's failure to whoever asked, in its own words: the media
 * worker's can be a program's error output or the host's network, and stay on the read's wide
 * event. It names MEDIA_CONTAINER_ARGS when that is what is missing, and reader::status otherwise,
 * which also says when the media worker is not on the engine at all.
 */
export const mediaCannot = (theirs: string, unavailable: boolean): string => {
  if (theirs.includes("MEDIA_CONTAINER_ARGS")) {
    return "its container's network is not held to the internet (MEDIA_CONTAINER_ARGS; see media::status)";
  }
  return unavailable
    ? "see reader::status for what is missing"
    : "the media worker could not read it";
};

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

/** What the reader knows of the media worker's job so far, across its asks. */
interface Asking {
  /** The media job last answered about, and how many of its steps are among the read's. */
  job: string | null;
  recorded: number;
  /** The media worker has answered once: missing now, it is restarting, not absent. */
  reached: boolean;
  /** Failed asks in a row that may pass. */
  passing: number;
}

// Codes of a call that may pass while the media worker works on: it timed out, or the worker
// is restarting. Asked again, the media job is joined, or started over by the media worker.
const PASSING_CODES = new Set(["TIMEOUT", "interrupted", "invocation_stopped"]);
// After this many in a row, the read fails with the last of them.
const MOST_PASSING = 5;

/** The media worker's new steps among the read's own, so `steps` says everything tried so far. */
const record = (asking: Asking, job: string | null, steps: readonly Step[]) =>
  Effect.gen(function* recordMediaSteps() {
    const progress = yield* Progress;
    // A job started over (the media worker restarted, or `fresh`) brings its steps anew.
    const from = job !== null && job === asking.job ? asking.recorded : 0;
    progress.steps.push(
      ...steps
        .slice(from)
        .map((each) => ({ ...each, step: `media: ${each.step}` }))
    );
    asking.job = job;
    asking.recorded = Math.max(from, steps.length);
  });

/** One ask of the media worker, as the reader's own failures; `again` when it may pass. */
const ask = (
  link: string,
  youtube: boolean,
  fresh: boolean,
  strict: boolean,
  asking: Asking
) =>
  call(
    transcript,
    {
      link,
      wait_seconds: ASK_SECONDS,
      ...(fresh ? { fresh } : {}),
      // The media worker is never looser than the reader: where the reader refuses private
      // addresses, it does too, whatever its own host allows.
      strict,
    },
    { timeout: CALL_TIMEOUT }
  ).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        asking.reached = true;
        asking.passing = 0;
      })
    ),
    Effect.catchTags({
      CallFailed: (error) => {
        const passes =
          PASSING_CODES.has(error.code) ||
          (error.code === "function_not_found" && asking.reached);
        if (passes && asking.passing < MOST_PASSING) {
          asking.passing += 1;
          return Effect.succeed("again" as const);
        }
        return Effect.fail(
          error.code === "function_not_found" && !asking.reached
            ? new Trouble({
                message:
                  "The media worker is not on this engine; the reader needs it for video and audio (iii call compose::add worker=media).",
                reason: "unavailable",
              })
            : new Trouble({
                message: `media::transcript: ${error.message}`.slice(0, 600),
                reason: error.code === "TIMEOUT" ? "timeout" : "failed",
              })
        );
      },
      MediaFailed: (failure) =>
        Effect.gen(function* mediaFailed() {
          yield* record(asking, asking.job, failure.steps);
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
 * with NotMedia. `fresh` asks the media worker to do it again rather than answer what it kept.
 */
export const readMedia = (url: string, youtube: boolean, fresh = false) =>
  Effect.gen(function* readMediaLink() {
    yield* stage("asking the media worker");
    const strict = !(yield* Host).allowPrivateAddresses;
    const asking: Asking = {
      job: null,
      passing: 0,
      reached: false,
      recorded: 0,
    };
    const done = yield* step(
      "media::transcript",
      Effect.gen(function* untilDone() {
        // Only the first ask is fresh: the asks after it join the job it started.
        let first = fresh;
        for (;;) {
          const [took, answer] = yield* Effect.timed(
            ask(url, youtube, first, strict, asking)
          );
          first = false;
          if (answer !== "again") {
            yield* record(asking, answer.id, answer.steps);
            if (answer.status === "done") {
              return answer;
            }
            // Its stage is the read's stage, so a caller told "working" sees what is happening.
            yield* stage(answer.stage, answer.expected_seconds ?? undefined);
          }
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
