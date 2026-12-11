// Directives that turn a check off in place, held to what the repository agreed.
//
// A file-level `oxlint-disable` covers only what comes after it, and rules about the whole file
// (max-classes-per-file and the like) report at line 1, so a directive anywhere but line 1 lets
// them through. A formatter that sorts imports moves imports above it without a word; this says
// so before lint does.
//
// An `@effect-diagnostics` directive turns one of Effect's diagnostics off in the type check.
// Each says why after ` -- `, and they are counted exactly per file in EFFECT_SUPPRESSIONS: one
// more, or one fewer, fails until the list says so, so the list only shrinks. tsrs itself reports
// a directive that suppresses nothing.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

/** A file-level directive: not `oxlint-disable-next-line` or `-line`. */
const FILE_LEVEL = /^\s*(?:\/\*|\/\/)\s*oxlint-disable(?![\w-])/u;

/**
 * `@effect-diagnostics` or `@effect-diagnostics-next-line` and a `rule:setting`, anywhere on a
 * line: tsrs honours one in any comment, after code, even in a string.
 */
const EFFECT_DIRECTIVE = /@effect-diagnostics(?:-next-line)?\s+\S+:\w/gu;

/** Why it is there, after the rules. */
const REASON = /\s--\s+\S/u;

/**
 * The Effect diagnostics each file turns off, exactly. Lower a count when a suppression goes;
 * raise one only with a reason on the directive that a reviewer accepts.
 */
export const EFFECT_SUPPRESSIONS: Readonly<Record<string, number>> = {
  // Schema.Number is what defineFunction and defineSettings must refuse.
  "packages/iii-effect/tests/contract.test.ts": 3,
  // Contracts that must not compile: @ts-expect-error does not cover Effect's diagnostics
  // (https://github.com/Effect-TS/tsgo/issues/1101).
  "packages/iii-effect/tests/types.test.ts": 5,
};

/** The problems in one file's text: each file-level directive that is not its first line. */
export const directiveProblems = (file: string, text: string): string[] =>
  text
    .split("\n")
    .flatMap((line, index) =>
      index > 0 && FILE_LEVEL.test(line)
        ? [
            `${file}:${index + 1}: a file-level oxlint-disable below line 1 misses what rules about the whole file report at line 1, and everything above it. Fix: move it to line 1, above the comments and imports (an import sort may have pushed it down)`,
          ]
        : []
    );

/** One file's `@effect-diagnostics` directives against the `allowed` count. */
export const effectSuppressionProblems = (
  file: string,
  text: string,
  allowed = 0
): string[] => {
  const lines = text.split("\n").flatMap((line, index) =>
    Array.from(line.matchAll(EFFECT_DIRECTIVE), () => ({
      line,
      number: index + 1,
    }))
  );
  const unexplained = lines
    .filter(({ line }) => !REASON.test(line))
    .map(
      ({ number }) =>
        `${file}:${number}: an @effect-diagnostics directive without a reason. Fix: say why after \` -- \`, or fix what it hides`
    );
  if (lines.length === allowed) {
    return unexplained;
  }
  const fix =
    lines.length > allowed
      ? "fix what the new one hides; when it must stay, raise the count in EFFECT_SUPPRESSIONS (scripts/lint-directives.ts) in the same change"
      : "lower the count in EFFECT_SUPPRESSIONS (scripts/lint-directives.ts) to match";
  return [
    ...unexplained,
    `${file}: ${lines.length} @effect-diagnostics directive${lines.length === 1 ? "" : "s"}, ${allowed} counted. Fix: ${fix}`,
  ];
};

/** Every tracked TypeScript file in the repository. */
export const lintDirectiveProblems = (root: string): string[] => {
  const texts = new Map<string, string>();
  for (const file of execFileSync("git", ["ls-files", "*.ts"], {
    cwd: root,
    encoding: "utf-8",
  }).split("\n")) {
    try {
      texts.set(file, readFileSync(path.join(root, file), "utf-8"));
    } catch {
      // The empty last line, or listed but deleted in the working tree.
    }
  }
  return [
    ...[...texts].flatMap(([file, text]) => [
      ...directiveProblems(file, text),
      ...effectSuppressionProblems(file, text, EFFECT_SUPPRESSIONS[file]),
    ]),
    ...Object.keys(EFFECT_SUPPRESSIONS)
      .filter((file) => !texts.has(file))
      .map(
        (file) =>
          `${file}: counted in EFFECT_SUPPRESSIONS but not in the repository. Fix: remove its entry`
      ),
  ];
};
