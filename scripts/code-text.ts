// A worker's source as the on-behalf checks read it: code without comments, strings emptied, the
// code inside a template's `${…}` kept; and where the worker defines a helper, and whether what a
// piece of code calls, followed through the worker's own helpers, can act. Text, not a parser:
// handler-source.ts and on-behalf.ts hold the rules that use it.
import { closing } from "./expression.ts";

export const escape = (text: string) =>
  text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, "\\$&");

/** A contract read off an import or a factory's result: `c.send` for `send`. */
export const QUALIFIED = "(?:[\\w$]+\\.)?";

/** Where the string opening at `at` closes, past its closing quote; a line break ends it too. */
const stringEnd = (code: string, at: number): number => {
  const quote = code.charAt(at);
  let end = at + 1;
  while (end < code.length && code.charAt(end) !== quote) {
    if (code.charAt(end) === "\n") {
      return end;
    }
    end += code.charAt(end) === "\\" ? 2 : 1;
  }
  return end + 1;
};

/** A template read off the code: its code-only form and where the code goes on after it. */
interface Template {
  readonly text: string;
  readonly end: number;
}

/**
 * The template opening at `at` as `` `${…}${…}` ``: its text gone, the code of each `${…}` kept
 * through `keep`, since templates nest inside a template's code.
 */
const template = (
  code: string,
  at: number,
  keep: (inner: string) => string
): Template => {
  let text = "`";
  let end = at + 1;
  while (end < code.length && code.charAt(end) !== "`") {
    if (code.charAt(end) === "\\") {
      end += 2;
    } else if (code.startsWith("${", end)) {
      const close = closing(code, end + 1);
      const inner =
        close === -1 ? code.slice(end + 2) : code.slice(end + 2, close);
      text += `\${${keep(inner)}}`;
      end = close === -1 ? code.length : close + 1;
    } else {
      end += 1;
    }
  }
  return { end: end + 1, text: `${text}\`` };
};

/** `code` with every template's text gone and its `${…}` code kept; strings passed over as they are. */
const templatesKept = (code: string): string => {
  let kept = "";
  let at = 0;
  while (at < code.length) {
    const char = code.charAt(at);
    if (char === "`") {
      const found = template(code, at, templatesKept);
      kept += found.text;
      at = found.end;
    } else if (char === '"' || char === "'") {
      const end = stringEnd(code, at);
      kept += code.slice(at, end);
      at = end;
    } else {
      kept += char;
      at += 1;
    }
  }
  return kept;
};

/** `source` without its comments, its strings as they are. */
export const commentsOut = (source: string) =>
  source
    .replaceAll(/\/\*[\s\S]*?\*\//gu, "")
    .replaceAll(/(?<![:"'`\w])\/\/[^\n]*/gu, "");

/**
 * `source` without its comments and with every string emptied, so a comment or a string naming a
 * call is not the call; a template keeps the code of its `${…}`, so a call inside one is seen.
 * Comments go first, so an apostrophe in one opens no string.
 */
export const codeOnly = (source: string) =>
  templatesKept(commentsOut(source))
    .replaceAll(/"(?:[^"\\\n]|\\.)*"/gu, '""')
    .replaceAll(/'(?:[^'\\\n]|\\.)*'/gu, "''");

/**
 * The definition of `name` at the top level of `source`, `const <name> = …` or
 * `function <name>(…`, up to the next top-level declaration or comment; undefined when the worker
 * does not define it.
 */
export const definitionOf = (
  source: string,
  name: string
): string | undefined =>
  new RegExp(
    `^(?:export )?(?:const ${escape(name)}(?::[^=\\n]+)? = |(?:async )?function\\*? ${escape(name)}\\s*[(<])[\\s\\S]*?(?=^(?:export |const |let |function |async |class |import |\\/[*/])|(?![\\s\\S]))`,
    "mu"
  ).exec(source)?.[0];

/** Words a `(` follows that call nothing. */
const KEYWORDS = new Set([
  "await",
  "case",
  "catch",
  "delete",
  "do",
  "else",
  "for",
  "function",
  "if",
  "in",
  "instanceof",
  "of",
  "return",
  "switch",
  "throw",
  "typeof",
  "void",
  "while",
  "yield",
]);

/** The plain calls in `code`, `name(`: neither a method (`.name(`) nor a constructor (`new Name(`). */
export const plainCalls = (code: string): string[] => [
  ...new Set(
    [
      ...code.matchAll(
        /(?<![\w$]|\.\s*|\bnew\s+)(?<name>[A-Za-z_$][\w$]*)\s*\(/gu
      ),
    ].flatMap(({ groups }) =>
      groups?.name === undefined || KEYWORDS.has(groups.name)
        ? []
        : [groups.name]
    )
  ),
];

/**
 * Why `code` may act, followed through the worker's own helpers: a pattern of `acting` in it or in
 * a helper it calls, or a plain call of a function the worker's `source` does not define, whose
 * body is out of sight. Undefined when none can act. Each helper is read once.
 */
export const actsThrough = (
  code: string,
  source: string,
  acting: readonly RegExp[],
  seen = new Set<string>()
): string | undefined => {
  const pattern = acting.find((each) => each.test(code));
  if (pattern !== undefined) {
    return `it matches ${pattern.source}`;
  }
  for (const name of plainCalls(code)) {
    if (!seen.has(name)) {
      seen.add(name);
      const defined = definitionOf(source, name);
      if (defined === undefined) {
        return `it calls ${name}, which the worker does not define`;
      }
      const why = actsThrough(defined, source, acting, seen);
      if (why !== undefined) {
        return `${name}: ${why}`;
      }
    }
  }
  return undefined;
};
