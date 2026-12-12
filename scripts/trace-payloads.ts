// Every worker keeps function payloads out of the engine's traces: `iii-effect/private` is the
// first import of its `src/index.ts`, which sets `III_DISABLE_TRACE_PAYLOADS` whatever the
// environment says. A worker whose inputs and outputs hold nothing of a person's may leave them on,
// and says why in a line the check reads (`OPT_OUT`). Setting or reading the switch by hand lets an
// environment decide: `??=` and `||=` keep a "0" or "" the host set, and a read that branches on it
// does too. Pure, so the rule is tested without a worker on disk; check-worker.ts reads the
// workers, and trace-payloads-codemod.ts converts what this finds.

/** A worker's source file: its path inside the worker (`src/index.ts`) and its text. */
export interface SourceFile {
  readonly path: string;
  readonly text: string;
}

export const SWITCH = "III_DISABLE_TRACE_PAYLOADS";
export const HELPER = "iii-effect/private";
export const HELPER_IMPORT = `import "${HELPER}";`;
const ENTRY = "src/index.ts";

/** The line in `src/index.ts` by which a worker leaves payloads on, and why. */
export const OPT_OUT_PREFIX = "// Trace payloads stay on: ";
const OPT_OUT = /^\/\/ Trace payloads stay on:(?<reason>.*)$/mu;
const MIN_REASON = 20;

const isComment = (line: string) => /^\s*(?:\/\/|\/\*|\*)/u.test(line);
/** The line without a trailing `// …` comment. */
const code = (line: string) => line.replace(/(?:^|\s)\/\/.*$/u, "");

const TOUCHES = [
  // `process.env.X`, `env.X` (from node:process), `env?.X`, `process.env["X"]`, `delete …`.
  new RegExp(
    `\\.${SWITCH}\\b|(?:[\\w$)\\]]|\\?\\.)\\s*\\[\\s*["'\`]${SWITCH}["'\`]\\s*\\]`,
    "u"
  ),
  // A constant holding the name, for `process.env[KEY]`.
  new RegExp(`(?<![=!<>])=\\s*["'\`]${SWITCH}["'\`]`, "u"),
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

// Forms a formatter wraps over several lines, matched over the whole text.
const SPANNING = [
  // `const { X } = process.env`, `const { X = "1" } = env`, across lines.
  new RegExp(
    `\\{[^{}]*\\b${SWITCH}\\b[^{}]*\\}\\s*=\\s*(?:process\\.)?env\\b`,
    "gu"
  ),
  // Effect's `Config.string("X")`, `Config.boolean(\n  "X"\n)`.
  new RegExp(`\\bConfig\\.\\w+\\(\\s*["'\`]${SWITCH}`, "gu"),
  // `Object.assign(process.env, {\n  X: "1",\n})`, as a formatter keeps it.
  new RegExp(
    `\\b(?:Object|Reflect)\\.\\w+\\(\\s*(?:process\\.)?env\\b[^;]*?\\b${SWITCH}\\b`,
    "gu"
  ),
];

/** The 1-based lines of `text` that touch the switch, comments left out. */
export const switchLines = (text: string): number[] => {
  const lines = text.split("\n");
  const bare = lines.map((line) => (isComment(line) ? "" : code(line)));
  const joined = bare.join("\n");
  const spanning = SPANNING.flatMap((pattern) =>
    [...joined.matchAll(pattern)].map(
      (match) => joined.slice(0, match.index).split("\n").length
    )
  );
  const single = lines.flatMap((line, index) =>
    touchesSwitch(line) ? [index + 1] : []
  );
  return [...new Set([...single, ...spanning])].toSorted((a, b) => a - b);
};

/** Whether `text` imports the helper, for its effect or for `payloadsOffTraces`. */
const importsHelper = (text: string) =>
  /\bfrom\s*["']iii-effect\/private["']|^\s*import\s*["']iii-effect\/private["']/mu.test(
    text
  );

/** Whether the first import statement of `text` is of the helper. */
export const helperFirst = (text: string): boolean => {
  const first = /^import\b[^;]*;?/mu.exec(text)?.[0] ?? "";
  // A type-only import is erased: it runs nothing.
  return (
    !/^import\s+type\b/u.test(first) &&
    /["']iii-effect\/private["']/u.test(first)
  );
};

/** The reason `text` gives for leaving payloads on, if it gives one. */
export const optOutReason = (text: string): string | undefined =>
  OPT_OUT.exec(text)?.groups?.reason?.trim();

/** What a new import of the helper says above it. */
export const HELPER_COMMENT =
  "// Keeps every function's input and output out of the engine's traces, whatever the environment says.";

/**
 * `text` with its opt-out (the line and the comment lines after it) turned into the helper's
 * import: what a copy of a template that leaves payloads on starts with.
 */
export const withoutOptOut = (text: string): string => {
  const lines = text.split("\n");
  const at = lines.findIndex((line) => OPT_OUT.test(line));
  if (at === -1) {
    return text;
  }
  let end = at + 1;
  while (/^\s*\/\//u.test(lines[end] ?? "")) {
    end += 1;
  }
  lines.splice(at, end - at, HELPER_COMMENT, HELPER_IMPORT);
  return lines.join("\n");
};

/** What is wrong with how the entry keeps payloads out, or says why it does not. */
const entryProblems = (entry: string, anyHelper: boolean): string[] => {
  const reason = optOutReason(entry);
  if (reason !== undefined) {
    if (anyHelper) {
      return [
        `${ENTRY} says trace payloads stay on, but the worker imports ${HELPER}, which turns them off. Fix: keep one; a worker that returns anything of a person's keeps the import`,
      ];
    }
    return reason.length >= MIN_REASON
      ? []
      : [
          `${ENTRY} leaves trace payloads on without saying why. Fix: \`${OPT_OUT_PREFIX}<why nothing its functions take or return is a person's>\``,
        ];
  }
  return helperFirst(entry)
    ? []
    : [
        `${ENTRY} does not import ${HELPER} first, so the SDK copies every function's input and output into the engine's traces. Fix: \`${HELPER_IMPORT}\` as the first import of ${ENTRY} (node scripts/trace-payloads-codemod.ts adds it); a worker whose inputs and outputs hold nothing of a person's says so instead, with \`${OPT_OUT_PREFIX}<why>\``,
      ];
};

const FIX = `Fix: remove it and put \`${HELPER_IMPORT}\` at the top of ${ENTRY} (node scripts/trace-payloads-codemod.ts does both for a top-level \`??=\`, \`||=\` or \`=\` line); to read the switch, \`payloadsOffTraces\` from ${HELPER}`;

/** The problems in one worker's `src/` files. */
export const tracePayloadProblems = (
  files: readonly SourceFile[]
): string[] => {
  const byHand = files.flatMap((file) =>
    switchLines(file.text).map(
      (line) =>
        `${file.path}:${line} sets or reads ${SWITCH} itself, so an environment value such as "0" can put a person's content back into the engine's traces. ${FIX}`
    )
  );
  const anyHelper = files.some((file) => importsHelper(file.text));
  const entry = files.find((file) => file.path === ENTRY);
  return [...byHand, ...entryProblems(entry?.text ?? "", anyHelper)];
};
