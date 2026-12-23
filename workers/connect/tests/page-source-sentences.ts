// Every piece of text the page's own sources can draw, read from them: the text between JSX tags,
// and every string and template literal that is not code (an import, a class name, an id, a
// function's id, a path, an object's key, a type). A template's `${…}` reads as the name on a row,
// "Cloudflare DNS", since that is what most of them hold. What the page draws is written in its
// sources, so reading them here reads a sentence added to any file with no list to keep.
import { readdirSync, readFileSync } from "node:fs";

import { parse } from "@babel/parser";
import type { Node } from "@babel/types";

import { NAME } from "./sentence-rule.ts";

/** JSX attributes that hold code, never words. */
const CODE_ATTRIBUTES = new Set([
  "autoComplete",
  "className",
  "data-slot",
  "href",
  "htmlFor",
  "id",
  "inputMode",
  "key",
  "method",
  "rel",
  "role",
  "size",
  "target",
  "type",
  "variant",
]);

/** Text that is code: lowercase words joined without a space, an id, a path, a class list. */
const CODE_LIKE = /^[a-z0-9_.:/#@*?=&%[\]()<>{}!|^$+-]*$/u;

/** Text with nothing to read: no letter. */
const NO_LETTER = /^[^A-Za-z]*$/u;

/** Parents whose literals are code: modules, types. */
const CODE_PARENTS = new Set([
  "ExportAllDeclaration",
  "ExportNamedDeclaration",
  "ImportDeclaration",
  "ImportExpression",
  "TSExternalModuleReference",
  "TSImportType",
  "TSLiteralType",
]);

/** Whether a literal under `parent` (and `grandparent`) is code rather than words. */
const isCode = (
  node: Node,
  parent: Node | undefined,
  grandparent: Node | undefined
): boolean => {
  if (parent === undefined) {
    return false;
  }
  if (CODE_PARENTS.has(parent.type)) {
    return true;
  }
  if (
    parent.type === "ObjectProperty" ||
    parent.type === "ObjectMethod" ||
    parent.type === "TSPropertySignature"
  ) {
    return parent.key === node;
  }
  if (parent.type === "MemberExpression") {
    return parent.property === node;
  }
  if (parent.type === "JSXAttribute") {
    return (
      parent.name.type === "JSXIdentifier" &&
      CODE_ATTRIBUTES.has(parent.name.name)
    );
  }
  // `className={`…`}`: the attribute the expression is the value of.
  return (
    parent.type === "JSXExpressionContainer" &&
    grandparent !== undefined &&
    isCode(parent, grandparent, undefined)
  );
};

/** One piece of text the page can draw, and where it is written. */
export interface SourceText {
  readonly at: string;
  readonly text: string;
}

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  typeof value.type === "string";

/** A node's children, in the order they are written. */
const childrenOf = (node: Node): readonly Node[] =>
  Object.entries(node).flatMap(([key, value]): Node[] => {
    if (
      key === "loc" ||
      key === "leadingComments" ||
      key === "trailingComments" ||
      key === "innerComments"
    ) {
      return [];
    }
    if (Array.isArray(value)) {
      return value.filter(isNode);
    }
    return isNode(value) ? [value] : [];
  });

const textOf = (node: Node): string | undefined => {
  if (node.type === "JSXText" || node.type === "StringLiteral") {
    return node.value;
  }
  return node.type === "TemplateLiteral"
    ? node.quasis
        .map((quasi) => quasi.value.cooked ?? quasi.value.raw)
        .join(NAME)
    : undefined;
};

const textsOf = (file: string, source: string): readonly SourceText[] => {
  const tree = parse(source, {
    plugins: ["typescript", "jsx"],
    sourceType: "module",
  });
  const found: SourceText[] = [];
  const visit = (
    node: Node,
    parent: Node | undefined,
    grandparent: Node | undefined
  ) => {
    const raw = textOf(node);
    if (raw !== undefined) {
      const text = raw.replaceAll(/\s+/gu, " ").trim();
      if (
        !(
          NO_LETTER.test(text) ||
          CODE_LIKE.test(text) ||
          isCode(node, parent, grandparent)
        )
      ) {
        found.push({ at: `${file}:${node.loc?.start.line ?? 0}`, text });
      }
    }
    // A template's parts are read whole above, never one by one.
    if (node.type !== "TemplateLiteral") {
      for (const child of childrenOf(node)) {
        visit(child, node, parent);
      }
      return;
    }
    for (const expression of node.expressions) {
      visit(expression, node, parent);
    }
  };
  visit(tree.program, undefined, undefined);
  return found;
};

/** Every piece of text in the page's sources (ui/src), file by file, but the files left out. */
export const pageSourceTexts = (
  leftOut: ReadonlySet<string> = new Set()
): readonly SourceText[] => {
  const folder = new URL("../ui/src/", import.meta.url);
  return readdirSync(folder, { encoding: "utf-8", recursive: true })
    .filter(
      (file) =>
        (file.endsWith(".ts") || file.endsWith(".tsx")) && !leftOut.has(file)
    )
    .toSorted()
    .flatMap((file) =>
      textsOf(file, readFileSync(new URL(file, folder), "utf-8"))
    );
};
