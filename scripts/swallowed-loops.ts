// A call's failure swallowed inside something that repeats, with nothing said, fails
// `pnpm check:worker` (swallowed-loops-scan.ts finds them). The sites from before the rule are
// counted per file in scripts/swallowed-loops.json, which `pnpm check:worker` holds exact both ways:
// a file with more sites than counted fails, and one with fewer fails until its count is lowered
// (taken off at none). This holds that it only shrinks:
//   node scripts/swallowed-loops.ts --since <ref>
// fails on a file added to it, and on a count that rose.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import { tsFiles } from "./contract-imports.ts";
import { OPT_OUT_PREFIX, swallowedSites } from "./swallowed-loops-scan.ts";
import type { Site } from "./swallowed-loops-scan.ts";
import type { SourceFile } from "./trace-payloads.ts";

export const LIST_FILE = "scripts/swallowed-loops.json";

/** The counted sites, by the file's path in the repository. */
export type Listed = ReadonlyMap<string, number>;

const List = Schema.Record(Schema.String, Schema.Int);

/** The list in a file's text; none when there is no text. */
export const listOf = (text: string | undefined): Listed =>
  text === undefined
    ? new Map()
    : new Map(Object.entries(Schema.decodeUnknownSync(List)(JSON.parse(text))));

/** The list as the working tree has it. */
export const readList = (root: string): Listed =>
  listOf(readFileSync(path.join(root, LIST_FILE), "utf-8"));

const FIX =
  'Fix: say it once per change with .pipe(sayingChanges("<what it is>")) from iii-effect before the swallow, or use saidOnce("<what it is>") instead of the swallow; or put "// Swallowed on purpose: <why>" on the line above it';

/**
 * What one worker's or package's swallowed sites break: each site of a file with more than the list
 * counts, a count above what is there, and an opt-out line that gives no reason. `unit` is its folder
 * in the repository (`workers/plex`), the sites' files are inside it.
 */
export const siteProblems = (
  unit: string,
  sites: readonly Site[],
  listed: Listed
): string[] => {
  const counted = sites.filter((site) => !site.emptyReason);
  const files = new Set([
    ...counted.map((site) => `${unit}/${site.file}`),
    ...[...listed.keys()].filter((file) => file.startsWith(`${unit}/`)),
  ]);
  const over = [...files].toSorted().flatMap((file) => {
    const here = counted.filter((site) => `${unit}/${site.file}` === file);
    const allowed = listed.get(file) ?? 0;
    if (here.length > allowed) {
      return here.map(
        (site) =>
          `${site.file}:${site.line}: a call's failure is swallowed by ${site.swallow} inside something that repeats, and nothing says it (${allowed} listed for ${file} in ${LIST_FILE}, ${here.length} found). ${FIX}`
      );
    }
    return here.length < allowed
      ? [
          `${LIST_FILE} counts ${allowed} for ${file}, which has ${here.length}. Fix: lower it to ${here.length}${here.length === 0 ? " (take the file off)" : ""}`,
        ]
      : [];
  });
  const empty = sites.flatMap((site) =>
    site.emptyReason
      ? [
          `${site.file}:${site.line}: "${OPT_OUT_PREFIX}" above ${site.swallow} gives no reason. Fix: say after the colon why the failure is swallowed`,
        ]
      : []
  );
  return [...over, ...empty];
};

/** One worker's or package's problems, read from its `src/`. */
export const swallowedLoopProblems = (
  unit: string,
  sources: readonly SourceFile[],
  listed: Listed
): string[] => {
  const { sites, unparsed } = swallowedSites(sources);
  return [...unparsed, ...siteProblems(unit, sites, listed)];
};

/** The packages' problems, each `packages/<name>` with a `src/`; none of them is a worker. */
export const packageProblems = (root: string, listed: Listed): string[] =>
  readdirSync(path.join(root, "packages"), { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        existsSync(path.join(root, "packages", entry.name, "src"))
    )
    .flatMap((entry) => {
      const dir = path.join(root, "packages", entry.name);
      const unit = `packages/${entry.name}`;
      const sources = tsFiles(path.join(dir, "src")).map((file) => ({
        path: path.relative(dir, file).replaceAll(path.sep, "/"),
        text: readFileSync(file, "utf-8"),
      }));
      return swallowedLoopProblems(unit, sources, listed).map(
        (problem) => `${unit}: ${problem}`
      );
    });

/** Entries for a folder that is neither a worker nor a package here. */
export const goneUnits = (listed: Listed, units: readonly string[]): string[] =>
  [...listed.keys()].flatMap((file) =>
    units.some((unit) => file.startsWith(`${unit}/`))
      ? []
      : [
          `${LIST_FILE} counts ${file}, which is in no worker or package here. Fix: take it off the list`,
        ]
  );

/** What a change did to the list that it may not: each file it added, or whose count it raised. */
export const growth = (before: Listed, after: Listed): string[] =>
  [...after].flatMap(([file, count]) => {
    const was = before.get(file);
    if (was === undefined) {
      return [`${file} was added to ${LIST_FILE}, which only shrinks. ${FIX}`];
    }
    return count > was
      ? [
          `${file} went from ${was} to ${count} in ${LIST_FILE}, which only shrinks. ${FIX}`,
        ]
      : [];
  });

const main = () => {
  const at = process.argv.indexOf("--since");
  const since = at === -1 ? undefined : process.argv[at + 1];
  if (since === undefined) {
    console.error(
      `Usage: node ${LIST_FILE.replace(".json", ".ts")} --since <ref>`
    );
    process.exit(2);
  }
  const root = path.resolve(import.meta.dirname, "..");
  let before: string | undefined;
  try {
    before = execFileSync("git", ["show", `${since}:${LIST_FILE}`], {
      cwd: root,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    // The change that adds the list has none to compare with.
    before = undefined;
  }
  if (before === undefined) {
    console.log(`${LIST_FILE} is new since ${since}.`);
    return;
  }
  const was = listOf(before);
  const now = readList(root);
  const problems = growth(was, now);
  const left = [...was.keys()].filter((file) => !now.has(file));
  if (left.length > 0) {
    console.log(`Off ${LIST_FILE} since ${since}: ${left.join(", ")}.`);
  }
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(`${LIST_FILE} only shrank since ${since}.`);
};

if (import.meta.main) {
  main();
}
