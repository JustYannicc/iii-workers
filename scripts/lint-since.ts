// What a pull request may not do to the lint counts: raise one, add one, or turn a rule off for a
// file. Counts are exact both ways, so a count that is too high already fails `pnpm check`; this
// catches the other direction, a finding blessed by raising its count in the same change. It
// compares against the merge base, so a pull request is not blamed for what landed after it
// branched. A count that moves to another file with its code (`pnpm lint:counts --move`) keeps
// its rule's total, and passes.
import { execFileSync, spawnSync } from "node:child_process";

import { Schema } from "effect";

import { ADOPTABLE } from "./lint-counts-core.ts";
import { isPinnedUpstream } from "./pinned-upstream.ts";

/** `rule` and `file`, as one key. */
const key = (rule: string, file: string) => `${rule}\u0000${file}`;
const split = (entry: string): [string, string] => {
  const [rule = "", file = ""] = entry.split("\u0000");
  return [rule, file];
};

const CountsFile = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Int))
);

/** lint-counts.json as `rule + file` to count. Empty text is no counts. */
export const countsOf = (json: string): Map<string, number> => {
  const found = new Map<string, number>();
  if (json.trim() === "") {
    return found;
  }
  for (const [rule, files] of Object.entries(
    Schema.decodeUnknownSync(CountsFile)(json)
  )) {
    for (const [file, count] of Object.entries(files)) {
      found.set(key(rule, file), count);
    }
  }
  return found;
};

const LANDMINES_ALLOW =
  /"(?<rule>landmines\/[\w-]+)":\s*\[\s*"error",\s*\{\s*allow:\s*\{(?<entries>[^}]*)\}/gu;
const ENTRY = /"(?<file>[^"]+)":\s*(?<count>\d+)/gu;

/** The landmines rules' `allow` lists in oxlint.config.ts, as `rule + file` to count. */
export const allowsOf = (config: string): Map<string, number> => {
  const found = new Map<string, number>();
  for (const { groups } of config.matchAll(LANDMINES_ALLOW)) {
    for (const entry of (groups?.entries ?? "").matchAll(ENTRY)) {
      const file = entry.groups?.file ?? "";
      found.set(key(groups?.rule ?? "", file), Number(entry.groups?.count));
    }
  }
  return found;
};

const OVERRIDE =
  /files:\s*\[(?<files>[^\]]*)\],\s*rules:\s*\{(?<rules>[^}]*)\}/gu;
const QUOTED = /"(?<text>[^"]+)"/gu;
const OFF = /"(?<rule>[^"]+)":\s*"off"/gu;

/**
 * Every rule a literal override in oxlint.config.ts turns off, with the file pattern it is off
 * for. Overrides built from data (`countedOff` from lint-counts.json, a preset's own) are not
 * literals and are covered by the counts.
 */
export const offsOf = (config: string): Set<string> => {
  const found = new Set<string>();
  for (const { groups } of config.matchAll(OVERRIDE)) {
    const files = [...(groups?.files ?? "").matchAll(QUOTED)].map(
      (match) => match.groups?.text ?? ""
    );
    for (const off of (groups?.rules ?? "").matchAll(OFF)) {
      for (const file of files) {
        found.add(key(off.groups?.rule ?? "", file));
      }
    }
  }
  return found;
};

const totals = (counts: ReadonlyMap<string, number>) => {
  const byRule = new Map<string, number>();
  for (const [entry, count] of counts) {
    const [rule] = split(entry);
    byRule.set(rule, (byRule.get(rule) ?? 0) + count);
  }
  return byRule;
};

/** Counts that rose or appeared, where the rule's total rose too; one line each, with its fix. */
export const raisedCounts = (
  base: ReadonlyMap<string, number>,
  head: ReadonlyMap<string, number>,
  where: string
): string[] => {
  const before = totals(base);
  const after = totals(head);
  const problems: string[] = [];
  for (const [entry, count] of head) {
    const [rule, file] = split(entry);
    const was = base.get(entry);
    if (
      count > (was ?? 0) &&
      (after.get(rule) ?? 0) > (before.get(rule) ?? 0)
    ) {
      problems.push(
        was === undefined
          ? `${file}: ${rule} is counted (${count}) in ${where} here and not at the merge base. Fix the finding: new code gets no counts, and a pull request whose count check fails fixes the finding.`
          : `${file}: ${rule} is counted ${count} in ${where} here and ${was} at the merge base. Fix the finding: a count goes up only when a rule set is adopted, and a pull request whose count check fails fixes the finding.`
      );
    }
  }
  return problems;
};

/** Overrides that turn a rule off for a file and were not there at the merge base. */
export const addedOffs = (
  base: ReadonlySet<string>,
  head: ReadonlySet<string>
): string[] => {
  const problems: string[] = [];
  for (const entry of head) {
    if (!base.has(entry)) {
      const [rule, file] = split(entry);
      problems.push(
        `${file}: an override in oxlint.config.ts turns ${rule} off here and not at the merge base. Fix the finding instead of turning the rule off.`
      );
    }
  }
  return problems;
};

const DISABLE =
  /oxlint-disable(?:-next-line|-line)?\s+(?<rules>[^\n]*?)(?:\s+--.*)?$/u;
const HUNK =
  /^@@ -\d+(?:,(?<removed>\d+))? \+(?<start>\d+)(?:,(?<added>\d+))? @@/u;
// A line inside a hunk: added, removed, context, or git's `\\ No newline` note.
const HUNK_LINE = /^[+ \\-]/u;
const BLESSABLE = ["landmines/", ...ADOPTABLE];

/** The landmines and counted preset rules a line's `oxlint-disable` comment turns off. */
const blessedIn = (text: string): string[] =>
  (DISABLE.exec(text)?.groups?.rules ?? "")
    .split(/[\s,]+/u)
    .filter((rule) => BLESSABLE.some((prefix) => rule.startsWith(prefix)));

/** A hunk's header: the first line it adds at, and how many lines it removes and adds. */
const hunkAt = (text: string) => {
  const groups = HUNK.exec(text)?.groups;
  return groups === undefined
    ? undefined
    : {
        added: Number(groups.added ?? 1),
        removed: Number(groups.removed ?? 1),
        start: Number(groups.start),
      };
};

/** The file a diff's header line outside a hunk names: the next file's, or `file` still. */
const fileFrom = (text: string, file: string): string => {
  if (text.startsWith("+++ ")) {
    return text.replace(/^\+\+\+ (?:b\/)?/u, "");
  }
  return text.startsWith("diff --git ") ? "" : file;
};

/** What an added line of `file` blesses: nothing in pinned upstream code, its authors'. */
const blessingAt = (file: string, line: number, text: string): string[] => {
  const blessed = isPinnedUpstream(file) ? [] : blessedIn(text);
  return blessed.length === 0
    ? []
    : [
        `${file}:${line}: a comment turns ${blessed.join(", ")} off here and not at the merge base. Fix the finding instead of turning the rule off.`,
      ];
};

/**
 * Lines a diff adds that turn a landmines rule or a counted preset's rule off in place
 * (`oxlint-disable`, `-next-line`, `-line`): the third way to bless a finding. Disables of other
 * rules, given with their reason, are the code's own business, and so are those of pinned
 * upstream code (pinned-upstream.ts), which its authors wrote.
 */
export const addedDisables = (diff: string): string[] => {
  const problems: string[] = [];
  let file = "";
  let line = 0;
  // The lines left in the current hunk, by its header's counts: a line of code that reads as a
  // header (`+++ b/…`) is still a line of the file it is in. A context line counts against both,
  // and a line that is none of a hunk's kinds ends it, so a hunk never runs on into the next file.
  let removedLeft = 0;
  let addedLeft = 0;
  for (const text of diff.split("\n")) {
    const inHunk = (removedLeft > 0 || addedLeft > 0) && HUNK_LINE.test(text);
    if (!inHunk) {
      const hunk = hunkAt(text);
      removedLeft = hunk?.removed ?? 0;
      addedLeft = hunk?.added ?? 0;
      line = hunk ? hunk.start - 1 : line;
      file = hunk ? file : fileFrom(text, file);
      continue;
    }
    const [mark] = text;
    const old = mark === " " || mark === "-";
    const added = mark === " " || mark === "+";
    removedLeft -= old ? 1 : 0;
    addedLeft -= added ? 1 : 0;
    line += added ? 1 : 0;
    if (mark === "+") {
      problems.push(...blessingAt(file, line, text));
    }
  }
  return problems;
};

/**
 * The `git diff` arguments `addedDisables` reads, against `base`: no context lines and git's own
 * plain output, whatever the local or global git configuration says, so no setting changes what
 * it parses.
 */
export const diffArgs = (base: string): string[] => [
  "-c",
  "diff.interHunkContext=0",
  "-c",
  "diff.context=0",
  "-c",
  "diff.noprefix=false",
  "-c",
  "diff.mnemonicPrefix=false",
  "-c",
  "diff.suppressBlankEmpty=false",
  "diff",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-relative",
  "--src-prefix=a/",
  "--dst-prefix=b/",
  "--unified=0",
  base,
  "--",
  "*.ts",
  "*.tsx",
  "*.mjs",
  "*.js",
];

/** Everything the change from `base` to `head` does to bless a finding. */
export const blessings = (
  base: { readonly counts: string; readonly config: string },
  head: { readonly counts: string; readonly config: string }
): string[] => [
  ...raisedCounts(
    countsOf(base.counts),
    countsOf(head.counts),
    "lint-counts.json"
  ),
  ...raisedCounts(
    allowsOf(base.config),
    allowsOf(head.config),
    "a landmines allow"
  ),
  ...addedOffs(offsOf(base.config), offsOf(head.config)),
];

/** A file as it is at `commit`, or empty when it did not exist there. */
export const atCommit = (
  root: string,
  commit: string,
  file: string
): string => {
  const shown = spawnSync("git", ["show", `${commit}:${file}`], {
    cwd: root,
    encoding: "utf-8",
  });
  return shown.status === 0 ? shown.stdout : "";
};

/** The commit where HEAD left `ref`. */
export const mergeBase = (root: string, ref: string): string =>
  execFileSync("git", ["merge-base", "HEAD", ref], {
    cwd: root,
    encoding: "utf-8",
  }).trim();

/** `blessings` between the merge base with `ref` and the working tree. */
export const blessingsSince = (
  root: string,
  ref: string,
  read: (file: string) => string
) => {
  const base = mergeBase(root, ref);
  const counted = atCommit(root, base, "lint-counts.json");
  // A merge base that counts nothing is before the counts were adopted: nothing to compare.
  if (counted.trim() === "") {
    const none: string[] = [];
    return { adopting: true, base, problems: none };
  }
  return {
    adopting: false,
    base,
    problems: [
      ...blessings(
        {
          config: atCommit(root, base, "oxlint.config.ts"),
          counts: counted,
        },
        { config: read("oxlint.config.ts"), counts: read("lint-counts.json") }
      ),
      ...addedDisables(
        spawnSync("git", diffArgs(base), {
          cwd: root,
          encoding: "utf-8",
          maxBuffer: 256 * 1024 * 1024,
        }).stdout
      ),
    ],
  };
};
