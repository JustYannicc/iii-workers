// Lint findings that were there when a rule was adopted, counted per file in lint-counts.json so
// the list only goes down. oxlint.config.ts turns a counted rule off in its counted files only;
// this re-lints with every counted rule on and fails when a file's count differs from its entry.
//   pnpm lint:counts           check (part of `pnpm check`)
//   pnpm lint:counts --lower   lower entries to what is left, and drop the ones at zero
//   pnpm lint:counts --move <from> <to>   code moved out of a counted file: carry its count to
//                              the new file, never more than the old file lost
//   pnpm lint:counts --adopt <preset>…   count every finding of these presets (anti-slop/, gdp-ts/,
//                              react/, jsx-a11y/): when a rule set is adopted, or by an integrator
//                              on main's replay of a merge, never in a change of one's own. It
//                              prints each entry it adds or raises, and never counts a template's
//                              findings
//   pnpm lint:counts --since <ref>   fail when, since the merge base of HEAD with <ref>, a count
//                              rose, a new one appeared, the config (as oxlint resolves it)
//                              weakened a rule or hid a file, a comment turned a landmines or
//                              counted preset's rule off or moved onto other code, a nested oxlint
//                              config, a config text edit, lint dependency version/integrity change,
//                              override, patch, or .eslintignore appeared, or a tracked file is
//                              hidden from oxlint (pull-request CI). Config changes that need an
//                              independent read are reported separately by adding --by-hand.
//                              It reads the commit HEAD
//                              names, never the working tree, but for the .gitignore check;
//                              lint-since.ts says what passes
//   pnpm lint:counts --since <ref> --by-hand
//                              report only lint configuration changes that need an independent read
// oxlint runs with OXLINT_FLAGS (nested configs and .eslintignore off), and every mode fails on a tracked file a
// .gitignore hides, since oxlint never lints one.
//   pnpm lint:counts --in <path>…   check the files under these paths only, for a lint of them
//                              alone (scripts/scope.ts, on a branch)
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import {
  adopt,
  compare,
  countFindings,
  move,
  OXLINT_FLAGS,
  within,
} from "./lint-counts-core.ts";
import type { Counts, Finding } from "./lint-counts-core.ts";
import {
  atCommit,
  blessingsSince,
  ignoredLinted,
  lintSinceFindings,
  mergeBase,
} from "./lint-since.ts";
import { blessableRuleNames } from "./oxlint-directives.ts";
import { runCores } from "./run-cores.ts";

const root = path.resolve(import.meta.dirname, "..");
const FILE = path.join(root, "lint-counts.json");

// The two things this reads, parsed where they come in.
const CountsFile = Schema.Record(
  Schema.String,
  Schema.Record(Schema.String, Schema.Int)
);
const Report = Schema.Struct({
  diagnostics: Schema.Array(
    Schema.Struct({
      code: Schema.String,
      filename: Schema.String,
      labels: Schema.Array(
        Schema.Struct({ span: Schema.Struct({ line: Schema.Int }) })
      ),
    })
  ),
});

const readCounts = (): Counts =>
  new Map(
    Object.entries(
      Schema.decodeUnknownSync(CountsFile)(
        JSON.parse(readFileSync(FILE, "utf-8"))
      )
    ).map(([rule, files]) => [rule, new Map(Object.entries(files))])
  );

const writeCounts = (counts: Counts) => {
  const rules = [...counts]
    .filter(([, files]) => files.size > 0)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([rule, files]) => [
      rule,
      Object.fromEntries([...files].toSorted(([a], [b]) => a.localeCompare(b))),
    ]);
  writeFileSync(
    FILE,
    `${JSON.stringify(Object.fromEntries(rules), null, 2)}\n`
  );
};

/** `anti-slop(no-runtime-typeof)` as the config names it: `anti-slop/no-runtime-typeof`. */
const ruleOf = (code: string): string => {
  const match = /^(?<plugin>[\w-]+)\((?<name>[\w-]+)\)$/u.exec(code);
  const plugin = match?.groups?.plugin ?? "";
  // oxlint reports React's hook rules under react-hooks; its config keys them under react.
  return `${plugin === "react-hooks" ? "react" : plugin}/${match?.groups?.name ?? ""}`;
};

/** Every finding under `paths` with the counted rules on everywhere. */
const findings = (paths: readonly string[]): Finding[] => {
  // oxlint exits 1 when it finds anything; its report is on stdout either way. Under a heavy run's
  // share of the cores (scripts/run-cores.ts), oxlint gets that many threads and tsgolint, a Go
  // program, as many with GOMAXPROCS.
  const cores = runCores();
  const env: NodeJS.ProcessEnv = { ...process.env, LINT_COUNTED: "1" };
  if (cores !== undefined) {
    env.GOMAXPROCS = String(cores);
  }
  const { stdout } = spawnSync(
    "pnpm",
    [
      "exec",
      "oxlint",
      ...OXLINT_FLAGS,
      "--format",
      "json",
      ...(cores === undefined ? [] : [`--threads=${cores}`]),
      ...paths,
    ],
    {
      cwd: root,
      encoding: "utf-8",
      env,
      maxBuffer: 256 * 1024 * 1024,
    }
  );
  const { diagnostics } = Schema.decodeUnknownSync(Report)(JSON.parse(stdout));
  return diagnostics.map(({ code, filename, labels }) => ({
    file: filename,
    line: labels[0]?.span.line ?? 0,
    rule: ruleOf(code),
  }));
};

const fail = (lines: readonly string[], last: string): never => {
  for (const line of lines) {
    console.error(line);
  }
  console.error(last);
  process.exit(1);
};

const args = process.argv.slice(2);
const byHand = args.includes("--by-hand");

if (args[0] === "--since") {
  const parameters = args.slice(1).filter((arg) => arg !== "--by-hand");
  const [ref] = parameters;
  if (
    ref === undefined ||
    parameters.length !== 1 ||
    args.filter((arg) => arg === "--by-hand").length > 1
  ) {
    fail([], "Usage: pnpm lint:counts --since <ref> [--by-hand]");
  } else {
    // The rules of the merge base's config as well as the head's, so a change that drops a plugin
    // from the config cannot bless its rules.
    const baseConfig = atCommit(root, mergeBase(root, ref), "oxlint.config.ts");
    const names = await blessableRuleNames(
      root,
      baseConfig === "" ? undefined : baseConfig
    );
    const {
      adopting,
      base,
      problems: allProblems,
    } = blessingsSince(root, ref, {
      blessable: (rule) => names.has(rule),
    });
    const problems = lintSinceFindings(
      allProblems,
      byHand ? "by-hand" : "static"
    );
    if (problems.length > 0) {
      fail(
        problems,
        byHand
          ? `\n${problems.length} lint configuration change${problems.length === 1 ? "" : "s"} need an independent read.`
          : `\n${problems.length} finding${problems.length === 1 ? "" : "s"} blessed since ${base.slice(0, 8)}. Fix the findings; counts are raised only by the integrator.`
      );
    }
    let summary = `No lint count raised since ${base.slice(0, 8)}.`;
    if (byHand) {
      summary = `No lint configuration changes need an independent read since ${base.slice(0, 8)}.`;
    } else if (adopting) {
      summary = `${base.slice(0, 8)} counts nothing yet, so there is nothing to compare.`;
    }
    console.log(summary);
    process.exit(0);
  }
}
if (byHand) {
  fail([], "Usage: pnpm lint:counts --since <ref> [--by-hand]");
}

// `--in` checks the files under its paths only; the other modes read the whole repository.
const only =
  args[0] === "--in"
    ? args.slice(1).map((file) => path.normalize(file).replace(/\/+$/u, ""))
    : undefined;
if (only !== undefined && only.length === 0) {
  fail([], "Usage: pnpm lint:counts --in <path>…");
}
// A tracked file a .gitignore hides is one oxlint never lints, whatever it is given.
const hidden = ignoredLinted(root);
if (hidden.length > 0) {
  fail(
    hidden,
    `\n${hidden.length} tracked file${hidden.length === 1 ? "" : "s"} hidden from oxlint.`
  );
}
const counts = only === undefined ? readCounts() : within(readCounts(), only);
const found = findings(only ?? ["."]);

if (args[0] === "--adopt") {
  const adopted = adopt(counts, countFindings(found), args.slice(1));
  writeCounts(adopted.counts);
  for (const line of adopted.raised) {
    console.log(line);
  }
  if (adopted.refused.length > 0) {
    fail(
      adopted.refused,
      `\n${adopted.raised.length} entr${adopted.raised.length === 1 ? "y" : "ies"} added or raised; the lines above were not counted.`
    );
  }
  console.log(
    `${adopted.raised.length} entr${adopted.raised.length === 1 ? "y" : "ies"} added or raised in lint-counts.json.`
  );
  process.exit(0);
}

if (args[0] === "--move") {
  const [from, to] = args.slice(1).map((file) => path.normalize(file));
  if (from === undefined || to === undefined) {
    fail([], "Usage: pnpm lint:counts --move <from> <to>");
  } else {
    const moved = move(counts, countFindings(found), from, to);
    writeCounts(moved.counts);
    console.log(
      `${moved.carried} counted finding${moved.carried === 1 ? "" : "s"} moved from ${from} to ${to}. Run \`pnpm lint:counts\` to see what is left.`
    );
    process.exit(0);
  }
}

const { lowered, problems } = compare(counts, found);
if (args[0] === "--lower") {
  writeCounts(lowered);
  console.log("lint-counts.json lowered to what is left.");
  process.exit(0);
}
if (problems.length > 0) {
  fail(
    problems,
    `\n${problems.length} counted lint entr${problems.length === 1 ? "y differs" : "ies differ"}. docs/iii-way.md says why each rule is counted.`
  );
}
const total = [...counts.values()]
  .flatMap((files) => [...files.values()])
  .reduce((sum, count) => sum + count, 0);
console.log(
  `${total} counted lint findings${only === undefined ? "" : ` in ${only.join(", ")}`}, none new.`
);
