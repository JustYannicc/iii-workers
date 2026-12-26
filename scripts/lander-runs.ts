// What the lander (scripts/lander.ts) reads from its own earlier runs: the verdicts a run could
// only leave as annotations, and what the last train asks of the next: to be of one, or to split a
// red batch, and which pull requests of it. Only runs of land.yml on main count (isLandRun), and
// only what their pick and finish jobs, main's own code, annotated. Every list is read to its last
// page.
import { Schema } from "effect";

import type { PreviousTrain, Suspect } from "./lander-decision.ts";
import {
  finishSettled,
  parseSplitNote,
  previousTrain,
  SPLIT_TRAIN,
} from "./lander-decision.ts";
import {
  api,
  apiBatch,
  apiAsync,
  firstLine,
  lines,
  repo,
  SHA,
  throwIfRateLimited,
} from "./lander-io.ts";
import type { RestRequestAccounting } from "./lander-io.ts";
import type { NotedVerdict } from "./lander-queue.ts";
import {
  isLandRun,
  LANDER_JOBS,
  parseVerdictNote,
  VERDICT_TITLE,
  windowStart,
} from "./lander-queue.ts";

const RunSchema = Schema.Struct({
  conclusion: Schema.NullOr(Schema.String),
  checkSuiteId: Schema.NullOr(Schema.Int),
  createdAt: Schema.String,
  event: Schema.String,
  headBranch: Schema.String,
  headRepository: Schema.String,
  id: Schema.Int,
  path: Schema.String,
  runStartedAt: Schema.NullOr(Schema.String),
  repository: Schema.String,
  updatedAt: Schema.String,
});
const decodeRun = Schema.decodeUnknownSync(Schema.fromJsonString(RunSchema));

const CheckRunSchema = Schema.Struct({
  annotationsCount: Schema.Int,
  completedAt: Schema.NullOr(Schema.String),
  conclusion: Schema.NullOr(Schema.String),
  id: Schema.Int,
  name: Schema.String,
  startedAt: Schema.NullOr(Schema.String),
  status: Schema.String,
});
type RunCheck = typeof CheckRunSchema.Type;
const decodeCheckRun = Schema.decodeUnknownSync(
  Schema.fromJsonString(CheckRunSchema)
);

const AnnotationSchema = Schema.Struct({
  message: Schema.String,
  title: Schema.String,
});
const decodeAnnotation = Schema.decodeUnknownSync(
  Schema.fromJsonString(AnnotationSchema)
);

const LandingNoteSchema = Schema.Struct({
  base: Schema.String,
  number: Schema.Int,
  prefix: Schema.Int,
  runUrl: Schema.String,
  sha: Schema.String,
  tree: Schema.String,
  /** The other pull requests of its batch, when CI ran on them together only. */
  together: Schema.optional(Schema.Array(Schema.Int)),
  /** The ARM64 release rehearsal it asked for was skipped, not passed. */
  rehearsalSkipped: Schema.optional(Schema.Boolean),
});
const decodeLandingNote = Schema.decodeUnknownSync(LandingNoteSchema);
export type LandingNote = typeof LandingNoteSchema.Type;

/** The annotation that keeps a confirmed merge's missing landing comment retryable. */
export const LANDING_TITLE = "Lander unsaid landing";

/** The data a later pick needs to finish the comment for a confirmed merge. */
export const landingNoteMessage = (note: LandingNote): string =>
  `#${note.number} merged as ${note.sha}; checking the landed tree and posting its landing comment is pending. ${JSON.stringify(note)}`;

const parseLandingNote = (message: string): LandingNote | undefined => {
  const start = message.indexOf("{");
  if (start === -1) {
    return undefined;
  }
  try {
    const note = decodeLandingNote(JSON.parse(message.slice(start)));
    return note.number > 0 &&
      note.prefix > 0 &&
      SHA.test(note.base) &&
      SHA.test(note.sha) &&
      SHA.test(note.tree) &&
      note.runUrl.startsWith("https://")
      ? note
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * How many of the latest Land runs with a finish job are read back for the last one that settled. A
 * run that was cancelled while it waited has none: on a busy day dozens of those lie between two
 * trains, so they don't count.
 */
const RUNS_READ_BACK = 30;

/** Landing comments that could not be posted are retried for this many hours. */
export const LANDING_RETRY_WINDOW_HOURS = 6;

export const landingRetrySince = (nowMs = Date.now()): string =>
  new Date(nowMs - LANDING_RETRY_WINDOW_HOURS * 3600 * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/u, "Z");

/** The earlier-run reader's API seam, used to count the calls the queue needs. */
export interface EarlierRunsIo {
  readonly api: (
    args: readonly string[],
    accounting?: RestRequestAccounting
  ) => string;
  readonly apiBatch: (
    requests: readonly (readonly string[])[],
    accounting?: RestRequestAccounting
  ) => Promise<readonly string[]>;
}
const defaultIo: EarlierRunsIo = {
  api,
  apiBatch: async (requests, accounting) =>
    await apiBatch(requests, apiAsync, undefined, accounting),
};

/** The completed Land runs created since `since`, newest first, other than this one. */
const landRuns = (
  runId: string,
  since: string,
  accounting: RestRequestAccounting,
  io: EarlierRunsIo
): (typeof RunSchema.Type)[] =>
  lines(
    io.api(
      [
        "--paginate",
        `repos/${repo()}/actions/workflows/land.yml/runs?branch=main&status=completed&created=%3E%3D${encodeURIComponent(since)}&per_page=100`,
        "--jq",
        '.workflow_runs[] | {id, checkSuiteId: .check_suite_id, conclusion, createdAt: .created_at, event, path, runStartedAt: .run_started_at, headBranch: .head_branch, updatedAt: .updated_at, repository: (.repository.full_name // ""), headRepository: (.head_repository.full_name // "")}',
      ],
      accounting
    )
  )
    .map((line) => decodeRun(line))
    .filter(
      (each) =>
        String(each.id) !== runId &&
        each.createdAt >= since &&
        isLandRun(each, repo())
    )
    .toSorted((left, right) => right.id - left.id);

/** Every attempt of the check runs in a Land workflow run's check suite. */
const landChecksRequest = (id: number): readonly string[] => [
  "--paginate",
  `repos/${repo()}/check-suites/${id}/check-runs?filter=all&per_page=100`,
  "--jq",
  ".check_runs[] | {id, name, status, conclusion, startedAt: .started_at, completedAt: .completed_at, annotationsCount: (.output.annotations_count // 0)}",
];

const decodeLandChecks = (response: string): RunCheck[] =>
  lines(response).map((line) => decodeCheckRun(line));

const annotationsRequest = (checkRun: RunCheck): readonly string[] => [
  "--paginate",
  `repos/${repo()}/check-runs/${checkRun.id}/annotations?per_page=100`,
  "--jq",
  '.[] | {title: (.title // ""), message: (.message // "")}',
];

const decodeAnnotations = (
  response: string
): (typeof AnnotationSchema.Type)[] =>
  lines(response).map((line) => decodeAnnotation(line));

/** What the last settled finish asks of the next train. */
interface LastTrain {
  readonly previous: PreviousTrain;
  /** The suspects of a red batch it named; undefined when it named none, or none that can be read. */
  readonly suspects?: readonly Suspect[] | undefined;
}

export interface EarlierRuns extends LastTrain {
  /** The verdicts left as annotations, by pull request. */
  readonly verdicts: ReadonlyMap<number, readonly NotedVerdict[]>;
  /** Confirmed merges whose landing comment still needs to be posted. */
  readonly landings: readonly LandingNote[];
  /** Landing comments outside the retry window, found while reading verdict annotations. */
  readonly notRetriedLandings: readonly LandingNote[];
}

export interface EarlierRunsOptions {
  readonly includeTrainHistory?: boolean;
  readonly landingRetrySince?: string;
  readonly readVerdicts?: boolean;
  readonly verdictsSince?: string;
}

const failureSuiteIds = (
  runs: readonly (typeof RunSchema.Type)[]
): number[] => [
  ...new Set(
    runs.flatMap((each) =>
      each.conclusion !== "success" &&
      each.runStartedAt !== null &&
      each.checkSuiteId !== null
        ? [each.checkSuiteId]
        : []
    )
  ),
];

const loadCheckRuns = async (
  suiteIds: readonly number[],
  checkRuns: Map<number, RunCheck[]>,
  io: EarlierRunsIo,
  accounting: RestRequestAccounting
): Promise<void> => {
  const responses = await io.apiBatch(
    suiteIds.map((id) => landChecksRequest(id)),
    accounting
  );
  for (const [index, id] of suiteIds.entries()) {
    checkRuns.set(id, decodeLandChecks(responses[index] ?? ""));
  }
};

const checkRunsFor = async (
  id: number,
  checkRuns: Map<number, RunCheck[]>,
  io: EarlierRunsIo,
  accounting: RestRequestAccounting
): Promise<RunCheck[]> => {
  const known = checkRuns.get(id);
  if (known !== undefined) {
    return known;
  }
  await loadCheckRuns([id], checkRuns, io, accounting);
  return checkRuns.get(id) ?? [];
};

const loadAnnotations = async (
  checks: readonly RunCheck[],
  checkAnnotations: Map<number, (typeof AnnotationSchema.Type)[]>,
  io: EarlierRunsIo,
  accounting: RestRequestAccounting
): Promise<void> => {
  const unread = checks.filter(
    (checkRun) => !checkAnnotations.has(checkRun.id)
  );
  const responses = await io.apiBatch(
    unread.map((checkRun) => annotationsRequest(checkRun)),
    accounting
  );
  for (const [index, checkRun] of unread.entries()) {
    checkAnnotations.set(
      checkRun.id,
      decodeAnnotations(responses[index] ?? "")
    );
  }
};

const annotationsFor = async (
  checkRun: RunCheck,
  checkAnnotations: Map<number, (typeof AnnotationSchema.Type)[]>,
  io: EarlierRunsIo,
  accounting: RestRequestAccounting
): Promise<(typeof AnnotationSchema.Type)[]> => {
  if (!checkAnnotations.has(checkRun.id)) {
    await loadAnnotations([checkRun], checkAnnotations, io, accounting);
  }
  return checkAnnotations.get(checkRun.id) ?? [];
};

const notedCheckRuns = (
  runs: readonly (typeof RunSchema.Type)[],
  checkRuns: ReadonlyMap<number, readonly RunCheck[]>,
  readVerdicts: boolean,
  verdictsSince: string,
  landingSince: string
): RunCheck[] => {
  const noted = new Map<number, RunCheck>();
  for (const run of runs) {
    if (run.conclusion === "success" || run.checkSuiteId === null) {
      continue;
    }
    const verdictEligible = readVerdicts && run.createdAt >= verdictsSince;
    const landingEligible = run.createdAt >= landingSince;
    for (const checkRun of checkRuns.get(run.checkSuiteId) ?? []) {
      const readsVerdict = verdictEligible && checkRun.name === "pick";
      const readsFinish =
        checkRun.name === "finish" && (verdictEligible || landingEligible);
      if ((readsVerdict || readsFinish) && checkRun.annotationsCount > 0) {
        noted.set(checkRun.id, checkRun);
      }
    }
  }
  return [...noted.values()];
};

interface EarlierRunNotes {
  readonly landings: readonly LandingNote[];
  readonly notRetriedLandings: readonly LandingNote[];
  readonly verdicts: ReadonlyMap<number, readonly NotedVerdict[]>;
}

const notesFromRuns = (
  runs: readonly (typeof RunSchema.Type)[],
  checkRuns: ReadonlyMap<number, readonly RunCheck[]>,
  checkAnnotations: ReadonlyMap<
    number,
    readonly (typeof AnnotationSchema.Type)[]
  >,
  readVerdicts: boolean,
  verdictsSince: string,
  landingCutoff: string
): EarlierRunNotes => {
  const verdicts = new Map<number, NotedVerdict[]>();
  const landings = new Map<string, LandingNote>();
  const notRetriedLandings = new Map<string, LandingNote>();
  for (const each of runs.filter((one) => one.conclusion !== "success")) {
    if (each.runStartedAt === null || each.checkSuiteId === null) {
      continue;
    }
    const checks = checkRuns.get(each.checkSuiteId) ?? [];
    for (const checkRun of checks.filter(
      (one) => LANDER_JOBS.has(one.name) && one.annotationsCount > 0
    )) {
      const notes = checkAnnotations.get(checkRun.id) ?? [];
      for (const note of notes) {
        const verdict =
          readVerdicts &&
          each.createdAt >= verdictsSince &&
          note.title === VERDICT_TITLE
            ? parseVerdictNote(note.message)
            : undefined;
        if (verdict !== undefined) {
          verdicts.set(verdict.number, [
            ...(verdicts.get(verdict.number) ?? []),
            // A check run listed with no end: its workflow run's last change, which is no earlier.
            {
              at: checkRun.completedAt ?? each.updatedAt,
              head: verdict.head,
            },
          ]);
        }
        if (note.title === LANDING_TITLE && checkRun.name === "finish") {
          const landing = parseLandingNote(note.message);
          if (landing !== undefined) {
            const target =
              each.createdAt >= landingCutoff ? landings : notRetriedLandings;
            target.set(`${landing.number}:${landing.sha}`, landing);
          }
        }
      }
    }
  }
  return {
    landings: [...landings.values()],
    notRetriedLandings: [...notRetriedLandings.values()],
    verdicts,
  };
};

/** What the last settled finish asks of the next train, from the newest runs. */
const previousOf = async (
  runs: readonly (typeof RunSchema.Type)[],
  checkRunsOf: (id: number) => Promise<RunCheck[]>,
  annotationsOf: (
    checkRun: RunCheck
  ) => Promise<(typeof AnnotationSchema.Type)[]>
): Promise<LastTrain> => {
  const inspect = async (
    index: number,
    readBack: number
  ): Promise<LastTrain> => {
    const each = runs[index];
    if (readBack >= RUNS_READ_BACK || each === undefined) {
      // No finish settled in the runs read back: whether the last train had an unknown prefix is
      // not known, so the next train is of one.
      return { previous: previousTrain(undefined) };
    }
    if (each.runStartedAt === null || each.checkSuiteId === null) {
      return await inspect(index + 1, readBack);
    }
    // A rerun may add a later finish check run; use that attempt's result for the next train.
    const checks = await checkRunsOf(each.checkSuiteId);
    const [finish] = checks
      .filter((checkRun) => checkRun.name === "finish")
      .toSorted((left, right) => {
        const startOrder = (right.startedAt ?? "").localeCompare(
          left.startedAt ?? ""
        );
        return startOrder || right.id - left.id;
      });
    if (finish === undefined) {
      return await inspect(index + 1, readBack);
    }
    if (!finishSettled(finish.conclusion)) {
      return await inspect(index + 1, readBack + 1);
    }
    const annotations =
      finish.annotationsCount > 0 ? await annotationsOf(finish) : [];
    const split = annotations.find((note) => note.title === SPLIT_TRAIN);
    return {
      previous: previousTrain(annotations.map((note) => note.title)),
      suspects: split === undefined ? undefined : parseSplitNote(split.message),
    };
  };
  return await inspect(0, 0);
};

/**
 * The verdicts and what the last train asks of the next, read once per pick. A verdict is left as an
 * annotation only by a run that then fails (land.yml's `unsaid` job), so only runs that did not
 * succeed are read for them. When GitHub does not answer, nothing can be trusted to be unqueued:
 * `undefined`, and pick lands nothing this run.
 */
export const earlierRuns = async (
  runId: string,
  io: EarlierRunsIo = defaultIo,
  options: EarlierRunsOptions = {}
): Promise<EarlierRuns | undefined> => {
  try {
    const includeTrainHistory = options.includeTrainHistory ?? true;
    const readVerdicts = options.readVerdicts ?? true;
    const landingSince = options.landingRetrySince ?? landingRetrySince();
    const verdictsSince = options.verdictsSince ?? windowStart(Date.now());
    const readSince =
      readVerdicts && verdictsSince < landingSince
        ? verdictsSince
        : landingSince;
    const windowTerm = readVerdicts ? "W" : "W6";
    const checkSuiteTerms: RestRequestAccounting = readVerdicts
      ? { firstPage: "M", subsequentPages: "S" }
      : { firstPage: "M6", subsequentPages: "S6" };
    const annotationTerms: RestRequestAccounting = {
      firstPage: readVerdicts ? "A" : "A6",
    };
    const runs = landRuns(runId, readSince, { firstPage: windowTerm }, io);
    const checkRuns = new Map<number, RunCheck[]>();
    await loadCheckRuns(failureSuiteIds(runs), checkRuns, io, checkSuiteTerms);
    const checkAnnotations = new Map<
      number,
      (typeof AnnotationSchema.Type)[]
    >();
    await loadAnnotations(
      notedCheckRuns(
        runs,
        checkRuns,
        readVerdicts,
        verdictsSince,
        landingSince
      ),
      checkAnnotations,
      io,
      annotationTerms
    );
    const { landings, notRetriedLandings, verdicts } = notesFromRuns(
      runs,
      checkRuns,
      checkAnnotations,
      readVerdicts,
      verdictsSince,
      landingSince
    );
    const checkRunsOf = async (id: number): Promise<RunCheck[]> =>
      await checkRunsFor(id, checkRuns, io, { firstPage: "P" });
    const annotationsOf = async (
      checkRun: RunCheck
    ): Promise<(typeof AnnotationSchema.Type)[]> =>
      await annotationsFor(checkRun, checkAnnotations, io, annotationTerms);
    return {
      landings: [...landings.values()],
      notRetriedLandings,
      verdicts,
      ...(includeTrainHistory
        ? await previousOf(runs, checkRunsOf, annotationsOf)
        : { previous: "default" }),
    };
  } catch (error) {
    throwIfRateLimited();
    console.log(
      `Reading the earlier Land runs failed, so nothing is proved this run: ${firstLine(String(error))}`
    );
    return undefined;
  }
};
