import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, test } from "vitest";

import { PINS } from "./land-decision.ts";
import {
  checksReason,
  isRefused,
  rebase,
  refusedReason,
} from "./lander-rebase.ts";
import type { Rebased } from "./lander-rebase.ts";

interface Commit {
  readonly from?: string;
  readonly merge?: string;
  /** What it changes against `from`: a merge has to name what it takes from the other side. */
  readonly files: Readonly<Record<string, string>>;
  /** A file it takes away. */
  readonly gone?: string;
}

const MAIN = { "one.txt": "one, by main\n" };
const TWO = { "two.txt": "two, changed\n" };
const GUARD = { "guard.txt": "only in the merge\n" };
const pins = (of: Readonly<Record<string, string>>): Commit["files"] => ({
  [PINS]: JSON.stringify(
    Object.fromEntries(
      Object.entries(of).map(([file, sha256]) => [file, { sha256, skips: [] }])
    )
  ),
});
const LOWER = { "two.txt": "two, by the lower one\n" };

// Each case's commits, by name, a parent before its children.
const COMMITS = {
  start: { files: { "one.txt": "one\n", "two.txt": "two\n" } },
  main: { files: MAIN, from: "start" },
  // A plain merge of main in the middle.
  plain: { files: TWO, from: "start" },
  plainMerge: { files: MAIN, from: "plain", merge: "main" },
  plainHead: { files: { "three.txt": "three\n" }, from: "plainMerge" },
  // Something changed in the merge itself.
  own: { files: TWO, from: "start" },
  ownHead: { files: { ...MAIN, ...GUARD }, from: "own", merge: "main" },
  // The same, once the branch's ordinary commit has landed.
  landedOwn: { files: TWO, from: "main" },
  onlyInMerge: {
    files: { ...MAIN, ...GUARD },
    from: "own",
    merge: "landedOwn",
  },
  // Main made the same change on its own, and the branch took it back.
  same: { files: MAIN, from: "start" },
  takenBack: { files: { "one.txt": "one\n" }, from: "same" },
  undoes: { files: { "six.txt": "six\n" }, from: "takenBack" },
  // Two of one train, the lower one sitting on main's tip already.
  first: { files: { "two.txt": "two, first\n" }, from: "main" },
  second: { files: { "two.txt": "two, second\n" }, from: "first" },
  // One opened on another, which has landed.
  lower: { files: LOWER, from: "start" },
  elsewhere: { files: { "four.txt": "four\n" }, from: "lower" },
  sameLine: { files: { "two.txt": "two, by the upper\n" }, from: "lower" },
  landedLower: { files: LOWER, from: "main" },
  conflict: { files: { "one.txt": "one, by the branch\n" }, from: "start" },
  // Main with two pins, and what a branch may do to them.
  pins: { files: pins({ "a.ts": "aa", "b.ts": "bb" }), from: "main" },
  pinAdded: {
    files: pins({ "a.ts": "aa", "b.ts": "bb", "c.ts": "cc" }),
    from: "pins",
  },
  pinChanged: { files: pins({ "a.ts": "aa", "b.ts": "b2" }), from: "pins" },
  pinRemoved: { files: pins({ "a.ts": "aa" }), from: "pins" },
  pinsBroken: { files: { [PINS]: "not json" }, from: "pins" },
  // The pins file moved, with one pin more in it, and simply taken away.
  pinsMoved: {
    files: { "elsewhere.json": '{"a.ts":{"sha256":"aa","skips":[]}}' },
    from: "pins",
    gone: PINS,
  },
  // More than git's answer may hold: no reading of it, and no silence about it either.
  pinsHuge: { files: { [PINS]: " ".repeat(1_100_000) }, from: "pins" },
  firstPin: { files: pins({ "a.ts": "aa" }), from: "main" },
  // Main with a check that imports a rule, and what a branch may do to them.
  checks: {
    files: {
      "scripts/check-public.ts": 'import "./rule.ts";\n',
      "scripts/rule.ts": "export const rule = 1;\n",
    },
    from: "main",
  },
  ruleChanged: {
    files: { "scripts/rule.ts": "export const rule = 2;\n" },
    from: "checks",
  },
  besideRule: { files: TWO, from: "checks" },
  checksBroken: {
    files: { "scripts/rule.ts": "export const = ;\n" },
    from: "checks",
  },
  onBroken: { files: TWO, from: "checksBroken" },
} as const satisfies Readonly<Record<string, Commit>>;
type Name = keyof typeof COMMITS;

const names = Object.keys(COMMITS);
const mark = (name: string): string => `:${names.indexOf(name) + 1}`;
const data = (content: string): string =>
  `data ${Buffer.byteLength(content)}\n${content}\n`;
const written = ([name, commit]: readonly [string, Commit]): string =>
  [
    `commit refs/heads/${name}\nmark ${mark(name)}\n`,
    `committer Test <test@example.com> ${1_700_000_000 + names.indexOf(name)} +0000\n`,
    data(name),
    commit.from === undefined ? "" : `from ${mark(commit.from)}\n`,
    commit.merge === undefined ? "" : `merge ${mark(commit.merge)}\n`,
    ...Object.entries(commit.files).map(
      ([file, content]) => `M 100644 inline ${file}\n${data(content)}`
    ),
    commit.gone === undefined ? "" : `D ${commit.gone}\n`,
  ].join("");

// The lander works in its checkout, so the tests do too: one repository, a branch for each commit.
let folder = "";
const before = process.cwd();
const git = (args: readonly string[], input = ""): string =>
  execFileSync("git", args, {
    encoding: "utf-8",
    input,
    stdio: "pipe",
  }).trim();

interface Plain {
  readonly count: string;
  readonly rebased: Rebased;
  readonly tree: string;
}
interface CarriesLanded {
  readonly elsewhere: Rebased;
  readonly sameLine: Rebased;
}
interface PinCases {
  readonly added: Rebased;
  readonly broken: Rebased;
  readonly changed: Rebased;
  readonly first: Rebased;
  readonly huge: Rebased;
  readonly moved: Rebased;
  readonly removed: Rebased;
}
interface CheckCases {
  readonly behind: Rebased;
  readonly beside: Rebased;
  readonly changed: Rebased;
  readonly onBroken: Rebased;
}
/** Each case: what the lander made of it, and what the assertions compare it with. */
let plain: Plain;
let ownChange: Rebased;
let onlyInMerge: Rebased;
let undoes: Rebased;
let together: Rebased;
let carriesLanded: CarriesLanded;
let conflict: Rebased;
let nothingNew: Rebased;
let pinCases: PinCases;
let checkCases: CheckCases;
let worktrees = 0;

let shas: readonly string[] = [];
const sha = (name: Name): string => shas[names.indexOf(name)] ?? "";
const on = (head: Name, onto: Name): Rebased => rebase(sha(head), sha(onto));

beforeAll(() => {
  folder = mkdtempSync(path.join(tmpdir(), "lander-rebase-"));
  process.chdir(folder);
  git(["init", "--quiet"]);
  git(
    ["fast-import", "--quiet"],
    Object.entries(COMMITS).map(written).join("")
  );
  shas = git(["rev-parse", ...names]).split("\n");
  const rebased = on("plainHead", "main");
  assert.ok(rebased.kind === "rebased");
  plain = {
    count: git(["rev-list", "--count", `${sha("main")}..${rebased.commit}`]),
    rebased,
    tree: git(["rev-parse", "plainHead^{tree}"]),
  };
});

// In hooks of their own, each with its own time: a rebase starts a dozen processes.
beforeAll(() => {
  ownChange = on("ownHead", "main");
  onlyInMerge = on("onlyInMerge", "landedOwn");
  undoes = on("undoes", "main");
  const prefix = on("first", "main");
  assert.ok(prefix.kind === "rebased");
  together = rebase(sha("second"), prefix.commit);
});

beforeAll(() => {
  carriesLanded = {
    elsewhere: on("elsewhere", "landedLower"),
    sameLine: on("sameLine", "landedLower"),
  };
  conflict = on("conflict", "main");
  nothingNew = on("landedLower", "landedLower");
  worktrees = git(["worktree", "list"]).split("\n").length;
});

beforeAll(() => {
  pinCases = {
    added: on("pinAdded", "pins"),
    broken: on("pinsBroken", "pins"),
    changed: on("pinChanged", "pins"),
    first: on("firstPin", "main"),
    huge: on("pinsHuge", "pins"),
    moved: on("pinsMoved", "pins"),
    removed: on("pinRemoved", "pins"),
  };
});

beforeAll(() => {
  checkCases = {
    behind: on("besideRule", "ruleChanged"),
    beside: on("besideRule", "checks"),
    changed: on("ruleChanged", "checks"),
    onBroken: on("onBroken", "checksBroken"),
  };
});

afterAll(() => {
  process.chdir(before);
  rmSync(folder, { force: true, recursive: true });
});

test("a branch goes onto main as its merge would, a plain merge of main in it included", () => {
  assert.ok(plain.rebased.kind === "rebased");
  assert.equal(plain.rebased.tree, plain.tree);
  assert.equal(plain.count, "2");
});

test("what somebody changed in a merge commit is never left out without a word", () => {
  const differs = { files: ["guard.txt"], kind: "differs", merges: true };
  assert.deepEqual(ownChange, differs);
  // Nor is a branch whose other changes are on main told that all of it is.
  assert.deepEqual(onlyInMerge, differs);
  assert.ok(isRefused(ownChange));
  assert.match(refusedReason(ownChange, "a".repeat(40)), /in a merge commit/u);
});

test("a branch that undoes what main has is not told of a merge commit it does not have", () => {
  assert.deepEqual(undoes, {
    files: ["one.txt"],
    kind: "differs",
    merges: false,
  });
  assert.ok(isRefused(undoes));
  assert.doesNotMatch(
    refusedReason(undoes, "a".repeat(40)),
    /in a merge commit/u
  );
});

test("a branch changing the same lines as the one below it does not join its train, since GitHub gives that one new commits", () => {
  assert.deepEqual(together, { files: ["two.txt"], kind: "conflict" });
});

test("a verdict names at most ten files", () => {
  const files = Array.from({ length: 12 }, (_, index) => `f${index}`);
  const said = refusedReason({ files, kind: "conflict" }, "a".repeat(40));
  assert.match(said, /`f9` and 2 more/u);
  assert.ok(!said.includes("f10"));
  assert.ok(
    !refusedReason({ files: [], kind: "conflict" }, "a".repeat(40)).includes(
      "()"
    )
  );
});

test("a branch still carrying a commit that landed is refused before CI when GitHub would refuse it", () => {
  assert.equal(carriesLanded.elsewhere.kind, "rebased");
  assert.deepEqual(carriesLanded.sameLine, {
    files: ["two.txt"],
    kind: "conflict",
  });
});

test("a branch that conflicts with main names the files, one already there is empty, and no worktree stays", () => {
  assert.deepEqual(conflict, { files: ["one.txt"], kind: "conflict" });
  assert.equal(nothingNew.kind, "empty");
  assert.equal(worktrees, 1);
});

test("a pin added or changed is refused with the files it names, one taken off is not, and a pins file that is gone or cannot be read is", () => {
  assert.deepEqual(pinCases.added, { files: ["c.ts"], kind: "pins" });
  assert.deepEqual(pinCases.changed, { files: ["b.ts"], kind: "pins" });
  assert.deepEqual(pinCases.first, { files: ["a.ts"], kind: "pins" });
  assert.deepEqual(pinCases.broken, { files: [], kind: "pins" });
  assert.deepEqual(pinCases.huge, { files: [], kind: "pins" });
  assert.deepEqual(pinCases.moved, { files: [], kind: "pins" });
  assert.equal(pinCases.removed.kind, "rebased");
});

test("a change to what a check imports is refused with the file, and one that touches none of it goes on, also behind one that does", () => {
  const { behind, beside, changed, onBroken } = checkCases;
  assert.deepEqual(changed, {
    files: ["scripts/rule.ts"],
    kind: "checks",
    unread: undefined,
  });
  assert.equal(beside.kind, "rebased");
  assert.equal(behind.kind, "rebased");
  assert.deepEqual(onBroken, {
    files: [],
    kind: "checks",
    unread: "scripts/rule.ts:1 does not parse",
  });
});

test("the reason names what of the checks' own code changes, or that it cannot be told", () => {
  assert.equal(
    checksReason({ files: ["scripts/rule.ts"], unread: undefined }),
    "it changes the checks' own code (`scripts/rule.ts`), which the lander does not land"
  );
  assert.equal(
    checksReason({ files: [], unread: "scripts/rule.ts:1 does not parse" }),
    "whether it changes the checks' own code cannot be told (`scripts/rule.ts:1 does not parse`), so the lander does not land it"
  );
  assert.equal(
    checksReason({ files: ["a.ts"], unread: "b.ts cannot be read" }),
    "it changes the checks' own code (`a.ts`), and what else of it cannot be told (`b.ts cannot be read`), which the lander does not land"
  );
  assert.equal(checksReason({ files: [], unread: undefined }), undefined);
});
