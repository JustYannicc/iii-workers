// What the lander (scripts/lander.ts) reads from its own earlier runs: the verdicts a run could
// only leave as annotations, and whether the last train asks the next to be of one. Only runs of
// land.yml on main count (isLandRun), and only what their pick and finish jobs, main's own code,
// annotated. Every list is read to its last page.
import { Schema } from "effect";

import type { PreviousTrain } from "./lander-decision.ts";
import { finishSettled, previousTrain } from "./lander-decision.ts";
import {
  api,
  firstLine,
  lines,
  repo,
  SHA,
  throwIfRateLimited,
} from "./lander-io.ts";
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

/** How many of the latest Land runs are read back for the last finish that settled. */
const RUNS_READ_BACK = 30;

/** The earlier-run reader's API seam, used to count the calls the queue needs. */
export interface EarlierRunsIo {
  readonly api: (args: readonly string[]) => string;
}
const defaultIo: EarlierRunsIo = { api };

/** The completed Land runs of the queue's window, newest first, other than this one. */
const landRuns = (
  runId: string,
  io: EarlierRunsIo
): (typeof RunSchema.Type)[] => {
  // A day earlier than the window: a run that ended an approval inside it may have started
  // before it, and the filter takes whole days.
  const since = windowStart(Date.now() - 24 * 3600 * 1000).slice(0, 10);
  return lines(
    io.api([
      "--paginate",
      `repos/${repo()}/actions/workflows/land.yml/runs?branch=main&status=completed&created=%3E%3D${since}&per_page=100`,
      "--jq",
      '.workflow_runs[] | {id, checkSuiteId: .check_suite_id, conclusion, event, path, runStartedAt: .run_started_at, headBranch: .head_branch, updatedAt: .updated_at, repository: (.repository.full_name // ""), headRepository: (.head_repository.full_name // "")}',
    ])
  )
    .map((line) => decodeRun(line))
    .filter((each) => String(each.id) !== runId && isLandRun(each, repo()))
    .toSorted((left, right) => right.id - left.id);
};

/** Every attempt of the check runs in a Land workflow run's check suite. */
const landChecks = (id: number, io: EarlierRunsIo): RunCheck[] =>
  lines(
    io.api([
      "--paginate",
      `repos/${repo()}/check-suites/${id}/check-runs?filter=all&per_page=100`,
      "--jq",
      ".check_runs[] | {id, name, status, conclusion, startedAt: .started_at, completedAt: .completed_at, annotationsCount: (.output.annotations_count // 0)}",
    ])
  ).map((line) => decodeCheckRun(line));

const annotations = (
  checkRun: RunCheck,
  io: EarlierRunsIo
): (typeof AnnotationSchema.Type)[] =>
  lines(
    io.api([
      "--paginate",
      `repos/${repo()}/check-runs/${checkRun.id}/annotations?per_page=100`,
      "--jq",
      '.[] | {title: (.title // ""), message: (.message // "")}',
    ])
  ).map((line) => decodeAnnotation(line));

export interface EarlierRuns {
  /** The verdicts left as annotations, by pull request. */
  readonly verdicts: ReadonlyMap<number, readonly NotedVerdict[]>;
  /** Confirmed merges whose landing comment still needs to be posted. */
  readonly landings: readonly LandingNote[];
  readonly previous: PreviousTrain;
}

/** The size the last settled finish asks of the next train, from the newest runs. */
const previousOf = (
  runs: readonly (typeof RunSchema.Type)[],
  checkRunsOf: (id: number) => RunCheck[],
  annotationsOf: (checkRun: RunCheck) => (typeof AnnotationSchema.Type)[]
): PreviousTrain => {
  for (const each of runs.slice(0, RUNS_READ_BACK)) {
    if (each.runStartedAt === null || each.checkSuiteId === null) {
      continue;
    }
    // A rerun may add a later finish check run; use that attempt's result for the next train.
    const [finish] = checkRunsOf(each.checkSuiteId)
      .filter((checkRun) => checkRun.name === "finish")
      .toSorted((left, right) => {
        const startOrder = (right.startedAt ?? "").localeCompare(
          left.startedAt ?? ""
        );
        return startOrder || right.id - left.id;
      });
    if (finish !== undefined && finishSettled(finish.conclusion)) {
      return previousTrain(
        finish.annotationsCount > 0
          ? annotationsOf(finish).map((note) => note.title)
          : []
      );
    }
  }
  // No finish settled in the runs read back: whether the last train had an unknown prefix is not
  // known, so the next train is of one.
  return previousTrain(undefined);
};

/**
 * The verdicts and the next train's size, read once per pick. A verdict is left as an annotation
 * only by a run that then fails (land.yml's `unsaid` job), so only runs that did not succeed are
 * read for them. When GitHub does not answer, nothing can be trusted to be unqueued: `undefined`,
 * and pick lands nothing this run.
 */
export const earlierRuns = (
  runId: string,
  io: EarlierRunsIo = defaultIo,
  includeTrainHistory = true
): EarlierRuns | undefined => {
  try {
    const runs = landRuns(runId, io);
    const checkRuns = new Map<number, RunCheck[]>();
    const checkRunsOf = (id: number): RunCheck[] => {
      const known = checkRuns.get(id) ?? landChecks(id, io);
      checkRuns.set(id, known);
      return known;
    };
    const checkAnnotations = new Map<
      number,
      (typeof AnnotationSchema.Type)[]
    >();
    const annotationsOf = (
      checkRun: RunCheck
    ): (typeof AnnotationSchema.Type)[] => {
      const known =
        checkAnnotations.get(checkRun.id) ?? annotations(checkRun, io);
      checkAnnotations.set(checkRun.id, known);
      return known;
    };
    const verdicts = new Map<number, NotedVerdict[]>();
    const landings = new Map<string, LandingNote>();
    for (const each of runs.filter((one) => one.conclusion !== "success")) {
      if (each.runStartedAt === null || each.checkSuiteId === null) {
        continue;
      }
      const annotated = checkRunsOf(each.checkSuiteId).filter(
        (checkRun) =>
          LANDER_JOBS.has(checkRun.name) && checkRun.annotationsCount > 0
      );
      for (const checkRun of annotated) {
        for (const note of annotationsOf(checkRun)) {
          const verdict =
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
          if (note.title === LANDING_TITLE) {
            const landing = parseLandingNote(note.message);
            if (landing !== undefined) {
              landings.set(`${landing.number}:${landing.sha}`, landing);
            }
          }
        }
      }
    }
    return {
      landings: [...landings.values()],
      previous: includeTrainHistory
        ? previousOf(runs, checkRunsOf, annotationsOf)
        : "default",
      verdicts,
    };
  } catch (error) {
    throwIfRateLimited();
    console.log(
      `Reading the earlier Land runs failed, so nothing is proved this run: ${firstLine(String(error))}`
    );
    return undefined;
  }
};
