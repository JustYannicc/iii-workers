// The plain-words test reads the table. Check the code that ends a sign-in uses it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

import { parse } from "@babel/parser";
import traverse from "@babel/traverse";
import type { NodePath } from "@babel/traverse";
import { test } from "vitest";

/** Follow local constants in their own scope, including a template or a conditional answer. */
const literal = (path: NodePath, seen = new Set<NodePath>()): boolean => {
  if (seen.has(path)) {
    return false;
  }
  seen.add(path);
  if (path.isConditionalExpression()) {
    return (
      literal(path.get("consequent"), seen) ||
      literal(path.get("alternate"), seen)
    );
  }
  if (path.isIdentifier()) {
    const binding = path.scope.getBinding(path.node.name);
    if (binding?.kind !== "const" || !binding.path.isVariableDeclarator()) {
      return false;
    }
    const init = binding.path.get("init");
    return init.isExpression() && literal(init, seen);
  }
  return path.isStringLiteral() || path.isTemplateLiteral();
};

const writtenElsewhere = (source: string) => {
  const lines: number[] = [];
  const check = (value: NodePath | undefined) => {
    if (value && literal(value)) {
      lines.push(value.node.loc?.start.line ?? 0);
    }
  };
  traverse(parse(source, { plugins: ["typescript"], sourceType: "module" }), {
    CallExpression(path) {
      const callee = path.get("callee");
      if (callee.isIdentifier({ name: "end" })) {
        check(path.get("arguments")[2]);
      }
      if (callee.isIdentifier({ name: "refused" })) {
        check(path.get("arguments")[0]);
      }
    },
    ObjectProperty(path) {
      const owner = path.parentPath.parentPath;
      if (
        path.get("key").isIdentifier({ name: "end" }) ||
        (owner?.isVariableDeclarator() &&
          owner.get("id").isIdentifier({ name: "NOT_KEPT" }))
      ) {
        check(path.get("value"));
      }
    },
  });
  return lines;
};

test("a literal passed through a const is detected", () => {
  assert.deepEqual(
    writtenElsewhere('const said = "unexpected"; end(id, sign, said);'),
    [1]
  );
  assert.deepEqual(
    writtenElsewhere("const said = ENDS.ended(); refused(said);"),
    []
  );
});

test("no sign-in end is written anywhere but sign-in-words.ts", () => {
  for (const file of readdirSync("src", {
    recursive: true,
    withFileTypes: true,
  })) {
    if (
      file.isFile() &&
      file.name.endsWith(".ts") &&
      file.name !== "sign-in-words.ts"
    ) {
      const path = `${file.parentPath}/${file.name}`;
      assert.deepEqual(writtenElsewhere(readFileSync(path, "utf-8")), [], path);
    }
  }
});
