// A worker keeps a person's content out of the engine's traces through `iii-effect/private`, which
// sets `III_DISABLE_TRACE_PAYLOADS` whatever the environment says. Setting or reading the switch
// by hand lets an environment decide: `??=` and `||=` keep a "0" or "" the host set, and a read
// that branches on it does too. Pure, so the rule is tested without a worker on disk;
// check-worker.ts reads the workers, and trace-payloads-codemod.ts converts what this finds.

/** A worker's source file: its path inside the worker (`src/index.ts`) and its text. */
export interface SourceFile {
  readonly path: string;
  readonly text: string;
}

export const SWITCH = "III_DISABLE_TRACE_PAYLOADS";
export const HELPER = "iii-effect/private";
export const HELPER_IMPORT = `import "${HELPER}";`;
const ENTRY = "src/index.ts";

const isComment = (line: string) => /^\s*(?:\/\/|\/\*|\*)/u.test(line);
/** The line without a trailing `// …` comment. */
const code = (line: string) => line.replace(/(?:^|\s)\/\/.*$/u, "");

const TOUCHES = [
  // `process.env.X`, `env.X` (from node:process), `env?.X`, `process.env["X"]`, `delete …`.
  new RegExp(
    `\\.${SWITCH}\\b|(?:[\\w$)\\]]|\\?\\.)\\s*\\[\\s*["'\`]${SWITCH}["'\`]\\s*\\]`,
    "u"
  ),
  // `const { X } = process.env`.
  new RegExp(`\\b${SWITCH}\\b[^=]*\\}\\s*=\\s*(?:process\\.)?env\\b`, "u"),
  // Effect's `Config.string("X")`.
  new RegExp(`\\bConfig\\.\\w+\\(\\s*["'\`]${SWITCH}`, "u"),
  // `Object.assign(process.env, { X: … })`, `Reflect.set(process.env, "X", …)` on one line.
  new RegExp(
    `\\b(?:Object|Reflect)\\.\\w+\\(\\s*(?:process\\.)?env\\b.*\\b${SWITCH}\\b`,
    "u"
  ),
];

/**
 * Whether a line sets or reads the switch through the environment rather than the helper. Prose,
 * a list of names and a child process's `{ ...process.env, X: "1" }` do not count.
 */
export const touchesSwitch = (line: string): boolean =>
  !isComment(line) && TOUCHES.some((touch) => touch.test(code(line)));

/** Whether `text` imports the helper, for its effect or for `payloadsOffTraces`. */
const importsHelper = (text: string) =>
  /\bfrom\s*["']iii-effect\/private["']|^\s*import\s*["']iii-effect\/private["']/mu.test(
    text
  );

const FIX = `Fix: remove it and put \`${HELPER_IMPORT}\` at the top of ${ENTRY} (node scripts/trace-payloads-codemod.ts does both); to read the switch, \`payloadsOffTraces\` from ${HELPER}`;

/** The problems in one worker's `src/` files. */
export const tracePayloadProblems = (
  files: readonly SourceFile[]
): string[] => {
  const byHand = files.flatMap((file) =>
    file.text
      .split("\n")
      .flatMap((line, index) =>
        touchesSwitch(line)
          ? [
              `${file.path}:${index + 1} sets or reads ${SWITCH} itself, so an environment value such as "0" can put a person's content back into the engine's traces. ${FIX}`,
            ]
          : []
      )
  );
  const usesHelper = files.some((file) => importsHelper(file.text));
  const entry = files.find((file) => file.path === ENTRY);
  return [
    ...byHand,
    ...(usesHelper && (entry === undefined || !importsHelper(entry.text))
      ? [
          `${HELPER} is imported, but not by ${ENTRY}, where it says this worker keeps payloads out of traces. Fix: \`${HELPER_IMPORT}\` at the top of ${ENTRY}`,
        ]
      : []),
  ];
};
