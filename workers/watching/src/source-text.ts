// What a worker's files say to a reader, read from its folder: a TypeScript file's string literals,
// comments, regular expression literals and the object keys it writes without quotes (found by a
// small tokenizer, so a string inside a template's `${…}`, a template nested in one, and a quote in
// a comment are each read as what they are), any other file as it is, and iii's YAML files, values
// and keys apart. The leak scan (leaks.ts) reads what this gathers.
//
// The tokenizer does not read a shorthand key (`{ referer }`, the name of a variable), a method's
// name (`{ referer() {} }`) or a computed key (`{ [name]: … }`). A `/` straight after `)` is read
// as a division, so a regular expression literal there (`if (ok) /re/.test(x)`) is not read as
// one: its body is not scanned, and a quote in it opens a string.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** One text, and where it was read. */
export interface Text {
  /**
   * A comment in code: it names code on purpose, so it is read for addresses, hosts, paths and
   * credential words, not for bare identifiers.
   */
  readonly comment?: true;
  /**
   * An object's key written without quotes, or a YAML key: code or iii names it, so it is read for
   * a credential's or a request header's name only (`{ Cookie: … }`, `api_token:`).
   */
  readonly key?: true;
  readonly text: string;
  readonly where: string;
}

interface Token {
  /** Where the token starts in its source. */
  readonly index: number;
  readonly kind: "comment" | "key" | "regex" | "string";
  readonly text: string;
}

/** A quoted string from `start` (its opening quote): its text and where it ends. */
const quoted = (source: string, start: number) => {
  const quote = source[start];
  let text = "";
  let at = start + 1;
  while (at < source.length && source[at] !== quote && source[at] !== "\n") {
    if (source[at] === "\\") {
      text += source.slice(at, at + 2);
      at += 2;
    } else {
      text += source[at];
      at += 1;
    }
  }
  return { end: at + 1, text };
};

/** The characters after which a `/` starts a regular expression rather than divides. */
const BEFORE_REGEX = new Set([
  "",
  "(",
  ",",
  "=",
  ":",
  "[",
  "!",
  "&",
  "|",
  "?",
  "{",
  "}",
  ";",
  "+",
  "-",
  "*",
  "%",
  "<",
  ">",
  "~",
  "^",
]);
/** The words after which a `/` starts a regular expression. */
const REGEX_AFTER_WORD =
  /\b(?:return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await)$/u;

/** Where a regular expression literal from `start` (its opening `/`) ends, its flags included. */
const regexEnd = (source: string, start: number) => {
  let at = start + 1;
  let inClass = false;
  while (at < source.length && source[at] !== "\n") {
    const here = source[at];
    if (here === "\\") {
      at += 2;
    } else if (here === "[") {
      inClass = true;
      at += 1;
    } else if (here === "]") {
      inClass = false;
      at += 1;
    } else if (here === "/" && !inClass) {
      at += 1;
      while (at < source.length && /[a-z]/u.test(source[at] ?? "")) {
        at += 1;
      }
      return at;
    } else {
      at += 1;
    }
  }
  return at;
};

/** Whether a `/` at `at` starts a regular expression: what comes before it says so. */
const startsRegex = (source: string, start: number, at: number) => {
  const before = source.slice(start, at).trimEnd();
  return BEFORE_REGEX.has(before.at(-1) ?? "") || REGEX_AFTER_WORD.test(before);
};

/** An object's key without quotes, and the colon after it (`?:` too, never `::`). */
const KEY = /^(?<name>[A-Za-z_$][\w$]*)\s*\??:(?!:)/u;

/** Whether a key starts at `at`: a name, its colon, after the `{` or `,` that opens an entry. */
const startsKey = (source: string, at: number) =>
  !/[\w$]/u.test(source[at - 1] ?? "") &&
  KEY.test(source.slice(at, at + 200)) &&
  /[{,]$/u.test(source.slice(Math.max(0, at - 200), at).trimEnd());

/** The comment starting at `at`, a line's (`//`) or a block's, if one does. */
const commentAt = (source: string, at: number): Token | undefined => {
  const opening = source.slice(at, at + 2);
  if (opening !== "//" && opening !== "/*") {
    return undefined;
  }
  const close = opening === "//" ? "\n" : "*/";
  const end = source.indexOf(close, at + 2);
  // A line's comment stops before its newline, a block's after its `*/`; either runs to the end.
  const stop =
    end === -1 ? source.length : end + (opening === "//" ? 0 : close.length);
  return { index: at, kind: "comment", text: source.slice(at, stop) };
};

/** The tokens read from one place, and where the reading stopped. */
interface Scanned {
  readonly end: number;
  readonly tokens: Token[];
}

/**
 * The tokens of `source` from `start`. With `inSubstitution`, it stops at the `}` that closes a
 * template's `${`, and says where. A regular expression literal is one token, so the quotes,
 * backticks and `/*` in it open nothing.
 */
const tokensFrom = (
  source: string,
  start: number,
  inSubstitution: boolean
): Scanned => {
  const tokens: Token[] = [];
  let depth = 0;
  let at = start;
  while (at < source.length) {
    const here = source[at];
    const comment = commentAt(source, at);
    if (comment !== undefined) {
      tokens.push(comment);
      at += comment.text.length;
    } else if (
      here === "/" &&
      startsRegex(source, Math.max(start, at - 200), at)
    ) {
      const end = regexEnd(source, at);
      tokens.push({ index: at, kind: "regex", text: source.slice(at, end) });
      at = end;
    } else if (here === '"' || here === "'") {
      const { end, text } = quoted(source, at);
      tokens.push({ index: at, kind: "string", text });
      at = end;
    } else if (here === "`") {
      const { end, inner, text } = template(source, at);
      tokens.push({ index: at, kind: "string", text }, ...inner);
      at = end;
    } else if (inSubstitution && here === "{") {
      depth += 1;
      at += 1;
    } else if (inSubstitution && here === "}") {
      if (depth === 0) {
        return { end: at + 1, tokens };
      }
      depth -= 1;
      at += 1;
    } else if (startsKey(source, at)) {
      const name = KEY.exec(source.slice(at))?.groups?.name ?? "";
      tokens.push({ index: at, kind: "key", text: name });
      at += name.length;
    } else {
      at += 1;
    }
  }
  return { end: at, tokens };
};

/**
 * A template string from `start` (its backtick): its text with each `${…}` as a space, the tokens
 * inside its substitutions (strings and templates nested in them included), and where it ends.
 */
const template = (source: string, start: number) => {
  let text = "";
  const inner: Token[] = [];
  let at = start + 1;
  while (at < source.length && source[at] !== "`") {
    if (source[at] === "\\") {
      text += source.slice(at, at + 2);
      at += 2;
    } else if (source[at] === "$" && source[at + 1] === "{") {
      const substitution = tokensFrom(source, at + 2, true);
      inner.push(...substitution.tokens);
      text += " ";
      at = substitution.end;
    } else {
      text += source[at];
      at += 1;
    }
  }
  return { end: at + 1, inner, text };
};

/** What stands before a string that names where a module imports from: code, not text. */
const SPECIFIER = /(?:\bfrom|\bimport\s*\(?)\s*$/u;

/**
 * The string literals of a source file: quoted strings, and templates with each `${…}` left out and
 * the strings inside it read on their own; its comments, and the strings that name where it
 * imports from, skipped.
 */
export const literals = (source: string): string[] =>
  tokensFrom(source, 0, false)
    .tokens.filter(
      ({ index, kind }) =>
        kind === "string" &&
        !SPECIFIER.test(source.slice(Math.max(0, index - 16), index))
    )
    .map(({ text }) => text);

/**
 * A regular expression's source read twice, its character classes left out (they name no host):
 * with its escapes undone, for the addresses, hosts and paths in it, and with its punctuation left
 * out, for the words.
 */
export const patternTexts = (pattern: string): string[] => {
  const classless = pattern.replaceAll(/\[(?:\\.|[^\]])*\]/gu, " ");
  return [
    classless.replaceAll(/\\(?<escaped>.)/gu, "$<escaped>"),
    classless.replaceAll(/[^\w-]+/gu, " "),
  ];
};

/**
 * The regular expression literals of a source file, each read twice: with its escapes undone, for
 * the addresses, hosts and paths in it, and with its punctuation left out, for the words.
 */
export const patterns = (source: string): string[] =>
  tokensFrom(source, 0, false)
    .tokens.filter(({ kind }) => kind === "regex")
    // The body alone, between its slashes, without its flags.
    .map(({ text }) => text.replace(/^\//u, "").replace(/\/[a-z]*$/u, ""))
    .flatMap(patternTexts);

/** The keys a source file writes without quotes in its objects. */
export const keys = (source: string): string[] =>
  tokensFrom(source, 0, false)
    .tokens.filter(({ kind }) => kind === "key")
    .map(({ text }) => text);

/** The comments of a source file, the strings in it skipped. */
export const comments = (source: string): string[] =>
  tokensFrom(source, 0, false)
    .tokens.filter(({ kind }) => kind === "comment")
    .map(({ text }) => text);

/** The files under `folder`, at any depth, by their path from it. */
export const filesUnder = (folder: URL): string[] =>
  existsSync(folder)
    ? readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) =>
          path
            .relative(
              fileURLToPath(folder),
              path.join(entry.parentPath, entry.name)
            )
            .split(path.sep)
            .join("/")
        )
        .toSorted()
    : [];

/**
 * What a file holds for a reader, read where it is `where`: a TypeScript file's strings and
 * comments; any other file (a recorded page, a fixture) as it is.
 */
const fileTexts = (url: URL, where: string): Text[] => {
  const source = readFileSync(url, "utf-8");
  return where.endsWith(".ts")
    ? [
        ...literals(source).map((text) => ({ text, where })),
        ...patterns(source).map((text) => ({ text, where })),
        ...comments(source).map((text) => ({
          comment: true as const,
          text,
          where,
        })),
        ...keys(source).map((text) => ({ key: true as const, text, where })),
      ]
    : [{ text: source, where }];
};

/**
 * What every file under `folder`, at any depth, holds for a reader, each read where it is
 * `<label>/<path>`, except the paths named in `skip`: what a module's code writes, its tests send,
 * its comments say and its fixtures hold, all public.
 */
export const sourceStrings = (
  folder: URL,
  label: string,
  skip: readonly string[] = []
): Text[] =>
  filesUnder(folder)
    .map((name) => `${label}/${name}`)
    .filter((where) => !skip.includes(where))
    .flatMap((where) =>
      fileTexts(new URL(where.slice(label.length + 1), folder), where)
    );

/** A file, as a reader sees it. */
export const fileText = (url: URL, where: string): Text => ({
  text: readFileSync(url, "utf-8"),
  where,
});

/** A YAML key written without quotes at the start of a line, and its colon. */
const YAML_KEY = /^(?<indent>\s*)(?<key>[\w-]+):(?: |$)/gmu;

/**
 * A YAML file of iii's (a worker's manifest, its permissions), as a reader sees it: its values and
 * comments as text, and each line's key on its own, read as an object's key is (for a credential's
 * or a request header's name), since most keys are iii's and a key a worker adds may still be one.
 */
export const yamlText = (url: URL, where: string): Text[] => {
  const source = readFileSync(url, "utf-8");
  return [
    { text: source.replaceAll(YAML_KEY, "$<indent>"), where },
    ...[...source.matchAll(YAML_KEY)].map(({ groups }) => ({
      key: true as const,
      text: groups?.key ?? "",
      where,
    })),
  ];
};
