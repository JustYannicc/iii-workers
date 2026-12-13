// Directives that turn a check off in place, held to what the repository agreed.
//
// A file-level `oxlint-disable` covers only what comes after it, and rules about the whole file
// (max-classes-per-file and the like) report at line 1, so a directive anywhere but line 1 lets
// them through. A formatter that sorts imports moves imports above it without a word; this says
// so before lint does.
//
// An `@effect-diagnostics-next-line` directive turns Effect's diagnostics off for one line of the
// type check. Each says why after ` -- `, and the rules they turn off are counted exactly per file
// in EFFECT_SUPPRESSIONS: one more, or one fewer, fails until the list says so, so the list only
// shrinks. A directive for the whole file is refused. tsrs itself warns about a directive none of
// whose rules takes effect (TS377000), which fails the check.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

/** A file-level directive: not `oxlint-disable-next-line` or `-line`. */
const FILE_LEVEL = /^\s*(?:\/\*|\/\/)\s*oxlint-disable(?![\w-])/u;

/** A directive's name: tsrs honours one in any comment, after code, even in a string. */
const EFFECT_DIRECTIVE = /^@effect-diagnostics(?<site>-next-line)?(?=\s)/u;

/**
 * A `rule:setting` anywhere after the name, as tsrs reads them: before or after other words, after
 * the reason, in any case. tsrs wants a space before each; this counts one after a comma too, which
 * tsrs then reports as a directive with no effect. A directive with none is words about one.
 */
const RULE =
  /(?:[a-z]\w*|\*):(?:off|error|warning|suggestion|message|skip-file)(?![\w-])/giu;

/** A rule turned off at one site, by name. */
const NAMED_OFF = /^[a-z]\w*:off$/iu;

/** Why it is there, after the last rule. */
const REASON = /^\s+--\s+\S/u;

/**
 * The Effect diagnostics each file turns off, exactly. Lower a count when a suppression goes;
 * raise one only with a reason on the directive that a reviewer accepts.
 */
export const EFFECT_SUPPRESSIONS = new Map<string, number>([
  // Schema.Number is what defineFunction must refuse.
  ["packages/iii-effect/tests/across-call-schema.test.ts", 1],
  // Schema.Number is what defineFunction and defineSettings must refuse.
  ["packages/iii-effect/tests/contract.test.ts", 3],
  // A refusal that must not compile: @ts-expect-error does not cover Effect's diagnostics
  // (https://github.com/Effect-TS/tsgo/issues/1101).
  ["packages/person-approval/tests/refusing.test.ts", 1],
  // Type-level tests: 4 contracts that must not compile, where @ts-expect-error does not cover
  // Effect's diagnostics (https://github.com/Effect-TS/tsgo/issues/1101), and the plain Error one of
  // them must refuse.
  ["packages/iii-effect/tests/types.test.ts", 5],
]);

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

/**
 * One file's `@effect-diagnostics` directives against the `allowed` count of rules they turn off.
 * Each covers one site (`-next-line`) and says why.
 */
export const effectSuppressionProblems = (
  file: string,
  text: string,
  allowed = 0
): string[] => {
  const directives = text.split("\n").flatMap((line, index) =>
    line.split(/(?=@effect-diagnostics)/u).flatMap((part) => {
      const name = EFFECT_DIRECTIVE.exec(part);
      const after = part.slice(name?.[0].length ?? 0);
      const found = [...after.matchAll(RULE)];
      const last = found.at(-1);
      return name === null || last === undefined
        ? []
        : [
            {
              number: index + 1,
              reason: after.slice(last.index + last[0].length),
              rules: found.map((rule) => rule[0]),
              site: name.groups?.site,
            },
          ];
    })
  );
  const problems = directives.flatMap(({ number, reason, rules, site }) => [
    ...(site === undefined
      ? [
          `${file}:${number}: an @effect-diagnostics directive for the whole file. Fix: one @effect-diagnostics-next-line on the line before each site`,
        ]
      : []),
    ...rules
      .filter((rule) => !NAMED_OFF.test(rule))
      .map(
        (rule) =>
          `${file}:${number}: ${rule} is not one named rule :off (* is every rule, skip-file the whole file, a severity hides as much). Fix: \`<rule>:off\` on the line before the site`
      ),
    ...(REASON.test(reason)
      ? []
      : [
          `${file}:${number}: an @effect-diagnostics directive without a reason after its last rule. Fix: say why after \` -- \`, or fix what it hides`,
        ]),
  ]);
  const count = directives.reduce((sum, { rules }) => sum + rules.length, 0);
  if (count === allowed) {
    return problems;
  }
  const fix =
    count > allowed
      ? "fix what the new one hides; when it must stay, raise the count in EFFECT_SUPPRESSIONS (scripts/lint-directives.ts) in the same change"
      : "lower the count in EFFECT_SUPPRESSIONS (scripts/lint-directives.ts) to match";
  return [
    ...problems,
    `${file}: ${count} Effect rule${count === 1 ? "" : "s"} turned off, ${allowed} counted. Fix: ${fix}`,
  ];
};

/** The tracked TypeScript files (`.ts`, `.tsx`, `.mts`, `.cts`) under `paths`, or all of them. */
export const trackedTypeScript = (
  root: string,
  paths: readonly string[] = []
): string[] =>
  execFileSync(
    "git",
    ["ls-files", "--", ...(paths.length > 0 ? paths : ["."])],
    { cwd: root, encoding: "utf-8" }
  )
    .split("\n")
    .filter((file) => /\.(?:ts|tsx|mts|cts)$/u.test(file));

/** The directive problems in every tracked TypeScript file of the repository. */
export const lintDirectiveProblems = (root: string): string[] => {
  const texts = new Map<string, string>();
  for (const file of trackedTypeScript(root)) {
    try {
      texts.set(file, readFileSync(path.join(root, file), "utf-8"));
    } catch {
      // Listed but deleted in the working tree.
    }
  }
  return [
    ...[...texts].flatMap(([file, text]) => [
      ...directiveProblems(file, text),
      ...effectSuppressionProblems(file, text, EFFECT_SUPPRESSIONS.get(file)),
    ]),
    ...[...EFFECT_SUPPRESSIONS.keys()].flatMap((file) =>
      texts.has(file)
        ? []
        : [
            `${file}: counted in EFFECT_SUPPRESSIONS but not in the repository. Fix: remove its entry`,
          ]
    ),
  ];
};
