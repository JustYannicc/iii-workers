// The comments that turn lint rules off in a file, as lint-since.ts compares them: found by a real
// parser (Babel's, a dependency of the root already), so text in a string, a template or JSX is
// never one and a comment in any of its forms always is. oxlint honours more than its own
// spelling, and the reading here is wider still, so nothing it honours is missed:
// - `oxlint-` and `eslint-` alike, `disable`, `disable-next-line` and `disable-line` (and `enable`,
//   which ends a range), in any case, after any whitespace (a CR, a tab, a no-break space) and any
//   `*`, `!` or `/` at the start of the comment;
// - its rules split at commas and whitespace, the reason cut at the first `--`, and none at all
//   meaning every rule;
// - a rule by its name alone: oxlint matches `whatever/no-test-doubles` and a bare
//   `no-test-doubles` to `landmines/no-test-doubles`; the check keeps explicit prefixes so it can
//   distinguish plugins with a rule of the same name.
// A file the parser cannot read is read as text, every `…lint-disable` in it taken as a comment.
// Each disable also says, per rule, what it covers: the text of the code it turns the rule off for,
// with every whitespace character taken out, as a SHA-256. A next-line disable covers the next
// line; a line disable its own line, less the comment; a range the text from the comment to the
// first enable after it of that rule or of every rule (one naming other rules ends no range of
// every rule), or to the end of the file. lint-since.ts compares them, so moving a disable onto
// other code is a new disable, while reformatting what it covers is not.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { parse } from "@babel/parser";
import type { ParserPlugin } from "@babel/parser";
import { Schema } from "effect";

import { ADOPTABLE } from "./lint-counts-core.ts";

export type Scope = "file" | "line" | "next-line";

export interface Directive {
  readonly kind: "disable" | "enable";
  readonly scope: Scope;
  /** Rule names as written; `*` for a comment that names none (every rule). */
  readonly rules: readonly string[];
  /** The line the comment starts on, from 1. */
  readonly line: number;
  /** Where the comment starts and ends in the text, as offsets. */
  readonly start: number;
  readonly end: number;
  /** Per rule, a SHA-256 of what a disable covers, whitespace taken out; empty for an enable. */
  readonly covers: readonly string[];
}

/** Where a comment is: the line it starts on, and its offsets. */
interface At {
  readonly line: number;
  readonly start: number;
  readonly end: number;
}

/** The files oxlint lints, by name; a parser reads the first group, text the rest. */
export const LINTED = /\.(?:[cm]?[jt]s|[jt]sx|vue|svelte|astro)$/iu;
const PLUGINS: readonly [RegExp, ParserPlugin[]][] = [
  [/\.[cm]?ts$/iu, ["typescript"]],
  [/\.tsx$/iu, ["typescript", "jsx"]],
  [/\.(?:[cm]?js|jsx)$/iu, ["jsx"]],
];

const SCOPES = new Map<string, Scope>([
  ["-line", "line"],
  ["-next-line", "next-line"],
]);

const DIRECTIVE =
  /^[\s*!/]*(?:ox|es)lint-(?<kind>disable|enable)(?<scope>-next-line|-line)?(?<rest>[\s\S]*)$/iu;

/** The directive a comment's text (without its `//` or `/* … *\/`) is, or nothing. */
export const directiveOf = (
  comment: string,
  { end, line, start }: At
): Directive | undefined => {
  const groups = DIRECTIVE.exec(comment)?.groups;
  if (groups === undefined) {
    return undefined;
  }
  const [named = ""] = (groups.rest ?? "").split("--");
  const rules = named
    .split(/[\s,]+/u)
    .filter((token) => token !== "")
    .filter((name) => name !== "");
  return {
    covers: [],
    end,
    kind: (groups.kind ?? "").toLowerCase() === "enable" ? "enable" : "disable",
    line,
    rules: rules.length === 0 ? ["*"] : rules,
    scope: SCOPES.get((groups.scope ?? "").toLowerCase()) ?? "file",
    start,
  };
};

const BREAK = /\r\n|[\n\r\u2028\u2029]/gu;

const lineAt = (text: string, offset: number): number =>
  text.slice(0, offset).split(/\r\n|[\n\r\u2028\u2029]/u).length;

/** Every `…lint-enable`/`-disable` in `text`, read as if each began a comment. */
const asText = (text: string): Directive[] =>
  [
    ...text.matchAll(/(?:ox|es)lint-(?:disable|enable)[^\n\r\u2028\u2029]*/giu),
  ].flatMap(
    (match) =>
      directiveOf(match[0], {
        end: match.index + match[0].length,
        line: lineAt(text, match.index),
        start: match.index,
      }) ?? []
  );

const commentsOf = (
  name: string,
  text: string
): ({ readonly value: string } & At)[] | undefined => {
  const plugins = PLUGINS.find(([extension]) => extension.test(name))?.[1];
  if (plugins === undefined) {
    return undefined;
  }
  try {
    return (
      parse(text, {
        allowAwaitOutsideFunction: true,
        allowImportExportEverywhere: true,
        allowReturnOutsideFunction: true,
        allowUndeclaredExports: true,
        errorRecovery: true,
        plugins,
        sourceType: /\.cjs$/iu.test(name) ? "script" : "unambiguous",
      }).comments ?? []
    ).map((comment) => ({
      end: comment.end ?? 0,
      line: comment.loc?.start.line ?? 0,
      start: comment.start ?? 0,
      value: comment.value,
    }));
  } catch {
    return undefined;
  }
};

/** The offsets where the line holding `offset` starts and ends (before its line break). */
const lineAround = (text: string, offset: number): [number, number] => {
  let start = 0;
  for (const match of text.matchAll(BREAK)) {
    if (match.index + match[0].length > offset) {
      return [start, match.index];
    }
    start = match.index + match[0].length;
  }
  return [start, text.length];
};

const digest = (code: string): string =>
  createHash("sha256").update(code.replaceAll(/\s/gu, "")).digest("hex");

const ruleName = (rule: string) => rule.slice(rule.lastIndexOf("/") + 1);

/** The code `disable` turns `rule` off for, among `all` the directives of `text`. */
const covered = (
  text: string,
  disable: Directive,
  rule: string,
  all: readonly Directive[]
): string => {
  if (disable.scope === "next-line") {
    const [, ends] = lineAround(text, disable.end);
    const next = text.slice(ends).replace(/^(?:\r\n|[\n\r\u2028\u2029])/u, "");
    const [, nextEnds] = lineAround(next, 0);
    return next.slice(0, nextEnds);
  }
  if (disable.scope === "line") {
    const [first] = lineAround(text, disable.start);
    const [, last] = lineAround(text, disable.end);
    return `${text.slice(first, disable.start)}${text.slice(disable.end, last)}`;
  }
  const enable = all.find(
    (each) =>
      each.kind === "enable" &&
      each.scope === "file" &&
      each.start >= disable.end &&
      (each.rules.includes("*") ||
        (rule !== "*" &&
          each.rules.some((name) => ruleName(name) === ruleName(rule))))
  );
  return text.slice(disable.end, enable?.start ?? text.length);
};

/** The directives in the file `name` with this `text`. */
export const directivesIn = (name: string, text: string): Directive[] => {
  const comments = commentsOf(name, text);
  const found =
    comments === undefined
      ? asText(text)
      : comments.flatMap(({ value, ...at }) => directiveOf(value, at) ?? []);
  return found.map((directive) =>
    directive.kind === "enable"
      ? directive
      : {
          ...directive,
          covers: directive.rules.map((rule) =>
            digest(covered(text, directive, rule, found))
          ),
        }
  );
};

/** The rules a disable comment must not add: landmines' and the counted presets'. */
export const BLESSABLE = ["landmines/", ...ADOPTABLE];

const blessed = (rule: string) =>
  BLESSABLE.some((prefix) => rule.startsWith(prefix));

// What is read of oxlint.config.ts and of a plugin: the plugins it loads, and the rules each has.
const Config = Schema.Struct({
  default: Schema.Struct({
    jsPlugins: Schema.Array(
      Schema.Struct({ name: Schema.String, specifier: Schema.String })
    ),
  }),
});
const Plugin = Schema.Struct({
  default: Schema.Struct({
    rules: Schema.Record(Schema.String, Schema.Unknown),
  }),
});
const BuiltInRules = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ scope: Schema.String, value: Schema.String }))
);

/** The rule names of the plugin at `file`. */
const pluginRules = async (name: string, file: string): Promise<string[]> => {
  const loaded: unknown = await import(pathToFileURL(file).href);
  return Object.keys(
    Schema.decodeUnknownSync(Plugin)(loaded).default.rules
  ).map((rule) => `${name}/${rule}`);
};

/** The rules of every JavaScript plugin the config at `file` (from `root`) loads for them. */
const configRuleNames = async (
  root: string,
  file: string
): Promise<string[]> => {
  const at = path.join(root, file);
  const loaded: unknown = await import(pathToFileURL(at).href);
  const config = Schema.decodeUnknownSync(Config)(loaded);
  const require = createRequire(at);
  const rules = await Promise.all(
    config.default.jsPlugins
      .filter(({ name }) => blessed(`${name}/`))
      .map(
        async ({ name, specifier }) =>
          await pluginRules(
            name,
            path.isAbsolute(specifier) ? specifier : require.resolve(specifier)
          )
      )
  );
  return rules.flat();
};

/**
 * The names of every rule of landmines and the counted presets: every rule the JavaScript plugins
 * oxlint.config.ts loads for them define, those of `otherConfig` too (the merge base's config,
 * so a change that drops a plugin cannot bless its rules), and every react and jsx-a11y rule oxlint
 * has (a config can turn on no other). Fails when one of them cannot be read, rather than letting
 * its rules through.
 */
export const blessableRuleNames = async (
  root: string,
  otherConfig?: string
): Promise<Set<string>> => {
  const names = new Set(await configRuleNames(root, "oxlint.config.ts"));
  if (otherConfig !== undefined) {
    // Same basename and sibling layout as the root's config, so its imports and URL resolve alike.
    const entries = readdirSync(root);
    const directory = mkdtempSync(path.join(root, ".lint-rule-names-"));
    for (const entry of entries) {
      if (entry !== "oxlint.config.ts" && entry !== ".git") {
        symlinkSync(path.join(root, entry), path.join(directory, entry));
      }
    }
    const file = path.relative(root, path.join(directory, "oxlint.config.ts"));
    writeFileSync(path.join(root, file), otherConfig);
    try {
      for (const name of await configRuleNames(root, file)) {
        names.add(name);
      }
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  }
  const builtIn = Schema.decodeUnknownSync(BuiltInRules)(
    execFileSync(
      path.join(root, "node_modules/.bin/oxlint"),
      ["--rules", "--format", "json"],
      { encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 }
    )
  );
  for (const { scope, value } of builtIn) {
    if (blessed(`${scope.replaceAll("_", "-")}/`)) {
      names.add(`${scope.replaceAll("_", "-")}/${value}`);
    }
  }
  return names;
};
