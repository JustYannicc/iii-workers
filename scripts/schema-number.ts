// Effect's `schemaNumber` diagnostic, fixed where it is mechanical: `Schema.Number` becomes
// `Schema.Finite` and `Schema.NumberFromString` becomes `Schema.FiniteFromString`. Both refuse
// NaN and ±Infinity, which this repository's contracts never carry (AGENTS.md: numbers are
// `Schema.Finite` or `Schema.Int`). Left alone: a `Schema.Number` whose first check is `isInt` or
// `isFinite`, which the diagnostic accepts, and a line under a `schemaNumber:off` directive. Only
// `Schema.`-qualified uses change; an alias (`S.Number`) is yours. Whether a number is an integer
// is a judgement, so `Schema.Int` stays yours too: read the diff.
// The scanner that keeps comments and strings out does not know regular expression literals: a
// quote or backtick inside one can throw it off. Rerunnable; a second run changes nothing.
//   pnpm schema-number                    the workspace's packages and scripts/
//   pnpm schema-number workers/notes      the files under these paths
//   pnpm schema-number --check            list what it would change, and fail if anything
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { pnpmPackages } from "./affected.ts";
import { trackedTypeScript } from "./lint-directives.ts";

/** A check after the schema that the diagnostic accepts: whole or finite numbers only. */
const ACCEPTED = String.raw`\s*\.\s*check\(\s*Schema\.is(?:Int|Finite)\(|\s*\.\s*pipe\(\s*Schema\.check\(\s*Schema\.is(?:Int|Finite)\(`;
const NUMBER = new RegExp(String.raw`\bSchema\.Number(?!\w|${ACCEPTED})`, "gu");
const NUMBER_FROM_STRING = new RegExp(
  String.raw`\bSchema\.NumberFromString(?!\w|${ACCEPTED})`,
  "gu"
);
const KEPT = /@effect-diagnostics-next-line\s+(?:\S+\s+)*schemaNumber:off/iu;

type State = "code" | "line" | "block" | "'" | '"' | "`";

/** Open template literals, and braces inside their `${…}`. */
type Nested = ("`" | "{")[];

/** From code at `here`: the next state and how many characters move to it. */
const fromCode = (
  here: string,
  pair: string,
  nested: Nested
): [State, number] => {
  if (pair === "//") {
    return ["line", 2];
  }
  if (pair === "/*") {
    return ["block", 2];
  }
  if (here === "'" || here === '"' || here === "`") {
    return [here, 1];
  }
  if (nested.length > 0 && here === "{") {
    nested.push("{");
  } else if (nested.length > 0 && here === "}") {
    return [nested.pop() === "`" ? "`" : "code", 1];
  }
  return ["code", 1];
};

/** From inside a string or a template's text. */
const fromString = (
  state: "'" | '"' | "`",
  here: string,
  pair: string,
  nested: Nested
): [State, number] => {
  if (here === "\\") {
    return [state, 2];
  }
  if (state === "`" && pair === "${") {
    nested.push("`");
    return ["code", 2];
  }
  return here === state || (here === "\n" && state !== "`")
    ? ["code", 1]
    : [state, 1];
};

const transition = (
  state: State,
  here: string,
  pair: string,
  nested: Nested
): [State, number] => {
  if (state === "code") {
    return fromCode(here, pair, nested);
  }
  if (state === "line") {
    return [here === "\n" ? "code" : "line", 1];
  }
  if (state === "block") {
    return pair === "*/" ? ["code", 2] : ["block", 1];
  }
  return fromString(state, here, pair, nested);
};

/** Where `text` is code: not a comment, not inside a string or a template's text. */
export const codeMask = (text: string): boolean[] => {
  const code: boolean[] = [];
  const nested: Nested = [];
  let state: State = "code";
  while (code.length < text.length) {
    const index = code.length;
    const [to, length] = transition(
      state,
      text[index] ?? "",
      text.slice(index, index + 2),
      nested
    );
    for (let at = 0; at < length; at += 1) {
      code.push(state === "code" && to === "code");
    }
    state = to;
  }
  return code;
};

/** A file's text after the rewrite, and how many uses changed. */
export interface Rewritten {
  readonly text: string;
  readonly changed: number;
}

/** `text` with the mechanical part fixed, and how many uses changed. */
export const rewrite = (text: string): Rewritten => {
  if (!text.includes("Schema.Number")) {
    return { changed: 0, text };
  }
  const code = codeMask(text);
  /** The line before the one `offset` is on. */
  const lineBefore = (offset: number) => {
    const start = text.lastIndexOf("\n", offset - 1);
    return start === -1
      ? ""
      : text.slice(text.lastIndexOf("\n", start - 1) + 1, start);
  };
  const kept = (offset: number) => KEPT.test(lineBefore(offset));
  let changed = 0;
  const replace =
    (to: string) =>
    (match: string, offset: number): string => {
      if (code[offset] !== true || kept(offset)) {
        return match;
      }
      changed += 1;
      return to;
    };
  // Each replacement is as long as what it replaces, so offsets hold across both passes.
  const out = text
    .replaceAll(NUMBER_FROM_STRING, replace("Schema.FiniteFromString"))
    .replaceAll(NUMBER, replace("Schema.Finite"));
  return { changed, text: out };
};

const main = () => {
  const root = path.resolve(import.meta.dirname, "..");
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  const paths = args.filter((arg) => arg !== "--check");
  // By default the workspace's packages and scripts/, which the type check covers; a vendored
  // tree outside the workspace keeps its upstream's code.
  const files = trackedTypeScript(
    root,
    paths.length > 0
      ? paths
      : ["scripts", ...pnpmPackages().map((item) => item.dir)]
  );
  let total = 0;
  for (const file of files) {
    const before = readFileSync(path.join(root, file), "utf-8");
    const { changed, text } = rewrite(before);
    if (changed > 0) {
      total += changed;
      console.log(`${file}: ${changed}`);
      if (!check) {
        writeFileSync(path.join(root, file), text);
      }
    }
  }
  if (check && total > 0) {
    console.error(
      `${total} Schema.Number use${total === 1 ? "" : "s"} to change. Fix: pnpm schema-number`
    );
    process.exit(1);
  }
  console.log(
    total === 0
      ? "No Schema.Number to change."
      : `Changed ${total}. Read the diff: a count, an index or a time in milliseconds may be Schema.Int.`
  );
};

if (import.meta.main) {
  main();
}
