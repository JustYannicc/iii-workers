// What lint-counts.ts does with the counts, kept apart from oxlint and the file system so a test
// can drive it: compare what is found with what is counted, lower, move, and adopt.
import { devNull } from "node:os";

/** Rule, then file, then how many findings. */
export type Counts = Map<string, Map<string, number>>;

/** One finding: its rule as the config names it, its file, and the line it is on. */
export interface Finding {
  readonly rule: string;
  readonly file: string;
  readonly line: number;
}

/**
 * What every lint here passes oxlint (lint:counts, and `pnpm check` through ultracite): nested
 * configs off, so a `.oxlintrc.json` in a folder cannot turn a rule off there; and the system's
 * empty file as the ignore file, so a root `.eslintignore` (oxlint's default) hides nothing. The
 * config's `ignorePatterns` still apply. lint:counts --since fails on either file besides.
 */
export const OXLINT_FLAGS: readonly string[] = [
  "--disable-nested-config",
  `--ignore-path=${devNull}`,
];

/** The presets whose findings may be counted. Landmines keeps its own `allow` in the config. */
export const ADOPTABLE = ["anti-slop/", "gdp-ts/", "react/", "jsx-a11y/"];

/** A template's copy must start with no counts, so nothing under a template is ever counted. */
export const TEMPLATES = ["workers/greeter/", "workers/sample-service/"];

export const isTemplate = (file: string) =>
  TEMPLATES.some((template) => file.startsWith(template));

/** The findings, counted per rule and file. */
export const countFindings = (findings: readonly Finding[]): Counts => {
  const found: Counts = new Map();
  for (const { file, rule } of findings) {
    const files = found.get(rule) ?? new Map<string, number>();
    files.set(file, (files.get(file) ?? 0) + 1);
    found.set(rule, files);
  }
  return found;
};

/**
 * The counts of the files under `paths` only (folders or files, relative to the root), for a lint
 * of those paths alone: a counted file it did not lint has no findings in its report, which is not
 * fewer findings.
 */
export const within = (counts: Counts, paths: readonly string[]): Counts =>
  new Map(
    [...counts].map(([rule, files]) => [
      rule,
      new Map(
        [...files].filter(([file]) =>
          paths.some(
            (dir) =>
              file === dir || file.startsWith(`${dir.replace(/\/+$/u, "")}/`)
          )
        )
      ),
    ])
  );

const copy = (counts: Counts): Counts =>
  new Map([...counts].map(([rule, files]) => [rule, new Map(files)]));

const TOLD =
  "Fix the finding; counts are raised only by the integrator, with `pnpm lint:counts --adopt`.";

/**
 * Where the counts and the findings differ, one problem each with its fix, and the counts lowered
 * to what is left. A file with more findings than counted lists every line of that rule in it,
 * since a count cannot say which one is new.
 */
export const compare = (counts: Counts, findings: readonly Finding[]) => {
  const found = countFindings(findings);
  const problems: string[] = [];
  const lowered: Counts = new Map();
  for (const [rule, files] of counts) {
    const left = new Map<string, number>();
    for (const [file, allowed] of files) {
      const now = found.get(rule)?.get(file) ?? 0;
      if (now > allowed) {
        const lines = findings
          .flatMap((finding) =>
            finding.rule === rule && finding.file === file ? [finding.line] : []
          )
          .toSorted((a, b) => a - b);
        problems.push(
          `${file}: ${now} findings of ${rule}, ${allowed} counted, on lines ${lines.join(", ")}. ${TOLD}`
        );
      } else if (now < allowed) {
        problems.push(
          `${file}: ${now} findings of ${rule}, ${allowed} counted. Fix: run \`pnpm lint:counts --lower\` to lower its entry, or \`pnpm lint:counts --move ${file} <new file>\` first if the code moved`
        );
      }
      if (now > 0) {
        left.set(file, Math.min(now, allowed));
      }
    }
    lowered.set(rule, left);
  }
  return { lowered, problems };
};

/**
 * Carry a count to the file code moved into: what the old file lost, as far as the new file has
 * it, so a finding written alongside the move stays an error.
 */
export const move = (
  counts: Counts,
  found: Counts,
  from: string,
  to: string
) => {
  const next = copy(counts);
  let carried = 0;
  for (const [rule, files] of next) {
    const allowed = files.get(from) ?? 0;
    const left = found.get(rule)?.get(from) ?? 0;
    const counted = files.get(to) ?? 0;
    const moved = Math.min(
      Math.max(allowed - left, 0),
      Math.max((found.get(rule)?.get(to) ?? 0) - counted, 0)
    );
    if (moved > 0) {
      files.set(to, counted + moved);
      files.set(from, allowed - moved);
      carried += moved;
    }
    if ((files.get(from) ?? 0) === 0) {
      files.delete(from);
    }
  }
  return { carried, counts: next };
};

/**
 * Count every finding of the rules under `prefixes`, which must be presets in ADOPTABLE: the
 * new counts, a line for each entry added or raised, and a line for each finding under a template
 * that it refused to count. Entries of other rules stay as they were.
 */
export const adopt = (
  counts: Counts,
  found: Counts,
  prefixes: readonly string[]
) => {
  const unknown = prefixes.filter((prefix) => !ADOPTABLE.includes(prefix));
  if (prefixes.length === 0 || unknown.length > 0) {
    return {
      counts,
      raised: [],
      refused: [
        `--adopt takes one or more of ${ADOPTABLE.join(", ")}${unknown.length > 0 ? `; not ${unknown.map((prefix) => JSON.stringify(prefix)).join(", ")}` : ""}.`,
      ],
    };
  }
  const next = copy(counts);
  const raised: string[] = [];
  const refused: string[] = [];
  for (const [rule, files] of found) {
    if (prefixes.some((prefix) => rule.startsWith(prefix))) {
      const was = counts.get(rule) ?? new Map<string, number>();
      const kept = new Map<string, number>();
      for (const [file, count] of files) {
        if (isTemplate(file)) {
          refused.push(
            `${file}: ${count} findings of ${rule} not counted: a template starts at zero, so fix them.`
          );
        } else {
          kept.set(file, count);
          const before = was.get(file) ?? 0;
          if (count > before) {
            raised.push(`${file}: ${rule} ${before} → ${count}`);
          }
        }
      }
      next.set(rule, kept);
    }
  }
  return { counts: next, raised, refused };
};
