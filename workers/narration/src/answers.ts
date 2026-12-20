// What a batch answers: the job a request names, and its answer built from what it came to,
// whether it ended by itself or was cut short. Pure.
import { createHash } from "node:crypto";

import type { Done, Failed } from "./contracts.ts";
import type { BatchRequest, Outcome } from "./render.ts";
import { attemptsOf } from "./tally.ts";
import type { Tally } from "./tally.ts";

/** What a batch answers once it has ended. */
export type Ended = Done | Failed;

/** A request and the preset it resolved to, as the batch keeps it. */
export type Started = BatchRequest & { readonly preset: string | null };

/** The job a request names: the same clips in the same voice, format and words, kept in the same bucket. */
export const jobOf = (
  request: Omit<BatchRequest, "job" | "concurrency" | "speakSeconds">
) =>
  `n${createHash("sha256")
    .update(
      JSON.stringify([
        1,
        request.bucket,
        request.language ?? null,
        request.resolution.preset,
        request.resolution.chain,
        request.resolution.fallback,
        request.resolution.tag ?? null,
        request.format,
        request.words,
        request.clips.map((clip) => [clip.id, clip.text]),
      ])
    )
    .digest("hex")
    .slice(0, 24)}`;

/** What a batch answers, from what it came to. */
export const endedOf = (request: Started, outcome: Outcome): Ended => {
  const answer: Ended =
    outcome.status === "done"
      ? {
          attempts: outcome.attempts,
          cached: false,
          clips: outcome.clips.map((clip) => ({ ...clip, cached: false })),
          fell_back: outcome.fell_back,
          job: request.job,
          status: "done",
        }
      : {
          attempts: outcome.attempts,
          cached: false,
          failed: outcome.failed,
          job: request.job,
          message: outcome.message,
          status: "failed",
        };
  return request.preset === null
    ? answer
    : { ...answer, preset: request.preset };
};

/** A batch ended from outside: what its tally says it did, why, and each clip it left undone. */
export const cutShort = (
  request: Started,
  tally: Tally,
  message: string,
  reason: "timeout" | "failed"
): Outcome => {
  const kept = new Set(
    (tally.current?.outcomes ?? []).flatMap((outcome) =>
      outcome.kept === undefined ? [] : [outcome.id]
    )
  );
  // A clip that already failed keeps its own reason: that of the voice being tried, else the
  // last voice tried to its end.
  const recorded = new Map(
    (
      tally.current?.outcomes.flatMap((outcome) =>
        outcome.failure === undefined ? [] : [outcome.failure]
      ) ??
      tally.attempts.at(-1)?.failed ??
      []
    ).map((failure) => [failure.id, failure])
  );
  return {
    attempts: attemptsOf(tally),
    failed: request.clips
      .filter((clip) => !kept.has(clip.id))
      .map((clip) => recorded.get(clip.id) ?? { id: clip.id, message, reason }),
    message,
    status: "failed",
  };
};
