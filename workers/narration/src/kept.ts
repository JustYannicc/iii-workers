// Ended batches, kept in iii's state worker (scope `narration`): the last done answer of a job
// under `<job>`, its last failure under `<job>#failed`, each with when it ended. Asking again,
// here or after a restart, gets the same files instead of a new bill, and a failure nobody heard
// is told to whoever asks next. Each answer is told once without `cached`: that first telling is
// claimed with state::compare-and-set, so two callers at once, in any process, never both hear
// the billed figures.
import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";

import { deleteObject, headObject, putObject } from "./callees.ts";
import { DoneSchema, FailedSchema, NarrationRefused } from "./contracts.ts";
import type { Done, Failed } from "./contracts.ts";

/** The state scope that holds ended batches. */
export const SCOPE = "narration";

const RememberedSchema = Schema.Struct({
  answer: Schema.Union([DoneSchema, FailedSchema]),
  at: Schema.Finite,
  delivered: Schema.Boolean,
  /** The render that ended with it: a claim is only ever about one render's answer. */
  render: Schema.String,
});
type Remembered = typeof RememberedSchema.Type;
const decodeRemembered = Schema.decodeUnknownOption(RememberedSchema);

/** Where a job's answer of this status is kept. */
const keyOf = (job: string, status: "done" | "failed") =>
  status === "done" ? job : `${job}#failed`;

const unavailable = (what: string) => (failed: CallFailed) =>
  new NarrationRefused({
    message:
      failed.code === "function_not_found"
        ? `${what}: its worker is not on this engine`
        : `${what}: ${failed.functionId} answered ${failed.code}`,
    reason: "unavailable",
  });

const withoutBilled = (attempts: Done["attempts"]) =>
  attempts.map(({ characters_billed: _billed, ...attempt }) => attempt);

/** A done answer as it is told again: cached, and the billed figures, told once already, left out. */
export const doneToldAgain = (answer: Done): Done => ({
  ...answer,
  attempts: withoutBilled(answer.attempts),
  cached: true,
  clips: answer.clips.map(({ characters_billed: _billed, ...clip }) => ({
    ...clip,
    cached: true,
  })),
});

/** A failed answer as it is told again: cached, its billed figures left out. */
export const failedToldAgain = (answer: Failed): Failed => ({
  ...answer,
  attempts: withoutBilled(answer.attempts),
  cached: true,
});

/** An ended answer as it is told again. */
export const toldAgain = (answer: Done | Failed): Done | Failed =>
  answer.status === "done" ? doneToldAgain(answer) : failedToldAgain(answer);

/** The files a stored done record names: those a render that replaces it no longer needs. */
const namedFiles = (stored: typeof stateGet.output.Type) =>
  Option.match(decodeRemembered(stored), {
    onNone: () => [],
    onSome: ({ answer }) =>
      answer.status === "done"
        ? answer.clips.map((clip) => clip.object.key)
        : [],
  });

/** What keeping an answer came to. */
export interface Keeping {
  /** It is in state, not yet told. */
  readonly kept: boolean;
  /** Its swap went unanswered: it may still land, over `expected` only. */
  readonly mayLand: boolean;
  /** A newer render's answer was there: this one never goes into state. */
  readonly superseded: boolean;
  /** What was there when it was kept, or tried to be: a late landing lands only over this. */
  readonly expected: typeof stateGet.output.Type;
  /** The files the answer it replaced named, once it did replace it. */
  readonly replaced: readonly string[];
}

const UNKEPT: Keeping = {
  expected: null,
  kept: false,
  mayLand: false,
  replaced: [],
  superseded: false,
};

/**
 * Keeps an ended answer, not yet told: swapped in over exactly what was there, so a write that
 * lands late (its call timed out) lands only if nothing changed since. A swap that lost to an
 * older answer changing (another telling marked it told) is tried again over what is there now;
 * one that lost to a newer render's answer leaves that in place. A failure is said, never the
 * batch's.
 */
export const keep = (
  job: string,
  render: string,
  answer: Done | Failed
): Effect.Effect<Keeping, never, IIIWorker> =>
  Effect.gen(function* keepAnswer() {
    const key = keyOf(job, answer.status);
    const value = { answer, at: Date.now(), delivered: false, render };
    for (let left = 5; left > 0; left -= 1) {
      const stored = yield* call(stateGet, { key, scope: SCOPE });
      const there = decodeRemembered(stored);
      if (Option.isSome(there) && there.value.at > value.at) {
        // A newer render's answer: it stands, and nothing of this one goes over it.
        return { ...UNKEPT, superseded: true };
      }
      const swapped = yield* call(
        stateSwap,
        stored === null
          ? { key, scope: SCOPE, value }
          : { expected: stored, key, scope: SCOPE, value }
      ).pipe(
        Effect.map((result) => (result.swapped ? "kept" : "lost")),
        Effect.catchTag("CallFailed", ({ code }) =>
          Effect.logWarning(
            `the ended batch was not kept in state (${code})`
          ).pipe(Effect.as("unanswered" as const))
        )
      );
      if (swapped !== "lost") {
        const keeping: Keeping = {
          expected: stored,
          kept: swapped === "kept",
          mayLand: swapped === "unanswered",
          replaced: swapped === "kept" ? namedFiles(stored) : [],
          superseded: false,
        };
        return keeping;
      }
    }
    return UNKEPT;
  }).pipe(
    Effect.catchTag("CallFailed", ({ code }) =>
      Effect.logWarning(`the ended batch was not kept in state (${code})`).pipe(
        Effect.as(UNKEPT)
      )
    )
  );

/** What claiming an answer that could not be kept came to. */
export interface Claimed {
  /** This telling is the first. */
  readonly first: boolean;
  /** The files of a done answer this one replaced in state, to be deleted whoever is first. */
  readonly replaced: readonly string[];
}

/**
 * Claims the first telling of an answer whose keeping failed or may still land. State is the
 * authority wherever this render's record is, or can be put: this render's record already told
 * means not first; not yet told, the caller whose swap marks it told is first; still what the
 * keeping expected, the caller whose swap puts it there told is first, and a late keeping then
 * fails. Only a third render's record, or state not answering, leaves it to `unkept`.
 */
export const claimUnkept = (
  job: string,
  render: string,
  answer: Done | Failed,
  keeping: Keeping,
  unkept: () => boolean
): Effect.Effect<Claimed, never, IIIWorker> => {
  // Once this render's record is, or may be, in state, state decides: a state that does not
  // answer then means not first, never a second first telling.
  let reachesState = keeping.mayLand;
  let swapping = false;
  const { expected } = keeping;
  return Effect.gen(function* claim() {
    // Never in state, and never to be: the process decides, and state is left as it is.
    if (keeping.superseded) {
      return { first: unkept(), replaced: [] };
    }
    const key = keyOf(job, answer.status);
    // Its keeping lands only over `expected`, so once this render's record is there it replaced that.
    const replaced = namedFiles(expected);
    for (let left = 5; left > 0; left -= 1) {
      const stored = yield* call(stateGet, { key, scope: SCOPE });
      const kept = decodeRemembered(stored);
      const ours = Option.isSome(kept) && kept.value.render === render;
      reachesState ||= ours;
      if (ours && kept.value.delivered) {
        return { first: false, replaced };
      }
      const asExpected = JSON.stringify(stored) === JSON.stringify(expected);
      // Another render's record: had ours reached state, it was replaced there, not left untold.
      if (!ours && !asExpected) {
        return { first: reachesState ? false : unkept(), replaced: [] };
      }
      const value = { answer, at: Date.now(), delivered: true, render };
      // While this swap is out, this render's record may land: an unanswered swap is still
      // state's to decide. One that answered and lost put nothing there.
      swapping = true;
      const swapped = yield* call(
        stateSwap,
        stored === null
          ? { key, scope: SCOPE, value }
          : { expected: stored, key, scope: SCOPE, value }
      );
      swapping = false;
      if (swapped.swapped) {
        return { first: true, replaced };
      }
    }
    return { first: false, replaced: [] };
  }).pipe(
    Effect.catchTag("CallFailed", ({ code }) =>
      Effect.logWarning(
        `the first telling could not be claimed in state (${code})`
      ).pipe(
        Effect.andThen(
          Effect.sync((): Claimed => ({
            first: reachesState || swapping ? false : unkept(),
            replaced: [],
          }))
        )
      )
    )
  );
};

/**
 * Whether this telling of the job's answer of `status` is the first: its `delivered` is set with
 * compare-and-set, and only the caller whose swap lands is first. With nothing kept (state was
 * away when the batch ended), `unkept` decides. When state does not answer, it is not first: an
 * answer may then go out without its billed figures, never with them twice.
 */
export const claimFirst = (
  job: string,
  status: "done" | "failed",
  render: string,
  unkept: () => boolean
) =>
  Effect.gen(function* claim() {
    const key = keyOf(job, status);
    const stored = yield* call(stateGet, { key, scope: SCOPE });
    const kept = decodeRemembered(stored);
    // Nothing kept of this render (another render's answer is about other calls): `unkept` decides.
    if (Option.isNone(kept) || kept.value.render !== render) {
      return unkept();
    }
    if (kept.value.delivered) {
      return false;
    }
    // `delivered` only ever turns true: a swap that does not land lost to another first telling.
    const swapped = yield* call(stateSwap, {
      expected: stored,
      key,
      scope: SCOPE,
      value: { ...kept.value, delivered: true },
    });
    return swapped.swapped;
  }).pipe(Effect.catchTag("CallFailed", () => Effect.succeed(false)));

const StorageErrorSchema = Schema.Struct({ code: Schema.String });
const decodeStorageError = Schema.decodeUnknownOption(
  Schema.fromJsonString(StorageErrorSchema)
);

/** iii's storage worker's own code: in its JSON message, at the start of it, else the call's. */
export const storageCode = (failed: CallFailed) =>
  Option.match(decodeStorageError(failed.message), {
    onNone: () =>
      /^(?<code>[A-Z][A-Z_]{2,40})\b/u.exec(failed.message)?.groups?.code ??
      failed.code,
    onSome: ({ code }) => code,
  });

/**
 * Gone means iii's storage worker said there is no such object (`OBJECT_NOT_FOUND`), nothing
 * else: a provider failing in words that mention something missing is not the file gone, and
 * rendering again would bill again.
 */
const goneSaid = (failed: CallFailed) =>
  storageCode(failed) === "OBJECT_NOT_FOUND";

const readKept = (job: string, status: "done" | "failed") =>
  call(stateGet, { key: keyOf(job, status), scope: SCOPE }).pipe(
    Effect.map((stored) => decodeRemembered(stored)),
    Effect.mapError(unavailable("reading kept batches"))
  );

/** Whether every file a done answer names is still in storage. */
export const filesThere = (answer: Done) =>
  Effect.forEach(
    answer.clips,
    (clip) =>
      call(headObject, clip.object).pipe(
        Effect.as(true),
        Effect.catchTag("CallFailed", (failed) =>
          goneSaid(failed)
            ? Effect.succeed(false)
            : Effect.fail(unavailable("checking the kept files")(failed))
        )
      ),
    { concurrency: 8 }
  ).pipe(Effect.map((present) => present.every(Boolean)));

/** A done answer whose files are gone from storage, as the failure it now is. */
const goneFailure = (answer: Done): Failed => {
  const message =
    "Its files were removed from storage before anyone heard it. Call again: it renders anew.";
  const failure: Failed = {
    attempts: answer.attempts,
    cached: false,
    failed: answer.clips.map((clip) => ({
      id: clip.id,
      message,
      reason: "storage",
    })),
    job: answer.job,
    message,
    status: "failed",
  };
  return answer.preset === undefined
    ? failure
    : { ...failure, preset: answer.preset };
};

/** A kept answer as this caller is told it: first, or again. */
const told = (job: string, kept: Remembered) =>
  claimFirst(job, kept.answer.status, kept.render, () => false).pipe(
    Effect.map((first) => (first ? kept.answer : toldAgain(kept.answer)))
  );

/**
 * What is kept of a job. A read that fails is refused, never taken for nothing kept: rendering
 * again would bill again. Only one telling is claimed per call: the answer the caller will hear.
 */
export const remembered = (
  job: string,
  wanted: "latest" | "for-clips"
): Effect.Effect<Option.Option<Done | Failed>, NarrationRefused, IIIWorker> =>
  Effect.gen(function* readRemembered() {
    const failure = yield* readKept(job, "failed");
    const done = yield* readKept(job, "done");
    let doneThere = Option.none<Remembered>();
    if (Option.isSome(done) && done.value.answer.status === "done") {
      if (yield* filesThere(done.value.answer)) {
        doneThere = done;
      } else if (!done.value.delivered) {
        // Its files went before anyone heard it: it is told as a failure, so what it billed is said.
        const first = yield* claimFirst(
          job,
          "done",
          done.value.render,
          () => false
        );
        if (first) {
          return Option.some(goneFailure(done.value.answer));
        }
      }
    }
    if (wanted === "latest") {
      const [newest] = [failure, doneThere]
        .flatMap((kept) => (Option.isSome(kept) ? [kept.value] : []))
        .toSorted((a, b) => b.at - a.at);
      return newest === undefined
        ? Option.none()
        : Option.some(yield* told(job, newest));
    }
    // For a call with clips: a failure nobody heard is told first, then the done answer.
    if (Option.isSome(failure) && !failure.value.delivered) {
      const answer = yield* told(job, failure.value);
      if (!answer.cached) {
        return Option.some(answer);
      }
    }
    return Option.isSome(doneThere)
      ? Option.some(yield* told(job, doneThere.value))
      : Option.none();
  });

/**
 * Whether the bucket takes files: asked once before a batch starts, by putting an empty file and
 * deleting it, so a missing bucket, a storage worker that is not there or credentials that may not
 * write refuse before anything is billed, whatever a provider answers to reads. A delete that
 * fails is said, never the batch's.
 */
export const bucketReady = (bucket: string, job: string) => {
  const key = `${job}/.ready`;
  return call(putObject, {
    body_base64: "",
    bucket,
    content_type: "application/octet-stream",
    key,
  }).pipe(
    Effect.andThen(
      call(deleteObject, { bucket, key }).pipe(
        Effect.catchTag("CallFailed", ({ code }) =>
          Effect.logWarning(`the bucket's probe file was not deleted (${code})`)
        )
      )
    ),
    Effect.asVoid,
    Effect.catchTag("CallFailed", (failed) =>
      Effect.fail(
        new NarrationRefused({
          message:
            failed.code === "function_not_found"
              ? "iii's storage worker is not on this engine; nothing was rendered"
              : `the bucket ${bucket} does not take files (${storageCode(failed)}); nothing was rendered`,
          reason: "unavailable",
        })
      )
    )
  );
};
