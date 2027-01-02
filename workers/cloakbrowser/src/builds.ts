// Which build the browser is handed: the latest CloakHQ offers (or the version CLOAKBROWSER_VERSION
// pins), accepted only when its manifest is signed by CloakHQ's key, names that version on its
// first line, and names one archive for the platform. While following the latest, a version older
// than the one accepted before is refused, so CloakHQ's server cannot roll the browser back to an
// older signed build. A launch asks CloakHQ at most once per `check_every_minutes`, a failed check
// included; between checks, and whenever a check fails, the build accepted last is handed again.
// A check has a few seconds in all, inside the browser's own wait for the answer. The last two
// accepted builds per platform are kept in the worker's `state` scope, so a restart neither asks
// again at once nor loses them.
import { Clock, Effect, Option, Ref, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";

import { Recent } from "./asked.ts";
import { CloakHQ } from "./cloakhq.ts";
import type { CloakHQReads } from "./cloakhq.ts";
import { archiveSha256 } from "./manifest.ts";
import type { ManifestProblem } from "./manifest.ts";

export const VerifiedRecord = Schema.Struct({
  // Read back from state, which other workers can write: held to the shapes a check makes.
  version: Schema.String.check(Schema.isPattern(/^[0-9]+(?:\.[0-9]+){3,4}$/u)),
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
  verified_at: Schema.String,
});
export type Verified = typeof VerifiedRecord.Type;

const KeptRecord = Schema.Struct({
  current: Schema.optionalKey(VerifiedRecord),
  previous: Schema.optionalKey(VerifiedRecord),
  checked_at: Schema.optionalKey(Schema.String),
  checked_for: Schema.optionalKey(
    Schema.String.annotate({
      description: "The pinned version the check was for; absent for latest.",
    })
  ),
  last_problem: Schema.optionalKey(
    Schema.Literals([
      "unreachable",
      "version_rollback",
      "signature_invalid",
      "version_mismatch",
      "archive_missing",
    ]).annotate({
      description: "What the last check ran into, when it ran into something.",
    })
  ),
});
export type Kept = typeof KeptRecord.Type;
/** A record filled one field at a time. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const decodeKept = Schema.decodeUnknownOption(
  Schema.fromJsonString(KeptRecord)
);
const encodeKept = Schema.encodeSync(Schema.fromJsonString(KeptRecord));

/** The most one check with CloakHQ (three reads) may take. */
const CHECK_BUDGET_MS = 6000;
/** A `fresh` check is made at most this often; a fresh call within it reuses the last one. */
export const FRESH_AT_MOST_EVERY_MS = 60_000;

/** Why no new build was accepted. */
export type BuildProblem = "unreachable" | "version_rollback" | ManifestProblem;

export class NoBuild extends Schema.TaggedError<NoBuild>()("NoBuild", {
  problem: Schema.Literals([
    "unreachable",
    "version_rollback",
    "signature_invalid",
    "version_mismatch",
    "archive_missing",
  ]),
}) {}

const keyOf = (tag: string) => `build/${tag}`;

export const readKept = (tag: string) =>
  Effect.gen(function* read() {
    const kv = yield* KeyValueStore.KeyValueStore;
    const raw = yield* kv.get(keyOf(tag));
    return raw === undefined
      ? {}
      : Option.getOrElse(decodeKept(raw), () => ({}));
  });

const writeKept = (tag: string, kept: Kept) =>
  Effect.gen(function* write() {
    const kv = yield* KeyValueStore.KeyValueStore;
    yield* kv.set(keyOf(tag), encodeKept(kept));
  });

const BUILD_ID =
  /^cloakbrowser-(?<version>[0-9]+(?:\.[0-9]+){3,4})-(?<tag>[a-z0-9-]+)-[0-9a-f]{12}$/u;

/**
 * What the browser calls a build. The hash's start too: a rebuild of a version under the same number
 * gets a folder of its own, never the one a running browser still uses.
 */
export const buildIdOf = (
  { sha256, version }: Pick<Verified, "sha256" | "version">,
  tag: string
): string => `cloakbrowser-${version}-${tag}-${sha256.slice(0, 12)}`;

/** The version and platform in such an id; nothing for an id that is not one. */
export const partsOf = (
  id: string
): { readonly tag: string; readonly version: string } | undefined => {
  const { tag, version } = BUILD_ID.exec(id)?.groups ?? {};
  return tag === undefined || version === undefined
    ? undefined
    : { tag, version };
};

/** -1, 0 or 1 as version `a` is older than, the same as, or newer than `b`. */
export const compareVersions = (a: string, b: string): number => {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) {
      return Math.sign(diff);
    }
  }
  return 0;
};

/** A check's failure as the reason it gives: a refusal of its own, else CloakHQ not answering. */
const asNoBuild = (cause: unknown): NoBuild =>
  cause instanceof NoBuild ? cause : new NoBuild({ problem: "unreachable" });

/** Ask CloakHQ for the pinned version or its latest, and check its manifest. */
const check = (
  cloakhq: CloakHQReads,
  tag: string,
  current: Verified | undefined,
  budgetMs: number
) =>
  Effect.gen(function* checkBuild() {
    const following = cloakhq.pinned === "";
    const version = following ? yield* cloakhq.latest(tag) : cloakhq.pinned;
    if (
      following &&
      current !== undefined &&
      compareVersions(version, current.version) < 0
    ) {
      return yield* new NoBuild({ problem: "version_rollback" });
    }
    const fetched = yield* cloakhq.manifest(version);
    const checked = archiveSha256(
      fetched.manifest,
      fetched.signature,
      version,
      tag,
      cloakhq.signingKey
    );
    if ("problem" in checked) {
      return yield* new NoBuild({ problem: checked.problem });
    }
    const now = new Date(yield* Clock.currentTimeMillis).toISOString();
    return { sha256: checked.sha256, verified_at: now, version };
  }).pipe(Effect.timeout(Math.max(0, budgetMs)), Effect.mapError(asNoBuild));

export interface Outcome {
  /** The build to hand, if any build was ever accepted. */
  readonly build: Verified | undefined;
  /** When CloakHQ was last asked, kept or (a status call's or a look's) in the last minute. */
  readonly checked_at?: string | undefined;
  /** What the latest check accepted, kept or not. */
  readonly found?: Verified | undefined;
  /** What the latest check ran into, when it ran into something. */
  readonly problem: BuildProblem | undefined;
  readonly kept: Kept;
}

export interface Asking {
  readonly check_every_minutes: number;
  /** Check now, past the interval (but at most once a minute). */
  readonly fresh?: boolean;
  /** Keep what the check finds (a launch); false reports it only (status, the hourly look). */
  readonly persist: boolean;
  /** When the check must be done by (clock milliseconds), below its own six seconds. */
  readonly deadline_ms?: number;
}

/** Whether `ms` is at least zero and below `limit` (a time in the future counts as outside). */
const within = (ms: number, limit: number) => ms >= 0 && ms < limit;

/** Whether a check with CloakHQ is due. */
const isDue = (
  kept: Kept,
  asking: Asking,
  pinned: string,
  now: number,
  askedAt: number | undefined
): boolean => {
  const checkedAt =
    kept.checked_at === undefined ? Number.NaN : Date.parse(kept.checked_at);
  const age = now - checkedAt;
  // A check in the future (the clock went back) counts as due.
  const intervalDue =
    (kept.checked_for ?? "") !== pinned ||
    kept.current === undefined ||
    !within(age, asking.check_every_minutes * 60_000);
  const freshDue =
    asking.fresh === true && !within(age, FRESH_AT_MOST_EVERY_MS);
  const askedLately =
    askedAt !== undefined && within(now - askedAt, FRESH_AT_MOST_EVERY_MS);
  // A launch checks whenever one is due; a status call or a look (which keep nothing) at most once a
  // minute, so polling it cannot hammer CloakHQ.
  return asking.persist
    ? intervalDue || (freshDue && !askedLately)
    : (intervalDue || freshDue) && !askedLately;
};

/** What to keep after a check at `now`, and the build to hand. */
const afterCheck = (
  kept: Kept,
  pinned: string,
  now: number,
  accepted: Verified | undefined,
  problem: BuildProblem | undefined
) => {
  const next: Mutable<Kept> = { checked_at: new Date(now).toISOString() };
  if (pinned !== "") {
    next.checked_for = pinned;
  }
  const same =
    accepted !== undefined &&
    kept.current?.version === accepted.version &&
    kept.current.sha256 === accepted.sha256;
  const handed = handedAfter(kept, pinned, accepted, same);
  if (problem !== undefined) {
    next.last_problem = problem;
  }
  if (handed !== undefined) {
    next.current = handed;
  }
  const previous =
    accepted === undefined || same ? kept.previous : kept.current;
  if (previous !== undefined) {
    next.previous = previous;
  }
  return { handed, next };
};

/**
 * The build to hand after a check: the one accepted (kept as it was when it is the same build), or
 * after a failed check the build accepted before, except for a newly pinned version, which is not
 * swapped for another build.
 */
const handedAfter = (
  kept: Kept,
  pinned: string,
  accepted: Verified | undefined,
  same: boolean
): Verified | undefined => {
  if (accepted !== undefined) {
    return same ? kept.current : accepted;
  }
  const newlyPinned =
    (kept.checked_for ?? "") !== pinned &&
    pinned !== "" &&
    kept.current?.version !== pinned;
  return newlyPinned ? undefined : kept.current;
};

/** The build to hand the browser for `tag`, checking with CloakHQ first when one is due. */
export const currentBuild = (tag: string, asking: Asking) =>
  Effect.gen(function* current() {
    const cloakhq = yield* CloakHQ;
    const kept = yield* readKept(tag);
    const now = yield* Clock.currentTimeMillis;
    const memory = yield* Recent;
    const recent = (yield* Ref.get(memory)).get(tag);
    if (!isDue(kept, asking, cloakhq.pinned, now, recent?.at)) {
      // A status call within a minute of a check gets what that check found; otherwise the
      // problem the last kept check ran into.
      const lately =
        !asking.persist &&
        recent !== undefined &&
        within(now - recent.at, FRESH_AT_MOST_EVERY_MS);
      return {
        // What the browser would be handed: none for a new pin not yet checked.
        build: handedAfter(kept, cloakhq.pinned, undefined, false),
        checked_at: lately
          ? new Date(recent.at).toISOString()
          : kept.checked_at,
        found: lately ? recent.found : undefined,
        kept,
        problem: lately ? recent.problem : kept.last_problem,
      } satisfies Outcome;
    }
    // What is left of the caller's time, measured as the check starts.
    const budget = Math.min(
      CHECK_BUDGET_MS,
      (asking.deadline_ms ?? Number.POSITIVE_INFINITY) -
        (yield* Clock.currentTimeMillis)
    );
    const checked = yield* Effect.result(
      check(cloakhq, tag, kept.current, budget)
    );
    const accepted = checked._tag === "Success" ? checked.success : undefined;
    const problem =
      checked._tag === "Failure" ? checked.failure.problem : undefined;
    yield* Ref.update(memory, (map) =>
      new Map(map).set(tag, { at: now, found: accepted, problem })
    );
    const { handed, next } = afterCheck(
      kept,
      cloakhq.pinned,
      now,
      accepted,
      problem
    );
    // A failed check waits out the interval too, when there is a build to hand meanwhile.
    const keep = asking.persist && handed !== undefined;
    if (keep) {
      yield* writeKept(tag, next);
    }
    return {
      // Status keeps nothing: what the browser would be handed now.
      build: asking.persist
        ? handed
        : handedAfter(kept, cloakhq.pinned, undefined, false),
      checked_at: new Date(now).toISOString(),
      found: accepted,
      kept: keep ? next : kept,
      problem,
    } satisfies Outcome;
  });
