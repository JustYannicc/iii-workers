// Two rules about the path templates a worker hands connect (`{name}`, `{name*}`, `{+name}`, which
// connect fills in: workers/connect/src/path-template.ts). Pure, so they are tested without a
// worker on disk; check-worker.ts reads the workers.
//
// 1. No template puts two placeholders side by side (`{a}{b}`, `{a}{b*}`, `{a}{+b}`). A param is one
//    encoded segment, so a literal part handed over as the second param (`{task}{suffix}` with
//    suffix "/close") goes out as `%2Fclose`, and an empty one is refused. The check reads every
//    string, template literal and `+` of them in `src/` whose text, once the worker's own constants
//    are put in, starts with `/`: a constant is a top-level `const` of the worker (in its file or
//    imported from another of its files) holding a string, a template, a `+` of those or a choice
//    between them. A placeholder right after something read from a `path` property counts as side
//    by side too, since that is a template the worker made elsewhere (`${task(id).path}{suffix}`),
//    unless it is a raw path (`{+name}`), whose prefix may come from anywhere. What else a template
//    is made of at run time is not seen; the stand-in of `connect/testing` refuses the same
//    templates, so a test sending one fails.
// 2. A worker that depends on connect and has such a path with a placeholder, outside a request it
//    hands web-sessions (request-paths.ts finds those), has a test that asserts a path connect's
//    stand-in recorded: its `tests/` import `connect/testing` (in any file, a shared helper
//    included) and hold an `assert` call whose arguments name `sent` and either `wentTo` or
//    `.path` (`assert.deepEqual(sent.map(wentTo), [...])`). It judges the tests' text, not what
//    they cover.
import type { Node, TemplateLiteral } from "@babel/types";

import { closing } from "./expression.ts";
import { siteRequests } from "./request-paths.ts";
import { nodesWithin, parseFile, UnparsedError } from "./source-tree.ts";
import type { SourceFile } from "./trace-payloads.ts";

const NAME = String.raw`\{\+?[A-Za-z_]\w*\*?\}`;
const PLACEHOLDER = new RegExp(NAME, "u");
/** Something read at run time; a `path` read from elsewhere is PATH_READ. */
const UNKNOWN = "\u0000";
const PATH_READ = "\u0001";
// A raw path (`{+name}`) after a path made elsewhere is the raw passthrough's own shape.
const SIDE_BY_SIDE = new RegExp(
  `${NAME}${NAME}|${PATH_READ}\\{(?!\\+)[A-Za-z_]\\w*\\*?\\}`,
  "u"
);
/** How many texts one literal may stand for, choices multiplied. */
const MOST_TEXTS = 32;
const MOST_DEPTH = 12;

interface Unit {
  readonly path: string;
  readonly consts: ReadonlyMap<string, Node>;
  readonly imports: ReadonlyMap<string, { from: string; name: string }>;
}

const relativeTo = (from: string, specifier: string): string => {
  const parts = from.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "..") {
      parts.pop();
    } else if (part !== ".") {
      parts.push(part);
    }
  }
  return parts.join("/");
};

const unitOf = (file: SourceFile, program: Node): Unit => {
  const consts = new Map<string, Node>();
  const imports = new Map<string, { from: string; name: string }>();
  const body = program.type === "File" ? program.program.body : [];
  for (const statement of body) {
    const declaration =
      statement.type === "ExportNamedDeclaration"
        ? statement.declaration
        : statement;
    if (declaration?.type === "VariableDeclaration") {
      for (const each of declaration.declarations) {
        if (each.id.type === "Identifier" && each.init) {
          consts.set(each.id.name, each.init);
        }
      }
    }
    if (
      statement.type === "ImportDeclaration" &&
      statement.source.value.startsWith(".")
    ) {
      const from = relativeTo(file.path, statement.source.value);
      for (const specifier of statement.specifiers) {
        if (specifier.type === "ImportSpecifier") {
          const { imported } = specifier;
          imports.set(specifier.local.name, {
            from,
            name:
              imported.type === "Identifier" ? imported.name : imported.value,
          });
        }
      }
    }
  }
  return { consts, imports, path: file.path };
};

/** Every pairing of the texts, as many as MOST_TEXTS. */
const joined = (parts: readonly (readonly string[])[]): string[] => {
  let sofar = [""];
  for (const part of parts) {
    sofar = sofar
      .flatMap((left) => part.map((right) => left + right))
      .slice(0, MOST_TEXTS);
  }
  return sofar;
};

class Texts {
  readonly #units: ReadonlyMap<string, Unit>;

  constructor(units: ReadonlyMap<string, Unit>) {
    this.#units = units;
  }

  /** The texts a name stands for, through the worker's constants and imports. */
  name(unit: Unit, name: string, depth: number): string[] {
    const local = unit.consts.get(name);
    if (local !== undefined) {
      return this.of(unit, local, depth + 1);
    }
    const imported = unit.imports.get(name);
    const other =
      imported === undefined
        ? undefined
        : (this.#units.get(imported.from) ??
          this.#units.get(`${imported.from}.ts`));
    if (imported !== undefined && other !== undefined) {
      return this.name(other, imported.name, depth + 1);
    }
    return [UNKNOWN];
  }

  /** The texts a template can be, each expression in it read as `of` reads it. */
  template(unit: Unit, node: TemplateLiteral, depth: number): string[] {
    const parts: string[][] = [];
    for (const [index, quasi] of node.quasis.entries()) {
      parts.push([quasi.value.cooked ?? quasi.value.raw]);
      const expression = node.expressions[index];
      if (expression !== undefined) {
        parts.push(this.of(unit, expression, depth + 1));
      }
    }
    return joined(parts);
  }

  /** The texts an expression can be, what is read at run time marked. */
  of(unit: Unit, node: Node, depth = 0): string[] {
    if (depth > MOST_DEPTH) {
      return [UNKNOWN];
    }
    if (node.type === "StringLiteral") {
      return [node.value];
    }
    if (node.type === "TemplateLiteral") {
      return this.template(unit, node, depth);
    }
    if (node.type === "Identifier") {
      return this.name(unit, node.name, depth);
    }
    if (node.type === "ConditionalExpression") {
      return [
        ...this.of(unit, node.consequent, depth + 1),
        ...this.of(unit, node.alternate, depth + 1),
      ];
    }
    if (node.type === "BinaryExpression") {
      return node.operator === "+"
        ? joined([
            this.of(unit, node.left, depth + 1),
            this.of(unit, node.right, depth + 1),
          ])
        : [UNKNOWN];
    }
    if (
      node.type === "ParenthesizedExpression" ||
      node.type === "TSAsExpression" ||
      node.type === "TSSatisfiesExpression"
    ) {
      return this.of(unit, node.expression, depth + 1);
    }
    if (
      node.type === "MemberExpression" ||
      node.type === "OptionalMemberExpression"
    ) {
      const { property } = node;
      const key = property.type === "Identifier" ? property.name : "";
      return [!node.computed && key === "path" ? PATH_READ : UNKNOWN];
    }
    return [UNKNOWN];
  }
}

/** Each path-like literal of the worker's source: where it is and the texts it can be. */
const pathTexts = (files: readonly SourceFile[]) => {
  const trees = files.flatMap((file) => {
    const tree = parseFile(file.path, file.text);
    return tree instanceof UnparsedError ? [] : [{ file, tree }];
  });
  const units = new Map(
    trees.map(({ file, tree }) => [file.path, unitOf(file, tree)])
  );
  const texts = new Texts(units);
  return trees.flatMap(({ file, tree }) => {
    const unit = units.get(file.path);
    if (unit === undefined) {
      return [];
    }
    return nodesWithin(tree)
      .filter(
        (node) =>
          node.type === "StringLiteral" ||
          node.type === "TemplateLiteral" ||
          (node.type === "BinaryExpression" && node.operator === "+")
      )
      .map((node) => ({
        end: node.end ?? 0,
        line: node.loc?.start.line ?? 0,
        path: file.path,
        start: node.start ?? 0,
        texts: texts
          .of(unit, node)
          .filter((text) => text.startsWith("/") || text.startsWith(PATH_READ)),
      }))
      .filter((found) => found.texts.length > 0);
  });
};

const shown = (text: string) =>
  text
    .replaceAll(PATH_READ, "<a path made elsewhere>")
    .replaceAll(UNKNOWN, "<…>");

/** Each path template that puts two placeholders side by side, as `file:line: …`. */
export const sideBySide = (files: readonly SourceFile[]): string[] => {
  const found = new Map<string, string>();
  for (const { line, path, texts } of pathTexts(files)) {
    const text = texts.find((each) => SIDE_BY_SIDE.test(each));
    const at = `src/${path.replace(/^src\//u, "")}:${line}`;
    if (text !== undefined && !found.has(at)) {
      found.set(
        at,
        `${at}: the path template ${shown(text)} puts two placeholders side by side, so the second param's literal part goes out encoded as part of one segment (a "/close" as %2Fclose) and an empty one is refused. Fix: put the literal part in the template (/tasks/{task}/close), with a template per variant, never in a param`
      );
    }
  }
  return [...found.values()];
};

/**
 * Whether the worker hands connect a path template with a placeholder: one written anywhere in its
 * source but inside a request it hands web-sessions, which has stand-ins of its own.
 */
export const hasTemplatedPath = (files: readonly SourceFile[]): boolean => {
  const toSites = siteRequests(files);
  return pathTexts(files).some(
    ({ end, path, start, texts }) =>
      !toSites.some(
        (site) => site.file === path && site.start <= start && end <= site.end
      ) && texts.some((text) => text.startsWith("/") && PLACEHOLDER.test(text))
  );
};

const STAND_IN = /from\s+["']connect\/testing["']/u;

/** Whether the tests use connect's stand-in (in any of their files) and one asserts a path it recorded. */
export const assertsSentPath = (tests: readonly SourceFile[]): boolean =>
  tests.some((file) => STAND_IN.test(file.text)) &&
  tests.some((file) => {
    for (const match of file.text.matchAll(/\bassert(?:\.\w+)?\s*\(/gu)) {
      const open = match.index + match[0].length - 1;
      const close = closing(file.text, open);
      const args = file.text.slice(open, close === -1 ? undefined : close);
      if (/\bsent\b/u.test(args) && /\bwentTo\b|\.path\b/u.test(args)) {
        return true;
      }
    }
    return false;
  });

/** What the two rules find in a worker: its `src/` files, its `tests/` files, whether it depends on connect. */
export const pathTemplateProblems = (
  sources: readonly SourceFile[],
  tests: readonly SourceFile[],
  usesConnect: boolean
): string[] => [
  ...sideBySide(sources),
  ...(usesConnect && hasTemplatedPath(sources) && !assertsSentPath(tests)
    ? [
        "sends connect a templated path but no test asserts a path connect's stand-in recorded. Fix: add tests/request-paths.test.ts asserting `sent.map(wentTo)` (`connect/testing`) for each function whose path is a template, as workers/firecrawl/tests/request-paths.test.ts does",
      ]
    : []),
];
