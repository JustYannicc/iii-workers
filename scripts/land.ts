// Queue a pull request for the lander (.github/workflows/land.yml, scripts/lander.ts), which lands
// queued pull requests in trains: it stacks them onto main's tip, runs all of CI once on the whole
// stack (on each prefix after a red one), and merges what passed with GitHub's rebase pinned to the
// head it proved; or it comments its verdict, `Not landed at <head>: …`, which ends that queueing.
// Nothing runs on this machine but a few calls to GitHub, and nothing here waits: watch the pull
// request for the lander's comment. After a verdict, a push, or QUEUE_WINDOW_DAYS days, `pnpm land`
// queues it again.
//   pnpm land <number>            check it can be queued, comment `Queued to land at <head>.`
//                                 naming its exact head, add the `land` label, start the lander
//                                 (one opened on another's branch is refused, naming the one that
//                                 has to land first)
//   pnpm land <number> --cancel   comment a verdict on its head, which takes it out of the queue
// Nothing here takes the `land` label off: a removal that lands after someone queued the same head
// again would hide a current approval from every pick, with no verdict saying why.
import { execFileSync } from "node:child_process";

import { Schema } from "effect";

import { checksCodeChanged } from "./checks-code.ts";
import type { ChecksCode } from "./checks-code.ts";
import { git } from "./git-objects.ts";
import {
  byHandState,
  changedFiles,
  checkState,
  decodePullRequest,
  isByHandCheck,
  MOST_LISTED_FILES,
  PINS,
  pinsAddedOrChanged,
  pinsAtResult,
  short,
} from "./land-decision.ts";
import {
  LABEL,
  QUEUE_WINDOW_DAYS,
  queueComment,
  verdictComment,
} from "./lander-queue.ts";
import { checksReason } from "./lander-rebase.ts";

/** What the command reaches outside itself: git and gh, and the terminal. */
export interface LandIo {
  readonly run: (command: string, args: readonly string[]) => string;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
  /** What the pull request, at `head`, does to the checks' own code, as `base` has it now. */
  readonly checksCode: (
    number: string,
    base: string,
    head: string
  ) => ChecksCode;
}

/** Why the commits to compare could not be had from origin, and what to do about it. */
const notFetched = (
  root: string,
  number: string,
  branch: string,
  head: string
): string => {
  const elsewhere =
    "run it in a checkout whose origin is the pull request's repository (git remote get-url origin)";
  let found: string;
  try {
    found = git(root, ["ls-remote", "origin", branch]).toString();
  } catch {
    return `origin does not answer: see that git fetch origin works here, then run pnpm land ${number} again`;
  }
  return found === ""
    ? `origin has no ${branch}: ${elsewhere}`
    : `origin does not give out its head ${short(head)}: right after a push, run pnpm land ${number} again in a moment; otherwise ${elsewhere}`;
};

/**
 * `checksCodeChanged` for a pull request of `root`'s origin: one fetch brings its base branch and
 * exactly its head into git's objects, whatever its pull ref says by now, and moves no branch here.
 * Throws with what to do when git cannot answer.
 */
export const checksCodeOf = (
  root: string,
  number: string,
  base: string,
  head: string
): ChecksCode => {
  const shallow = git(root, ["rev-parse", "--is-shallow-repository"]);
  if (shallow.toString().trim() === "true") {
    throw new Error(
      `this checkout has only part of the history: run git fetch --unshallow origin, then pnpm land ${number} again`
    );
  }
  const branch = `refs/heads/${base}`;
  const how = ["--quiet", "--no-tags", "--refmap="];
  try {
    git(root, ["fetch", ...how, "origin", branch, head]);
  } catch {
    throw new Error(notFetched(root, number, branch, head));
  }
  // The first of what was fetched.
  return checksCodeChanged(root, "FETCH_HEAD", head);
};

const system: LandIo = {
  checksCode: (number, base, head) =>
    checksCodeOf(process.cwd(), number, base, head),
  error: (line) => {
    console.error(line);
  },
  log: (line) => {
    console.log(line);
  },
  run: (command, args) =>
    execFileSync(command, args, {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim(),
};

const USAGE = "Usage: pnpm land <pull request number> [--cancel]";

const CommandOutput = Schema.Union([Schema.String, Schema.instanceOf(Buffer)]);
const CommandError = Schema.Struct({
  status: Schema.optional(Schema.NullOr(Schema.Int)),
  stderr: Schema.optional(Schema.NullOr(CommandOutput)),
  stdout: Schema.optional(Schema.NullOr(CommandOutput)),
});
const isCommandError = Schema.is(CommandError);

const textOf = (value: string | Buffer | null | undefined): string => {
  if (Buffer.isBuffer(value)) {
    return value.toString("utf-8");
  }
  return value ?? "";
};

/** The pins file at `ref`; only a confirmed 404 means there is no file there. */
const pinsAt = (run: LandIo["run"], ref: string): string | undefined => {
  try {
    return run("gh", [
      "api",
      "-H",
      "Accept: application/vnd.github.raw",
      `repos/{owner}/{repo}/contents/${PINS}?ref=${ref}`,
    ]);
  } catch (error) {
    const details = isCommandError(error) ? error : {};
    return pinsAtResult(ref, {
      error: error instanceof Error ? error : undefined,
      status: details.status ?? null,
      stderr: textOf(details.stderr),
      stdout: textOf(details.stdout),
    });
  }
};

interface PinState {
  readonly pins: readonly string[];
  readonly errors: readonly string[];
}

const pinsFor = (
  run: LandIo["run"],
  changed: readonly string[],
  base: string | undefined,
  head: string
): PinState => {
  if (!changed.includes(PINS)) {
    return { errors: [], pins: [] };
  }
  try {
    return {
      errors: [],
      pins: pinsAddedOrChanged(pinsAt(run, base ?? "main"), pinsAt(run, head)),
    };
  } catch (error) {
    return {
      errors: [error instanceof Error ? error.message : String(error)],
      pins: [],
    };
  }
};

/** This checkout's head, when its branch is `branch`; undefined anywhere else. */
const localHead = (
  run: LandIo["run"],
  branch: string | undefined
): string | undefined => {
  try {
    return branch !== undefined &&
      run("git", ["rev-parse", "--abbrev-ref", "HEAD"]) === branch
      ? run("git", ["rev-parse", "HEAD"])
      : undefined;
  } catch {
    return undefined;
  }
};

const decodeNumbers = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.Struct({ number: Schema.Int })))
);

const queued = (run: LandIo["run"]): readonly number[] =>
  decodeNumbers(
    run("gh", [
      "pr",
      "list",
      "--label",
      LABEL,
      "--state",
      "open",
      "--json",
      "number",
    ])
  ).map((pull) => pull.number);

const decodeBelow = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        isCrossRepository: Schema.Boolean,
        number: Schema.Int,
        state: Schema.String,
      })
    )
  )
);

/**
 * Why a pull request on another's branch is not queued: the one below has to land first. The lander
 * gives this one `main` then, and its head changes with the rebase that takes, so queueing both now
 * would approve a head that never lands.
 */
const notOnMain = (
  run: LandIo["run"],
  number: string,
  base: string
): string => {
  const below = decodeBelow(
    run("gh", [
      "pr",
      "list",
      "--head",
      base,
      "--state",
      "all",
      "--json",
      "number,state,isCrossRepository",
    ])
  ).filter((pull) => !pull.isCrossRepository);
  const open = below.find((pull) => pull.state === "OPEN");
  if (open !== undefined) {
    return `it merges into ${base}, the branch of #${open.number}, which has to land first: pnpm land ${open.number}. Once that landed, the lander gives this one main as its base and comments the rebase it needs; then run pnpm land ${number} again`;
  }
  const merged = below.find((pull) => pull.state === "MERGED");
  return `it merges into ${base}, ${merged === undefined ? "which no open pull request is on" : `the branch of #${merged.number}, which has landed`}: give it main as its base (gh pr edit ${number} --base main; unstack it on its page first if GitHub refuses that), rebase it on main so it keeps only its own commits, push, and run pnpm land ${number} again`;
};

interface RefusalInput {
  readonly number: string;
  readonly pull: ReturnType<typeof decodePullRequest>;
  readonly local: string | undefined;
  readonly workflows: readonly string[];
  readonly pins: readonly string[];
  readonly pinErrors: readonly string[];
}

/** How a pull request the lander does not land is read and merged. */
const howToMerge = (number: string, head: string): string =>
  `send its number and head ${short(head)} for an independent read; on a clean read, merge it at exactly that head, rebased on main and green except by-hand, with gh pr merge ${number} --squash --match-head-commit <the head that was read>`;

const refusalReasons = ({
  number,
  pull,
  local,
  workflows,
  pins,
  pinErrors,
}: RefusalInput): string[] => {
  const reasons = [...pinErrors];
  const readFirst = howToMerge(number, pull.headRefOid);
  if (local !== undefined && local !== pull.headRefOid) {
    reasons.push(
      `GitHub shows its head at ${short(pull.headRefOid)}, but this branch is at ${short(local)}: push it, or give the push a moment to show, then run pnpm land ${number} again`
    );
  }
  if (pull.state !== "OPEN") {
    reasons.push(`it is ${pull.state.toLowerCase()}`);
  }
  if (pull.isDraft) {
    reasons.push("it is a draft: mark it ready for review");
  }
  if (workflows.length > 0) {
    reasons.push(
      `it changes GitHub workflows (${workflows.join(", ")}), which the lander does not land: ${readFirst}`
    );
  }
  if (pins.length > 0) {
    reasons.push(
      `it adds or changes a pin in ${PINS} (${pins.join(", ")}), which the lander does not land: ${readFirst}`
    );
  }
  return reasons;
};

/** Why the checks' own code keeps it from the queue, if it does. */
const checksRefusals = (
  io: LandIo,
  number: string,
  { baseRefName = "main", headRefOid }: RefusalInput["pull"]
): string[] => {
  try {
    const why = checksReason(io.checksCode(number, baseRefName, headRefOid));
    return why === undefined
      ? []
      : [`${why}: ${howToMerge(number, headRefOid)}`];
  } catch (error) {
    return [
      `whether it changes the checks' own code is not known yet: ${error instanceof Error ? error.message : String(error)}`,
    ];
  }
};

export const main = (argv: readonly string[], io: LandIo = system): number => {
  const { run } = io;
  const attempt = (command: string, args: readonly string[]): boolean => {
    try {
      run(command, args);
      return true;
    } catch {
      return false;
    }
  };
  const [number, flag] = argv;
  if (
    number === undefined ||
    !/^\d+$/u.test(number) ||
    (flag !== undefined && flag !== "--cancel") ||
    argv.length > 2
  ) {
    io.error(USAGE);
    return 2;
  }
  if (flag === "--cancel") {
    // The verdict is what takes it out: a writer's, on the head it is at. The label only lists it,
    // and stays on.
    const head = run("gh", [
      "pr",
      "view",
      number,
      "--json",
      "headRefOid",
      "--jq",
      ".headRefOid",
    ]);
    run("gh", [
      "pr",
      "comment",
      number,
      "--body",
      verdictComment(head, "taken out of the queue by hand"),
    ]);
    io.log(`#${number} is out of the queue.`);
    return 0;
  }
  const pull = decodePullRequest(
    run("gh", [
      "pr",
      "view",
      number,
      "--json",
      "baseRefName,changedFiles,headRefName,headRefOid,isDraft,state,statusCheckRollup",
    ])
  );
  // Run from the pull request's own branch, GitHub's head must be this checkout's: right after a
  // push GitHub may still show the head before it, and a queue comment naming that would bounce.
  const local = localHead(run, pull.headRefName);
  // The lander's token can neither push nor merge a change to a workflow, and such a change decides
  // what runs with a token that can write, so a person reads it first (AGENTS.md says how).
  // Its files, not its diff: GitHub gives out no diff of more than 20,000 lines.
  const { files: changed, lacks } = changedFiles(
    run("gh", [
      "api",
      "--paginate",
      `repos/{owner}/{repo}/pulls/${number}/files?per_page=100`,
      "--jq",
      ".[] | {filename, previous: .previous_filename} | tojson",
    ])
      .split("\n")
      .filter((line) => line !== ""),
    pull.changedFiles
  );
  const workflows = changed.filter((file) =>
    file.startsWith(".github/workflows/")
  );
  // A pin lets a file past check:public or lint:counts --since. A pull request that adds or changes
  // one is read by hand, and failed API reads must not turn into an empty pin set.
  const pinState = pinsFor(run, changed, pull.baseRefName, pull.headRefOid);
  const refusals = refusalReasons({
    number,
    pull,
    local,
    workflows,
    pins: pinState.pins,
    pinErrors: pinState.errors,
  });
  refusals.push(...checksRefusals(io, number, pull));
  if (pull.baseRefName !== undefined && pull.baseRefName !== "main") {
    refusals.push(notOnMain(run, number, pull.baseRefName));
  }
  const { failed, pending } = checkState(pull.statusCheckRollup);
  // Only a failed by-hand check refuses here, whatever failed it. A missing one (a head older than
  // the job, or a run renamed or deleted) does not: the lander's own run on the rebased tree runs
  // it, and lands no prefix without it complete and green.
  const handState = byHandState(pull.statusCheckRollup);
  if (handState === "failed") {
    refusals.push(
      `the by-hand check is ${handState}: send its number and head ${short(pull.headRefOid)} for an independent read and merge it by hand`
    );
  }
  const otherFailed = failed.filter((check) => !isByHandCheck(check));
  if (otherFailed.length > 0) {
    refusals.push(
      `checks that did not pass on its head ${short(pull.headRefOid)}: ${otherFailed.join(", ")}`
    );
  }
  if (lacks === "ended") {
    refusals.push(
      `GitHub lists only the first ${MOST_LISTED_FILES} files a pull request changes, so whether it changes a workflow or a pin is not known: split it into smaller ones`
    );
  }
  if (lacks === "disagrees") {
    refusals.push(
      `GitHub's list of the files it changes is not as long as its count of them, as right after a push: run pnpm land ${number} again in a moment`
    );
  }
  if (refusals.length > 0) {
    io.error(`#${number} is not queued:`);
    for (const reason of refusals) {
      io.error(`- ${reason}`);
    }
    return 1;
  }
  // The label exists once; creating it again only fails.
  attempt("gh", [
    "label",
    "create",
    LABEL,
    "--color",
    "0e8a16",
    "--description",
    "Listed for the lander, which reads its queue comments: it rebases onto main, runs CI and merges",
  ]);
  // The comment is the approval, of this exact head, until a verdict on it; the label lists it for
  // the lander to read, and stays on.
  run("gh", ["pr", "comment", number, "--body", queueComment(pull.headRefOid)]);
  run("gh", ["pr", "edit", number, "--add-label", LABEL]);
  attempt("gh", ["workflow", "run", "land.yml", "--ref", "main"]);
  const waiting =
    pending.length > 0
      ? ` Its checks still running (${pending.join(", ")}) have to pass first.`
      : "";
  io.log(
    `#${number} is queued at ${short(pull.headRefOid)} (${queued(run).length} listed in all).${waiting} The lander rebases it onto main's tip, runs CI there and merges it, or comments its verdict, \`Not landed at <head>: …\`, saying why not. Nothing more to run here: watch the pull request. A verdict, a push to it while queued, or ${QUEUE_WINDOW_DAYS} days without landing takes it out of the queue: run pnpm land ${number} again once it is ready.`
  );
  return 0;
};

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
