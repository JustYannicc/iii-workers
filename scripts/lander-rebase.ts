// How the lander (scripts/lander.ts) replays a pull request onto main, and when it does not trust
// what came out.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { checksCodeChanged } from "./checks-code.ts";
import type { ChecksCode } from "./checks-code.ts";
import { PINS, pinsAddedOrChanged, short } from "./land-decision.ts";
import {
  attempt,
  firstLine,
  git,
  GIT_TIMEOUT_MS,
  lines,
  NO_HOOKS,
} from "./lander-io.ts";
import { quoted } from "./lander-queue.ts";

/** What became of a head replayed onto main's tip or the train so far. */
export type Rebased =
  | { readonly kind: "rebased"; readonly commit: string; readonly tree: string }
  | { readonly kind: "conflict"; readonly files: readonly string[] }
  | {
      readonly kind: "differs";
      readonly files: readonly string[];
      /** Whether the branch has merge commits of its own, whose changes a rebase leaves out. */
      readonly merges: boolean;
    }
  | { readonly kind: "empty" }
  | { readonly kind: "workflows"; readonly files: readonly string[] }
  /** The files it pins, or pins anew; none when its pins file is gone or cannot be read. */
  | { readonly kind: "pins"; readonly files: readonly string[] }
  | ({ readonly kind: "checks" } & ChecksCode);

/** What does not go onto main as it is: its author has to do something, or those ahead have to land. */
export type Refused = Extract<
  Rebased,
  { readonly kind: "conflict" | "differs" }
>;

export const isRefused = (rebased: Rebased): rebased is Refused =>
  rebased.kind === "conflict" || rebased.kind === "differs";

/** Some of the files, for a comment that has to stay short; a conflict may name none. */
export const named = (files: readonly string[]): string => {
  const shown = files.slice(0, 10).map(quoted).join(", ");
  const rest = files.length > 10 ? ` and ${files.length - 10} more` : "";
  return files.length === 0 ? "" : ` (${shown}${rest})`;
};

/** Why a change to the checks' own code does not land by itself; undefined when it changes none. */
export const checksReason = ({
  files,
  unread,
}: ChecksCode): string | undefined => {
  const why = unread === undefined ? "" : ` (${quoted(unread)})`;
  if (files.length > 0) {
    const more = why === "" ? "" : `, and what else of it cannot be told${why}`;
    return `it changes the checks' own code${named(files)}${more}, which the lander does not land`;
  }
  return why === ""
    ? undefined
    : `whether it changes the checks' own code cannot be told${why}, so the lander does not land it`;
};

/** What its verdict says, for main's tip `base`. */
export const refusedReason = (refused: Refused, base: string): string => {
  const files = named(refused.files);
  if (refused.kind === "conflict") {
    return `it does not go cleanly onto main's ${short(base)}${files}: rebase on main, resolve, push, and queue it again`;
  }
  const why = refused.merges
    ? "a rebase leaves out what was changed in a merge commit, and the branch has one"
    : "it carries a commit main already has in a form of its own, and changes or undoes part of that";
  return `rebased onto main's ${short(base)} it is not what merging it gives${files}: ${why}. Rebase it on main yourself, without merge commits, see that every change is still there, push, and queue it again`;
};

type Merged =
  | { readonly kind: "conflict"; readonly files: readonly string[] }
  | { readonly kind: "merged"; readonly tree: string };

/**
 * What a merge of the two commits gives, worked out on git's objects alone. Two things only it shows.
 * GitHub merges with a rebase only what it could also merge, and answers 405 otherwise: a branch that
 * still carries a commit that landed rebases cleanly, since the rebase drops it, and conflicts here
 * when the branch, or main, changed the same lines again. And a rebase leaves out merge commits: what somebody
 * changed in one is in the head that was read, and would be gone from what lands without a word.
 */
const merge = (head: string, onto: string, folder: string): Merged => {
  const { status, stderr, stdout } = spawnSync(
    "git",
    [
      ...NO_HOOKS,
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--no-messages",
      "--allow-unrelated-histories",
      onto,
      head,
    ],
    { cwd: folder, encoding: "utf-8", timeout: GIT_TIMEOUT_MS }
  );
  const [tree = "", ...files] = lines(stdout);
  // 1 is a conflict; anything else is git failing, which says nothing about the pull request.
  if ((status !== 0 && status !== 1) || tree === "") {
    throw new Error(
      `git merge-tree ended with ${status}: ${firstLine(stderr)}`
    );
  }
  return status === 0 ? { kind: "merged", tree } : { files, kind: "conflict" };
};

/**
 * The files whose pin `commit` adds or changes against `onto`; `undefined` when it changes none, an
 * empty list when its pins file is gone or is not one that can be read. CI's by-hand job asks the same; the
 * lander asks too, as it does for workflows, so the answer comes from the code on main.
 */
const pinned = (
  onto: string,
  commit: string,
  there: (args: readonly string[]) => string
): readonly string[] | undefined => {
  if (there(["diff", "--name-only", onto, commit, "--", PINS]) === "") {
    return undefined;
  }
  const at = (tree: string): string | undefined =>
    there(["ls-tree", "--name-only", tree, "--", PINS]) === ""
      ? undefined
      : there(["show", `${tree}:${PINS}`]);
  try {
    const files = pinsAddedOrChanged(at(onto), at(commit));
    return files.length === 0 ? undefined : files;
  } catch {
    return [];
  }
};

/** The head rebased onto `onto` (main's tip, or the train so far) in a throwaway worktree, hooks off. */
export const rebase = (head: string, onto: string): Rebased => {
  const folder = mkdtempSync(path.join(tmpdir(), "lander-"));
  const there = (args: readonly string[]): string =>
    git(
      [
        "-c",
        "user.name=github-actions[bot]",
        "-c",
        "user.email=41898282+github-actions[bot]@users.noreply.github.com",
        ...args,
      ],
      folder
    );
  try {
    git(["worktree", "add", "--quiet", "--detach", folder, head]);
    try {
      // As GitHub's own rebase does when it merges: it replays commits that already landed, where
      // git's default skips them, so a pull request still carrying some conflicts here, before CI,
      // and not at the merge. And every commit anew, as GitHub does, also where it already sits on
      // `onto`: the next one of the train must not find there a commit main will never have.
      there([
        "rebase",
        "--quiet",
        "--force-rebase",
        "--reapply-cherry-picks",
        onto,
      ]);
    } catch {
      const files = lines(there(["diff", "--name-only", "--diff-filter=U"]));
      there(["rebase", "--abort"]);
      return { files, kind: "conflict" };
    }
    // GitHub refuses a push or a merge that changes a workflow made with the token this job has,
    // and a token that may is one whose pushes start workflows, the pull request's among them.
    // Every commit of this pull request, not only the net change: GitHub refuses a push in which
    // any commit touches one.
    const workflows = [
      ...new Set(
        lines(
          there([
            "log",
            "--format=",
            "--name-only",
            `${onto}..HEAD`,
            "--",
            ".github/workflows",
          ])
        )
      ),
    ];
    if (workflows.length > 0) {
      return { files: workflows, kind: "workflows" };
    }
    const commit = there(["rev-parse", "HEAD"]);
    const pins = pinned(onto, commit, there);
    if (pins !== undefined) {
      return { files: pins, kind: "pins" };
    }
    // Against `onto`, so what those ahead of it in the train change is not held against it.
    const checks = checksCodeChanged(folder, onto, commit);
    if (checksReason(checks) !== undefined) {
      return { ...checks, kind: "checks" };
    }
    const tree = there(["rev-parse", "HEAD^{tree}"]);
    const adds = tree !== there(["rev-parse", `${onto}^{tree}`]);
    const merges = there(["rev-list", "--merges", `${onto}..${head}`]) !== "";
    if (!adds && !merges) {
      return { kind: "empty" };
    }
    const merged = merge(head, onto, folder);
    if (merged.kind === "conflict") {
      return merged;
    }
    if (merged.tree !== tree) {
      const files = lines(there(["diff", "--name-only", merged.tree, tree]));
      return { files, kind: "differs", merges };
    }
    return adds ? { commit, kind: "rebased", tree } : { kind: "empty" };
  } finally {
    attempt("git", [...NO_HOOKS, "worktree", "remove", "--force", folder]);
    rmSync(folder, { force: true, recursive: true });
  }
};
