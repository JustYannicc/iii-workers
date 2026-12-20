// Check the written page convention. Do not expand component bodies or follow re-exports.
import path from "node:path";

import traverse from "@babel/traverse";
import type {
  File,
  ImportDeclaration,
  JSXElement,
  Statement,
  Identifier,
  StringLiteral,
} from "@babel/types";

import { parseFile, UnparsedError } from "./source-tree.ts";

const PAGE_CONVENTION =
  'Use exactly one <PageMain><PageScroll>…</PageScroll></PageMain> with only whitespace beside PageScroll. Omit spread props and the children, className and style attributes on both tags. Import both by name in this file.\nimport { PageMain } from "@iii-dev/console-ui";\nimport { PageScroll } from "iii-effect-ui/react";';

const pageTags = new Map([
  ["PageMain", "@iii-dev/console-ui"],
  ["PageScroll", "iii-effect-ui/react"],
]);

const pageImports = (declaration: ImportDeclaration) => {
  for (const spec of declaration.specifiers) {
    const local = spec.local.name;
    const imported =
      spec.type === "ImportSpecifier" ? spec.imported : undefined;
    const name =
      imported?.type === "Identifier" ? imported.name : imported?.value;
    if (!pageTags.has(local) && !pageTags.has(name ?? "")) {
      continue;
    }
    if (
      spec.type !== "ImportSpecifier" ||
      name !== local ||
      spec.importKind === "type" ||
      declaration.importKind === "type" ||
      declaration.source.value !== pageTags.get(local)
    ) {
      return false;
    }
  }
  return true;
};

const forbiddenProps = new Set(["children", "className", "style"]);
const literalPane = (element: JSXElement) => {
  const children = element.children.filter(
    (child) => child.type !== "JSXText" || !/^[ \t\r\n]*$/u.test(child.value)
  );
  const [only] = children;
  return (
    children.length === 1 &&
    only?.type === "JSXElement" &&
    only.openingElement.name.type === "JSXIdentifier" &&
    only.openingElement.name.name === "PageScroll"
  );
};

const namedTag = (name: Identifier | StringLiteral) =>
  pageTags.has(name.type === "Identifier" ? name.name : name.value);

const reexportsTag = (statement: Statement) => {
  if (
    statement.type !== "ExportNamedDeclaration" &&
    statement.type !== "ExportAllDeclaration"
  ) {
    return false;
  }
  const source = statement.source?.value;
  const star =
    source === "@iii-dev/console-ui" || source === "iii-effect-ui/react";
  if (statement.type === "ExportAllDeclaration") {
    return star;
  }
  return statement.specifiers.some((spec) => {
    if (spec.type !== "ExportSpecifier") {
      return star || namedTag(spec.exported);
    }
    const { local, exported } = spec;
    return namedTag(local) || namedTag(exported);
  });
};

const invalidTag = (node: JSXElement) =>
  node.openingElement.attributes.some(
    (attr) =>
      attr.type === "JSXSpreadAttribute" ||
      (attr.name.type === "JSXIdentifier" && forbiddenProps.has(attr.name.name))
  );

const inspect = (tree: File) => {
  let count = 0;
  const rendered = new Set<string>();
  let invalid = tree.program.body.some((statement) =>
    statement.type === "ImportDeclaration"
      ? !pageImports(statement)
      : reexportsTag(statement)
  );
  traverse(tree, {
    JSXElement(at) {
      const tag = at.get("openingElement").get("name");
      if (tag.isJSXMemberExpression()) {
        const { property, object } = tag.node;
        if (
          pageTags.has(property.name) ||
          (object.type === "JSXIdentifier" && pageTags.has(object.name))
        ) {
          invalid = true;
        }
        return;
      }
      if (!tag.isJSXIdentifier()) {
        return;
      }
      const { name } = tag.node;
      rendered.add(name);
      const source = pageTags.get(name);
      if (source === undefined) {
        return;
      }
      if (name === "PageMain") {
        count += 1;
        if (!literalPane(at.node)) {
          invalid = true;
        }
      }
      if (!tag.referencesImport(source, name) || invalidTag(at.node)) {
        invalid = true;
      }
    },
  });
  return { count, invalid, rendered };
};

// Registration lives in ui/page.tsx. It can render the pane here or import the view it renders.
const viewFiles = (
  entry: string,
  tree: File,
  rendered: ReadonlySet<string>
) => {
  const allowed = new Set([entry]);
  for (const statement of tree.program.body) {
    if (
      statement.type === "ImportDeclaration" &&
      statement.source.value.startsWith(".") &&
      statement.specifiers.some((spec) => rendered.has(spec.local.name))
    ) {
      allowed.add(path.join(path.dirname(entry), statement.source.value));
    }
  }
  return allowed;
};

interface Source {
  readonly path: string;
  readonly text: string;
}

const applyExceptions = (
  failed: Set<string>,
  exceptions: ReadonlyMap<string, string>
) => {
  const problems: string[] = [];
  for (const [file, reason] of exceptions) {
    if (!reason.trim()) {
      problems.push(`${file}: the page exception needs a reason`);
    } else if (!failed.delete(file)) {
      problems.push(`${file}: stale page exception, remove it`);
    }
  }
  return problems;
};

export const checkPage = (
  files: readonly Source[],
  entry = files[0]?.path ?? "page.tsx",
  exceptions: ReadonlyMap<string, string> = new Map()
) => {
  const failed = new Set<string>();
  const problems: string[] = [];
  const panes: string[] = [];
  let views: ReadonlySet<string> | undefined;
  for (const file of files) {
    const tree = parseFile(file.path, file.text);
    if (tree instanceof UnparsedError) {
      problems.push(tree.message);
      continue;
    }
    let scan;
    try {
      scan = inspect(tree);
    } catch (error) {
      if (!(error instanceof RangeError)) {
        throw error;
      }
      problems.push(`${file.path}: cannot check JSX: ${error.message}`);
      continue;
    }
    const { count, invalid, rendered } = scan;
    if (file.path === entry) {
      views = viewFiles(entry, tree, rendered);
    }
    if (invalid || count > 1) {
      failed.add(file.path);
    }
    if (count > 0) {
      panes.push(file.path);
    }
  }
  if (!files.some((file) => file.path === entry)) {
    problems.push(`${entry}: missing page entry. ${PAGE_CONVENTION}`);
  } else if (views && (panes.length !== 1 || !views.has(panes[0] ?? ""))) {
    failed.add(entry);
  }
  problems.push(...applyExceptions(failed, exceptions));
  return [
    ...problems,
    ...[...failed].map((file) => `${file}: ${PAGE_CONVENTION}`),
  ];
};
