// A worker on PARAMS_PATHS sends every value in a request path through connect's `params`: it
// writes `path: "/users/me/settings/sendAs/{email}", params: { email }`, and connect fills it in and
// records the template, so a person's words in a path (an address, a calendar id, a sheet's tab, a
// file in a repository) stay off the spans and failures of a process with payloads off. A path
// built by putting a value into it (`${ME}/sendAs/${encodeURIComponent(email)}`, `"/x/" + id`)
// reaches them whole. Pure, so it is tested without a worker on disk; check-worker.ts reads the
// workers.
//
// What it reads, file by file with source-tree.ts's parser:
// - A template literal or a `+` chain is a request path when its text starts with `/`, or with a
//   constant (`ME`, `V3`: an UPPER_SNAKE name the worker defines as a string) whose value does, or
//   when it puts an encoded value in (encodeURIComponent, encodeURI, or a function of the worker's
//   that calls one), unless it starts with a scheme (`https://`): a link for a person, not a path
//   connect sends.
// - A request path may hold constants, literals, a choice between them, and a template made
//   elsewhere: a member `.path` or a name ending in `Path` (`input.path`, `eventsPath(id)`), which is
//   read where it is made. Anything else in it is a value, and fails.
// What it does not read: a path put together any other way (`[a, b].join("/")`, a helper that
// starts from a value of its own), or a value passed through a name ending in `Path`.

import type { Node } from "@babel/types";

import {
  nameOf,
  nodesWithin,
  parseFile,
  UnparsedError,
} from "./source-tree.ts";
import type { SourceFile } from "./trace-payloads.ts";

/** The workers whose request paths hold no value: each sends its values through `params`. */
export const PARAMS_PATHS: ReadonlySet<string> = new Set([
  "gitlab",
  "gmail",
  "google-calendar",
  "google-sheets",
  "sample-service",
  "trello",
]);

const CONSTANT = /^[A-Z][A-Z\d_]*$/u;
const SCHEME = /^[a-z][a-z\d+.-]*:/iu;
const MADE_ELSEWHERE = /^\w+Path$/u;
const ENCODERS = ["encodeURIComponent", "encodeURI"];

/** A node with type assertions and `!` taken off. */
const bare = (node: Node): Node =>
  node.type === "TSAsExpression" ||
  node.type === "TSSatisfiesExpression" ||
  node.type === "TSNonNullExpression"
    ? bare(node.expression)
    : node;

/** A top-level declaration: its name and what it is. */
type Declared = readonly [string, Node];

/** The top-level `const` and function declarations of a file, by name. */
const topLevel = (tree: Node): Declared[] => {
  if (tree.type !== "File") {
    return [];
  }
  return tree.program.body.flatMap((statement): Declared[] => {
    const declaration =
      statement.type === "ExportNamedDeclaration"
        ? statement.declaration
        : statement;
    if (declaration?.type === "VariableDeclaration") {
      return declaration.declarations.flatMap((each): Declared[] =>
        each.id.type === "Identifier" &&
        each.init !== null &&
        each.init !== undefined
          ? [[each.id.name, bare(each.init)]]
          : []
      );
    }
    if (
      declaration?.type === "FunctionDeclaration" &&
      declaration.id !== null &&
      declaration.id !== undefined
    ) {
      return [[declaration.id.name, declaration]];
    }
    return [];
  });
};

/** The string an expression of constants and literals spells, if it is one. */
const spelled = (
  node: Node,
  constants: ReadonlyMap<string, string>
): string | undefined => {
  if (node.type === "StringLiteral") {
    return node.value;
  }
  if (node.type === "Identifier") {
    return constants.get(node.name);
  }
  if (node.type === "TemplateLiteral") {
    let text = node.quasis[0]?.value.cooked ?? "";
    for (const [at, expression] of node.expressions.entries()) {
      const part = spelled(bare(expression), constants);
      if (part === undefined) {
        return undefined;
      }
      text += part + (node.quasis[at + 1]?.value.cooked ?? "");
    }
    return text;
  }
  return undefined;
};

/** The worker's string constants and the names of its functions that encode a value. */
const known = (declarations: readonly Declared[]) => {
  const constants = new Map<string, string>();
  const encoders = new Set(ENCODERS);
  // Round after round, since a constant may be built from one in another file.
  for (let changed = true; changed;) {
    changed = false;
    for (const [name, init] of declarations) {
      if (CONSTANT.test(name) && !constants.has(name)) {
        const value = spelled(init, constants);
        if (value !== undefined) {
          constants.set(name, value);
          changed = true;
        }
      }
      if (
        !encoders.has(name) &&
        nodesWithin(init).some(
          (node) => node.type === "Identifier" && encoders.has(node.name)
        )
      ) {
        encoders.add(name);
        changed = true;
      }
    }
  }
  return { constants, encoders };
};

/** The last name of what a call calls, or of a member or name. */
const lastName = (node: Node): string | undefined => {
  if (node.type === "CallExpression") {
    return lastName(bare(node.callee));
  }
  if (node.type === "MemberExpression" && !node.computed) {
    return nameOf(node.property);
  }
  return node.type === "Identifier" ? node.name : undefined;
};

/** Whether an expression in a request path holds no value of its own. */
const fixed = (node: Node): boolean => {
  const expression = bare(node);
  if (
    expression.type === "StringLiteral" ||
    expression.type === "NumericLiteral"
  ) {
    return true;
  }
  if (expression.type === "Identifier") {
    return (
      CONSTANT.test(expression.name) || MADE_ELSEWHERE.test(expression.name)
    );
  }
  // `input.path`, `at.path`: a template a caller made and passed on, read where it was made.
  if (expression.type === "MemberExpression") {
    const name = lastName(expression) ?? "";
    return name === "path" || MADE_ELSEWHERE.test(name);
  }
  if (expression.type === "CallExpression") {
    return MADE_ELSEWHERE.test(lastName(expression) ?? "");
  }
  if (expression.type === "TemplateLiteral") {
    return expression.expressions.every((each) => fixed(each));
  }
  return (
    expression.type === "ConditionalExpression" &&
    fixed(expression.consequent) &&
    fixed(expression.alternate)
  );
};

/** The parts of a template literal or a `+` chain, in order, or none for anything else. */
const partsOf = (node: Node): Node[] | undefined => {
  if (node.type === "TemplateLiteral" && node.expressions.length > 0) {
    return [...node.expressions];
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const flat = (each: Node): Node[] =>
      each.type === "BinaryExpression" && each.operator === "+"
        ? [...flat(each.left), ...flat(each.right)]
        : [bare(each)];
    return flat(node);
  }
  return undefined;
};

/** The text a template literal or a `+` chain starts with, a leading constant spelled out. */
const leading = (
  node: Node,
  parts: readonly Node[],
  constants: ReadonlyMap<string, string>
): string => {
  const head =
    node.type === "TemplateLiteral" ? (node.quasis[0]?.value.cooked ?? "") : "";
  if (head !== "") {
    return head;
  }
  const [first] = parts;
  return first === undefined ? "" : (spelled(bare(first), constants) ?? "");
};

const SHOWN = 80;

/** Each request path in `files` that holds a value, with the fix. */
export const requestPathProblems = (files: readonly SourceFile[]): string[] => {
  const parsed = files.map((file) => ({
    file,
    tree: parseFile(file.path, file.text),
  }));
  const unparsed = parsed.flatMap(({ tree }) =>
    tree instanceof UnparsedError ? [tree.message] : []
  );
  const trees = parsed.flatMap(({ file, tree }) =>
    tree instanceof UnparsedError ? [] : [{ file, tree }]
  );
  const { constants, encoders } = known(
    trees.flatMap(({ tree }) => topLevel(tree))
  );
  const encodes = (node: Node) =>
    nodesWithin(node).some(
      (each) =>
        each.type === "CallExpression" && encoders.has(lastName(each) ?? "")
    );
  const found = trees.flatMap(({ file, tree }) => {
    // A `+` inside a `+` chain is read with the chain.
    const inner = new Set<Node>();
    return nodesWithin(tree).flatMap((node) => {
      if (inner.has(node)) {
        return [];
      }
      const parts = partsOf(node);
      if (parts === undefined) {
        return [];
      }
      if (node.type === "BinaryExpression") {
        for (const each of nodesWithin(node)) {
          if (each !== node && each.type === "BinaryExpression") {
            inner.add(each);
          }
        }
      }
      const lead = leading(node, parts, constants);
      const isPath =
        !SCHEME.test(lead) &&
        (lead.startsWith("/") || parts.some((part) => encodes(part)));
      if (!isPath || parts.every((part) => fixed(part))) {
        return [];
      }
      const shown = file.text
        .slice(node.start ?? 0, node.end ?? 0)
        .replaceAll(/\s+/gu, " ")
        .slice(0, SHOWN);
      return [
        `${file.path}:${node.loc?.start.line ?? 0}: a request path built from a value (${shown}). Fix: put each value in params and {name} where it goes: path: "/items/{id}", params: { id } (connect encodes it and records only the template); a value of several segments, such as a file's path, is "{name*}"`,
      ];
    });
  });
  return [...unparsed, ...found];
};
