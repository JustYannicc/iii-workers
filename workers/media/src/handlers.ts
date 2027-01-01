// The four functions that work on a link or a file. Each finds or starts its job, waits as long
// as the caller allows, and answers with the result or with what the job is doing. A finished
// result is kept and answered again without doing the work twice.
import { createHash } from "node:crypto";

import { waitFor, working } from "container-job/jobs";
import { Deferred, Duration, Effect, Option } from "effect";
import type { Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  captions,
  CaptionsDone,
  details,
  DetailsDone,
  download,
  DownloadDone,
  MediaFailed,
  transcript,
  TranscriptDone,
} from "./contracts.ts";
import type { Working } from "./contracts.ts";
import { checkHostGuard } from "./guard-check.ts";
import { Host, networkProblem } from "./host.ts";
import { Jobs } from "./jobs.ts";
import type { FunctionJobs } from "./jobs.ts";
import { Store } from "./kept.ts";
import type { Shelf } from "./kept.ts";
import { Progress } from "./progress.ts";
import { onLogs } from "./redact.ts";
import { settings } from "./settings.ts";
import { Storage } from "./storage.ts";
import type { Trouble } from "./trouble.ts";
import { withoutToolWords } from "./warnings.ts";
import {
  captionsWork,
  detailsWork,
  downloadWork,
  fileTranscriptWork,
  parseLink,
  subjectOf,
  transcriptWork,
} from "./work.ts";

// A job that ended this recently is fresh enough for a caller that asks for a fresh one: a
// caller polling with `fresh: true` must not restart the job it is waiting for.
const FRESH = Duration.minutes(1);

/** The id of a job: the function and everything about its input that changes the result. */
const jobId = (fn: string, ...parts: readonly unknown[]) =>
  createHash("sha256")
    .update(JSON.stringify([fn, ...parts]))
    .digest("hex")
    .slice(0, 20);

/** What a job needs, besides its work: an id, what it is about, and how its result is kept. */
interface Asked<A extends { readonly cached: boolean }, R> {
  readonly fn: string;
  readonly jobs: FunctionJobs<A>;
  readonly id: string;
  readonly subject: string;
  readonly input: {
    readonly link?: string;
    readonly wait_seconds?: number;
    readonly fresh?: boolean;
  };
  readonly schema: Schema.Codec<A, unknown>;
  readonly keepHours: number;
  readonly shelf: Shelf;
  /** Whether a kept answer still holds; a download's file may have been deleted. */
  readonly stillThere?: (kept: A) => Effect.Effect<boolean>;
  /** The work, giving the answer without `id`, `steps`, `cached` and `status`. */
  readonly work: Effect.Effect<
    Omit<A, "id" | "steps" | "cached" | "status">,
    Trouble,
    R | Progress
  >;
}

const answer = <A extends { readonly cached: boolean }, R>(
  asked: Asked<A, R>
) =>
  Effect.gen(function* answerJob() {
    const log = yield* EvlogLogger;
    const current = yield* settings.get;
    const store = yield* Store;
    const { fn, id, input, jobs, subject } = asked;
    const fresh = input.fresh === true;
    log.set({ media: { fresh, id, subject: onLogs(subject) } });

    if (fresh) {
      yield* jobs.forget(id, FRESH);
    }
    let found = Option.getOrUndefined(yield* jobs.find(id));
    // A finished job whose result is gone (a download deleted from storage) is done again.
    if (
      found !== undefined &&
      asked.stillThere !== undefined &&
      found.endedAt !== null &&
      !found.failed
    ) {
      const result = yield* Deferred.await(found.result).pipe(Effect.option);
      if (Option.isSome(result) && !(yield* asked.stillThere(result.value))) {
        yield* jobs.forget(id, Duration.zero);
        found = undefined;
      }
    }
    let started = false;
    if (found === undefined) {
      const kept = fresh
        ? undefined
        : Option.getOrUndefined(
            yield* store.get(asked.shelf, id, asked.schema, asked.keepHours)
          );
      if (
        kept !== undefined &&
        (asked.stillThere === undefined || (yield* asked.stillThere(kept)))
      ) {
        log.set({ media: { cached: true, status: "done" } });
        return { ...kept, cached: true };
      }
      if (input.link !== undefined) {
        const { guardSocketDir } = yield* Host;
        if (guardSocketDir !== "") {
          // Refuse before registering a job, even when the caller will not wait for it.
          yield* checkHostGuard(guardSocketDir).pipe(
            Effect.mapError(
              (message) =>
                new MediaFailed({
                  message,
                  reason: "unavailable",
                  steps: [],
                  subject,
                })
            )
          );
        }
      }
      ({ job: found, started } = yield* jobs.start<R>({
        function: fn,
        id,
        keep: (result) =>
          asked.keepHours > 0
            ? store.put(asked.shelf, id, asked.schema, result)
            : Effect.void,
        limit: Duration.minutes(current.timeoutMinutes),
        subject,
        work: Effect.gen(function* doJob() {
          const made = yield* asked.work;
          const progress = yield* Progress;
          // The answer's own fields are added here, so every function's work leaves them out.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the work gives A without exactly these four fields, which TypeScript cannot put back together
          return {
            ...made,
            cached: false,
            id,
            status: "done",
            steps: [...progress.steps],
          } as unknown as A;
        }),
      }));
    }
    const job = found;
    const endedBefore = Deferred.isDoneUnsafe(job.result);
    const waited = yield* waitFor(
      job,
      input.wait_seconds ?? current.waitSeconds
    ).pipe(
      Effect.mapError(
        ({ message, reason, steps }) =>
          new MediaFailed({ message, reason, steps: [...steps], subject })
      ),
      Effect.tapError((failure) =>
        Effect.sync(() => {
          log.set({
            media: {
              reason: failure.reason,
              remembered: endedBefore,
              started,
              status: "failed",
            },
          });
        })
      )
    );
    if (Option.isNone(waited)) {
      const now: Working = {
        ...working(job),
        hint: "Still working. Call again now with the same input: it waits for this same job and returns the result when it is there. Do not pass fresh.",
      };
      log.set({ media: { stage: now.stage, started, status: "working" } });
      return now;
    }
    log.set({ media: { cached: endedBefore, started, status: "done" } });
    return { ...waited.value, cached: endedBefore };
  });

export const detailsLive = implement(details, (input) =>
  Effect.gen(function* detailsHandler() {
    const url = yield* linkOf(input.link);
    const current = yield* settings.get;
    const subject = subjectOf(url);
    return yield* answer({
      fn: details.id,
      jobs: (yield* Jobs).details,
      id: jobId(details.id, subject),
      input,
      keepHours: current.keepTextHours,
      shelf: "text",
      schema: DetailsDone,
      subject: input.link,
      work: detailsWork(url).pipe(Effect.map((found) => ({ details: found }))),
    });
  })
);

export const captionsLive = implement(captions, (input) =>
  Effect.gen(function* captionsHandler() {
    const url = yield* linkOf(input.link);
    const current = yield* settings.get;
    const language = input.language ?? null;
    return yield* answer({
      fn: captions.id,
      jobs: (yield* Jobs).captions,
      id: jobId(captions.id, subjectOf(url), language),
      input,
      keepHours: current.keepTextHours,
      shelf: "text",
      schema: CaptionsDone,
      subject: input.link,
      work: captionsWork(url, language).pipe(
        Effect.map(({ found, segments, track }) => ({
          details: found,
          segments,
          track,
        }))
      ),
    });
  })
);

/**
 * A transcript as this worker answers it: a warning a worker from before put a tool's words in,
 * kept for up to a year, says it in this worker's words.
 */
const inOwnWords = <A extends { readonly status: string }>(answered: A): A =>
  "warnings" in answered && Array.isArray(answered.warnings)
    ? { ...answered, warnings: answered.warnings.map(withoutToolWords) }
    : answered;

export const transcriptLive = implement(transcript, (input) =>
  Effect.gen(function* transcriptHandler() {
    const current = yield* settings.get;
    const language = input.language ?? null;
    const { file, link } = input;
    if ((file === undefined) === (link === undefined)) {
      return yield* new MediaFailed({
        message: "Give a link or a file, one of them.",
        reason: "not_a_link",
        steps: [],
        subject:
          link ?? (file === undefined ? "" : `${file.bucket}/${file.key}`),
      });
    }
    const host = yield* Host;
    // yt-dlp follows redirects and opens addresses after the worker's check: a strict read starts
    // only where the guard's network keeps those off this host and its private networks.
    const loose = input.strict === true ? yield* networkProblem(host) : null;
    if (loose !== null) {
      return yield* new MediaFailed({
        message: `A strict transcript starts no job here: ${loose}, so the media guard could reach this host or its private networks. Hold the guard's container to the internet in MEDIA_CONTAINER_ARGS (README, Network).`,
        reason: "unavailable",
        steps: [],
        subject:
          link ?? (file === undefined ? "" : `${file.bucket}/${file.key}`),
      });
    }
    if (file !== undefined) {
      if (!current.fileBuckets.includes(file.bucket)) {
        return yield* new MediaFailed({
          message: `Files are read from the buckets ${current.fileBuckets.join(", ")} only (setting fileBuckets).`,
          reason: "refused",
          steps: [],
          subject: `${file.bucket}/${file.key}`,
        });
      }
      const subject = `${file.bucket}/${file.key}`;
      const id =
        input.strict === true
          ? jobId(transcript.id, "file", subject, language, "strict")
          : jobId(transcript.id, "file", subject, language);
      return inOwnWords(
        yield* answer({
          fn: transcript.id,
          jobs: (yield* Jobs).transcript,
          id,
          input,
          // A stored file can be replaced under the same key: its words are not kept.
          keepHours: 0,
          shelf: "text",
          schema: TranscriptDone,
          subject,
          work: fileTranscriptWork(file, language).pipe(
            Effect.map(({ words }) => ({ ...words, details: null }))
          ),
        })
      );
    }
    const url = yield* linkOf(link ?? "");
    // A strict read is its own job: it must not join, or be answered from, one that followed a
    // link where a strict one would not, or ran on a network that was not held.
    const strict = input.strict === true;
    return inOwnWords(
      yield* answer({
        fn: transcript.id,
        jobs: (yield* Jobs).transcript,
        id: strict
          ? jobId(transcript.id, subjectOf(url), language, "strict")
          : jobId(transcript.id, subjectOf(url), language),
        input,
        keepHours: current.keepTextHours,
        shelf: "text",
        schema: TranscriptDone,
        subject: link ?? url.href,
        work: transcriptWork(url, language, input.strict === true).pipe(
          Effect.map(({ found, words }) => ({ ...words, details: found }))
        ),
      })
    );
  })
);

export const downloadLive = implement(download, (input) =>
  Effect.gen(function* downloadHandler() {
    const url = yield* linkOf(input.link);
    const current = yield* settings.get;
    const storage = yield* Storage;
    const maxHeight = input.max_height ?? null;
    const id = jobId(
      download.id,
      subjectOf(url),
      input.what,
      maxHeight,
      current.bucket
    );
    return yield* answer({
      fn: download.id,
      jobs: (yield* Jobs).download,
      id,
      input,
      keepHours: current.keepFileHours,
      schema: DownloadDone,
      shelf: "files",
      // The file goes after keepFileHours, as its kept answer does, or earlier by hand: an
      // answer holds while its file is there.
      stillThere: (kept) => storage.exists(kept.file.bucket, kept.file.key),
      subject: input.link,
      work: downloadWork(id, url, input.what, maxHeight).pipe(
        Effect.map(({ bytes, contentType, file, found, name }) => ({
          bytes,
          content_type: contentType,
          details: found,
          expires_at: new Date(
            Date.now() + current.keepFileHours * 3_600_000
          ).toISOString(),
          file,
          name,
        }))
      ),
    });
  })
);

/** The link given, or MediaFailed with not_a_link. */
const linkOf = (given: string) =>
  parseLink(given).pipe(
    Effect.mapError(
      ({ message, reason }) =>
        new MediaFailed({ message, reason, steps: [], subject: given })
    )
  );
