// The leak scan reads a TypeScript file's literals, comments and unquoted keys, iii's YAML
// values and keys separately, and everything else as written.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "@babel/parser";
import { traverseFast } from "@babel/types";
import type { Node } from "@babel/types";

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

/** A module name is code. Still read any text inside a dynamic import's substitutions. */
const moduleSource = (node: Node) => {
  // Imports (including import() and type imports) and re-exports use the source field.
  if ("source" in node) {
    return node.source;
  }
  if (node.type === "TSExternalModuleReference") {
    return node.expression;
  }
  return node.type === "CallExpression" &&
    node.callee.type === "Identifier" &&
    node.callee.name === "require" &&
    node.arguments.length === 1
    ? node.arguments[0]
    : undefined;
};

/** A key in an object or its type. Quoted keys are already read as strings. */
const keyOf = (node: Node) =>
  (node.type === "ObjectProperty" ||
    node.type === "ObjectMethod" ||
    node.type === "TSPropertySignature" ||
    node.type === "TSMethodSignature" ||
    node.type === "ClassProperty" ||
    node.type === "ImportAttribute") &&
  (node.type === "ImportAttribute" || !node.computed) &&
  node.key.type === "Identifier"
    ? node.key.name
    : undefined;

const treeOf = (source: string, where: string) => {
  try {
    return parse(source, {
      attachComment: false,
      plugins: ["typescript"],
      sourceFilename: where,
      sourceType: "module",
    });
  } catch (error) {
    throw new SyntaxError(`${where} does not parse`, { cause: error });
  }
};

/** Read the source spelling, escapes included. A substitution leaves a space in its template
 * and the walk reads any literals inside it in their own right. */
const readSource = (source: string, where = "source") => {
  const tree = treeOf(source, where);
  const raw = ({ start, end }: Pick<Node, "start" | "end">) =>
    source.slice(start ?? 0, end ?? undefined);
  const notes = (tree.comments ?? []).map(raw);
  const modules = new Set<Node>();
  const strings: string[] = [];
  const regexes: string[] = [];
  const names: string[] = [];
  traverseFast(tree.program, (node) => {
    const specifier = moduleSource(node);
    if (
      specifier?.type === "StringLiteral" ||
      specifier?.type === "TemplateLiteral"
    ) {
      modules.add(specifier);
    }
    if (modules.has(node)) {
      return;
    }
    if (node.type === "StringLiteral" || node.type === "DirectiveLiteral") {
      strings.push(raw(node).slice(1, -1));
    } else if (
      node.type === "TemplateLiteral" ||
      node.type === "TSTemplateLiteralType"
    ) {
      strings.push(node.quasis.map(raw).join(" "));
    } else if (node.type === "RegExpLiteral") {
      regexes.push(...patternTexts(node.pattern));
    } else {
      const key = keyOf(node);
      if (key !== undefined) {
        names.push(key);
      }
    }
  });
  return { names, notes, regexes, strings };
};

export const literals = (source: string): string[] =>
  readSource(source).strings;
export const patterns = (source: string): string[] =>
  readSource(source).regexes;
export const keys = (source: string): string[] => readSource(source).names;
export const comments = (source: string): string[] => readSource(source).notes;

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

const fileTexts = (url: URL, where: string): Text[] => {
  const source = readFileSync(url, "utf-8");
  if (!where.endsWith(".ts")) {
    return [{ text: source, where }];
  }
  const { names, notes, regexes, strings } = readSource(source, where);
  return [
    ...strings.map((text) => ({ text, where })),
    ...regexes.map((text) => ({ text, where })),
    ...notes.map((text) => ({ comment: true as const, text, where })),
    ...names.map((text) => ({ key: true as const, text, where })),
  ];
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
