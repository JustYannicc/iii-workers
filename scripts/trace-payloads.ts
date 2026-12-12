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

/** Whether a line touches the switch through the environment rather than the helper. */
export const touchesSwitch = (line: string): boolean =>
  !isComment(line) &&
  line.includes(SWITCH) &&
  /\bprocess\.env\b|\bConfig\.\w+\(/u.test(line);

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
  const usesHelper = files.some((file) => file.text.includes(`"${HELPER}"`));
  const entry = files.find((file) => file.path === ENTRY);
  const entryImports = entry?.text
    .split("\n")
    .some((line) => line.trim() === HELPER_IMPORT);
  return [
    ...byHand,
    ...(usesHelper && entryImports !== true
      ? [
          `${HELPER} is imported, but not by ${ENTRY}, where it says this worker keeps payloads out of traces. Fix: \`${HELPER_IMPORT}\` at the top of ${ENTRY}`,
        ]
      : []),
  ];
};
