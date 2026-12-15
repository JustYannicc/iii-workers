// What a pull request may not do to the lint counts: raise one, add one, or turn a rule off for a
// file. Counts are exact both ways, so a count that is too high already fails `pnpm check`; this
// catches the other direction, a finding blessed by raising its count in the same change. It
// compares against the merge base, so a pull request is not blamed for what landed after it
// branched. A count that moves to another file with its code (`pnpm lint:counts --move`) keeps
// its rule's total, and passes.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import { ADOPTABLE } from "./lint-counts-core.ts";
import { pinOf } from "./pinned-upstream.ts";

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
const BLESSABLE = ["landmines/", ...ADOPTABLE];

/** The landmines and counted preset rules a line's `oxlint-disable` comment turns off. */
const blessedIn = (text: string): string[] =>
  (DISABLE.exec(text)?.groups?.rules ?? "")
    .split(/[\s,]+/u)
    .filter((rule) => BLESSABLE.some((prefix) => rule.startsWith(prefix)));

/** Each landmines or counted preset rule `text`'s comments turn off, with the lines that do. */
export const disablesIn = (text: string): Map<string, number[]> => {
  const found = new Map<string, number[]>();
  for (const [index, line] of text.split(/\r?\n|\r/u).entries()) {
    for (const rule of blessedIn(line)) {
      found.set(rule, [...(found.get(rule) ?? []), index + 1]);
    }
  }
  return found;
};

/** A file as it is now and at the merge base (`undefined` where it did not exist). */
export interface FileThen {
  readonly file: string;
  readonly base: string | undefined;
  readonly head: string;
}

/**
 * The comments that turn a landmines rule or a counted preset's rule off in place
 * (`oxlint-disable`, `-next-line`, `-line`) more often in a file now than at the merge base: the
 * third way to bless a finding. Counted in each file's whole content, never read from a diff, so a
 * binary file, a copy, a rename, a quoted path or a git setting changes nothing; a renamed file is
 * a new one, counted against nothing. Disables of other rules, given with their reason, are the
 * code's own business.
 */
export const raisedDisables = (files: readonly FileThen[]): string[] =>
  files.flatMap(({ file, base, head }) => {
    const before = disablesIn(base ?? "");
    return [...disablesIn(head)].flatMap(([rule, lines]) => {
      const was = before.get(rule)?.length ?? 0;
      return lines.length > was
        ? [
            `${file}:${lines.join(",")}: comments turn ${rule} off ${lines.length} time(s) here and ${was} at the merge base. Fix the finding instead of turning the rule off.`,
          ]
        : [];
    });
  });

/** Runs git in `root` and returns its output as bytes. */
const gitBytes = (root: string, args: string[], input?: string): Buffer =>
  execFileSync("git", args, {
    cwd: root,
    input,
    maxBuffer: 1024 * 1024 * 1024,
  });

// Paths are read as latin1, one character per byte, so any path's bytes survive the round trip
// to the file system and match between git's listings.

/** The blob of each path in `commit`'s tree: NUL-separated, so no path is quoted or escaped. */
const blobsAt = (root: string, commit: string): Map<string, string> => {
  const blobs = new Map<string, string>();
  for (const entry of gitBytes(root, [
    "ls-tree",
    "-r",
    "-z",
    "--full-tree",
    commit,
  ])
    .toString("latin1")
    .split("\0")) {
    const tab = entry.indexOf("\t");
    const [, type, oid] = entry.slice(0, tab).split(" ");
    if (tab > 0 && type === "blob" && oid !== undefined) {
      blobs.set(entry.slice(tab + 1), oid);
    }
  }
  return blobs;
};

/** The content of each blob in `oids`, read in one `git cat-file --batch`. */
const blobContents = (
  root: string,
  oids: readonly string[]
): Map<string, string> => {
  const contents = new Map<string, string>();
  if (oids.length === 0) {
    return contents;
  }
  const out = gitBytes(root, ["cat-file", "--batch"], `${oids.join("\n")}\n`);
  let at = 0;
  for (const oid of oids) {
    const end = out.indexOf(10, at);
    const size = Number(out.subarray(at, end).toString("utf-8").split(" ")[2]);
    contents.set(oid, out.subarray(end + 1, end + 1 + size).toString("utf-8"));
    at = end + 1 + size + 1;
  }
  return contents;
};

/** A tracked file's bytes in the working tree, or nothing when it is deleted there. */
const readNow = (file: string): Buffer | undefined => {
  try {
    return readFileSync(Buffer.from(file, "latin1"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
};

/** Source files lint reads, by extension. */
const LINTED = /\.(?:ts|tsx|mjs|js)$/u;

/**
 * Every source file the checkout tracks, as it is in the working tree and at `base`, but pinned
 * upstream code whose bytes are the ones recorded for it (pinned-upstream.ts), whose disables are
 * its authors'.
 */
export const filesSince = (root: string, base: string): FileThen[] => {
  const tracked = gitBytes(root, ["ls-files", "-z", "--cached"])
    .toString("latin1")
    .split("\0")
    .filter((file) => LINTED.test(file));
  const now = tracked.flatMap((file) => {
    const bytes = readNow(path.join(root, file));
    return bytes === undefined || pinOf(file, bytes) !== undefined
      ? []
      : [{ file, head: bytes.toString("utf-8") }];
  });
  // Only a file with a disable now can have more than at the base.
  const counted = now.filter(({ head }) => disablesIn(head).size > 0);
  const blobs = blobsAt(root, base);
  const oids = counted.flatMap(({ file }) => blobs.get(file) ?? []);
  const contents = blobContents(root, [...new Set(oids)]);
  return counted.map(({ file, head }) => {
    const oid = blobs.get(file);
    return {
      base: oid === undefined ? undefined : contents.get(oid),
      file,
      head,
    };
  });
};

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
      ...raisedDisables(filesSince(root, base)),
    ],
  };
};
