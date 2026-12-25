// How `pnpm land` and the lander read a pull request's checks: the newest run of each check on its
// exact head, and which of them still run or did not pass. Pure, so each case has a test
// (land.test.ts).
import { Schema } from "effect";

/** One check on the pull request's head, as GitHub reports a check run or a commit status. */
const CheckSchema = Schema.Struct({
  /** When a check run completed; absent while it runs. */
  completedAt: Schema.optional(Schema.String),
  /** A check run's conclusion (`SUCCESS`, `FAILURE`, `SKIPPED`, …), once completed. */
  conclusion: Schema.optional(Schema.String),
  /** A commit status's context. */
  context: Schema.optional(Schema.String),
  /** A check run's name. */
  name: Schema.optional(Schema.String),
  /** A commit status's state (`SUCCESS`, `PENDING`, `FAILURE`, `ERROR`). */
  state: Schema.optional(Schema.String),
  /** When a check run or a commit status started. */
  startedAt: Schema.optional(Schema.String),
  /** A check run's status (`COMPLETED`, `IN_PROGRESS`, …); absent for a commit status. */
  status: Schema.optional(Schema.String),
});
export type Check = typeof CheckSchema.Type;

const PullRequestSchema = Schema.Struct({
  /** How many files it changes; absent when not asked for. */
  changedFiles: Schema.optional(Schema.Int),
  /** The branch it merges into; absent when not asked for. */
  baseRefName: Schema.optional(Schema.String),
  /** The branch its head is on; absent when not asked for. */
  headRefName: Schema.optional(Schema.String),
  headRefOid: Schema.String,
  isDraft: Schema.Boolean,
  state: Schema.String,
  statusCheckRollup: Schema.Array(CheckSchema),
});

export const decodePullRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(PullRequestSchema)
);

// A job a pull request skips by design (one that only runs on main) neither passes nor fails: the
// final `all-green` job is what fails when a job it needs was skipped.
const PASSED = new Set(["SUCCESS", "SKIPPED", "NEUTRAL"]);

export const nameOf = (check: Check): string =>
  check.name ?? check.context ?? "a check";

/** The separate CI gate that requires an independent read before hand merging. */
export const BY_HAND_CHECK = "by-hand";

export const outcomeOf = (check: Check): "passed" | "pending" | "failed" => {
  if (check.state !== undefined) {
    if (check.state === "SUCCESS") {
      return "passed";
    }
    return check.state === "PENDING" || check.state === "EXPECTED"
      ? "pending"
      : "failed";
  }
  if (check.status !== "COMPLETED") {
    return "pending";
  }
  return PASSED.has(check.conclusion ?? "") ? "passed" : "failed";
};

export const short = (sha: string): string => sha.slice(0, 8);

// A run still going is newer than any that finished: it is a re-run, or the run for an edit.
const STILL_RUNNING = "~";

const newestFirst = (check: Check): string =>
  check.completedAt ??
  (check.status === "COMPLETED" ? (check.startedAt ?? "") : STILL_RUNNING);

/**
 * The newest run of each check on the head. A check can run several times on one head (a re-run, a
 * run for an edited description), and only the newest says what the head is now: an older failure
 * does not refuse, and a newer failure after an older success does.
 */
// A job whose matrix was never expanded, because the run was cancelled before the job that plans
// it finished, is named with the expression itself (`test (${{ matrix.shard }})`). No later run
// reports that name again, so it says nothing about the head.
const UNEXPANDED = /\$\{\{/u;

export const newestPerCheck = (checks: readonly Check[]): readonly Check[] => {
  const newest = new Map<string, Check>();
  for (const check of checks.filter((each) => !UNEXPANDED.test(nameOf(each)))) {
    const seen = newest.get(nameOf(check));
    if (seen === undefined || newestFirst(check) > newestFirst(seen)) {
      newest.set(nameOf(check), check);
    }
  }
  return [...newest.values()];
};

export type ByHandState = "failed" | "missing" | "passed" | "pending";

export const isByHandCheck = (name: string): boolean =>
  name === BY_HAND_CHECK || name.endsWith(` / ${BY_HAND_CHECK}`);

/** The required gate must be present and finish successfully; skipped is not a pass. */
export const byHandState = (checks: readonly Check[]): ByHandState => {
  const found = newestPerCheck(checks).filter((check) =>
    isByHandCheck(nameOf(check))
  );
  if (found.length !== 1) {
    return "missing";
  }
  const [check] = found;
  if (check === undefined) {
    return "missing";
  }
  if (check.state !== undefined) {
    if (check.state === "SUCCESS") {
      return "passed";
    }
    return check.state === "PENDING" || check.state === "EXPECTED"
      ? "pending"
      : "failed";
  }
  if (check.status !== "COMPLETED") {
    return "pending";
  }
  return check.conclusion === "SUCCESS" ? "passed" : "failed";
};

export interface CheckState {
  /** The newest run of every check on the head. */
  readonly checks: readonly Check[];
  readonly pending: readonly string[];
  readonly failed: readonly string[];
}

/** What the checks on a head say: which still run, which did not pass. */
export const checkState = (all: readonly Check[]): CheckState => {
  const checks = newestPerCheck(all);
  return {
    checks,
    failed: checks.filter((check) => outcomeOf(check) === "failed").map(nameOf),
    pending: checks
      .filter((check) => outcomeOf(check) === "pending")
      .map(nameOf),
  };
};

/** Where GitHub's list of a pull request's files ends, whatever else it changes. */
export const MOST_LISTED_FILES = 3000;

const ListedFileSchema = Schema.Struct({
  filename: Schema.String,
  /** What a renamed file was called before. */
  previous: Schema.NullOr(Schema.String),
});
const decodeListedFile = Schema.decodeUnknownSync(
  Schema.fromJsonString(ListedFileSchema)
);

export interface ChangedFiles {
  readonly files: readonly string[];
  /** Why the list may lack some: it ends at MOST_LISTED_FILES, or it is not as long as the count. */
  readonly lacks: "ended" | "disagrees" | undefined;
}

/**
 * The files a pull request changes, from GitHub's list of them, a JSON line each; a renamed one
 * under both names, so moving a workflow or the pins away counts as changing it. While the list may
 * lack some, nobody can say what the pull request does not change.
 */
export const changedFiles = (
  listed: readonly string[],
  total: number | undefined
): ChangedFiles => {
  const files = listed.map((line) => decodeListedFile(line));
  const disagrees = files.length === total ? undefined : "disagrees";
  return {
    files: files.flatMap(({ filename, previous }) =>
      previous === null ? [filename] : [filename, previous]
    ),
    lacks: files.length >= MOST_LISTED_FILES ? "ended" : disagrees,
  };
};

const PinsSchema = Schema.Record(
  Schema.String,
  Schema.Struct({ sha256: Schema.String, skips: Schema.Array(Schema.String) })
);
const decodePins = Schema.decodeUnknownSync(Schema.fromJsonString(PinsSchema));
type Pin = (typeof PinsSchema.Type)[string];

/** The files `pnpm check:public` leaves out while their bytes are exactly the pinned ones. */
export const PINS = "scripts/pinned-files.json";

/** What a pin says, whatever order its skips are in. */
const said = (pin: Pin): string =>
  `${pin.sha256}\0${pin.skips.toSorted().join("\0")}`;

/**
 * The files whose pin in scripts/pinned-files.json the head adds or changes against main's
 * (`undefined`: no such file there). A pull request with any is merged by hand after an
 * independent read (AGENTS.md); one that only removes pins is not. A head without the file while
 * main has pins throws: the pins may be somewhere else now, which nothing here can tell.
 */
export const pinsAddedOrChanged = (
  main: string | undefined,
  head: string | undefined
): readonly string[] => {
  const before = main === undefined ? {} : decodePins(main);
  if (head === undefined && Object.keys(before).length > 0) {
    throw new Error(`${PINS} is gone from the head, and main has pins in it`);
  }
  const after = head === undefined ? {} : decodePins(head);
  return Object.entries(after)
    .filter(([file, pin]) => {
      const was = before[file];
      return was === undefined || said(was) !== said(pin);
    })
    .map(([file]) => file);
};

/** A successful pin-file response, or a confirmed 404 because that ref has no such file. */
export const pinsAtResult = (
  ref: string,
  result: {
    readonly status: number | null;
    readonly stdout: string;
    readonly stderr: string;
    readonly error: Error | undefined;
  }
): string | undefined => {
  if (result.status === 0) {
    return result.stdout.trim();
  }
  const message =
    `${result.stderr}\n${result.stdout}\n${result.error?.message ?? ""}`
      .trim()
      .replaceAll(/\s+/gu, " ");
  if (/\bHTTP 404\b|\b404 Not Found\b/iu.test(message)) {
    return undefined;
  }
  throw new Error(
    `could not read scripts/pinned-files.json at ${ref}: ${message || "gh api failed without an error message"}`
  );
};
