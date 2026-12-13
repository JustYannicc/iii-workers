// The syntax-tree helpers request-path-flow.ts reads a worker's source with: child paths, what a
// wrapper wraps, how a destructured name is reached, and which function a name calls.
import traverse from "@babel/traverse";
import type { Binding, NodePath } from "@babel/traverse";
import type { File, Node } from "@babel/types";

export const isPath = (each: NodePath | undefined): each is NodePath =>
  each !== undefined;

export const programOf = (tree: File): NodePath => {
  let program: NodePath | undefined;
  traverse(tree, {
    Program(found) {
      program = found;
      found.stop();
    },
  });
  if (program === undefined) {
    throw new Error("a parsed file has a program");
  }
  return program;
};

/** One child path, when the node has it as a single node. */
export const child = (at: NodePath, key: string): NodePath | undefined => {
  const found: unknown = at.get(key);
  return isNodePath(found) && found.node !== null ? found : undefined;
};

/** The child paths a node holds in a list. */
export const children = (at: NodePath, key: string): NodePath[] => {
  const found: unknown = at.get(key);
  return Array.isArray(found) ? found.filter(isNodePath) : [];
};

export const isNodePath = (value: unknown): value is NodePath =>
  typeof value === "object" &&
  value !== null &&
  "node" in value &&
  "scope" in value;

/** What a type assertion, `!`, parentheses or `(0, x)` wrap. */
export const unwrapped = (at: NodePath): NodePath | undefined => {
  const { node } = at;
  if (
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSNonNullExpression" ||
    node.type === "TSTypeAssertion" ||
    node.type === "ParenthesizedExpression"
  ) {
    return child(at, "expression");
  }
  // `yield* f(…)` in a generator Effect.gen runs is what `f(…)` hands back; `await` likewise.
  if (
    (node.type === "YieldExpression" && node.delegate) ||
    node.type === "AwaitExpression"
  ) {
    return child(at, "argument");
  }
  if (node.type === "SequenceExpression") {
    return children(at, "expressions").at(-1);
  }
  return undefined;
};

export const keyName = (key: Node): string | undefined => {
  if (key.type === "Identifier") {
    return key.name;
  }
  return key.type === "StringLiteral" ? key.value : undefined;
};

/** The name a member expression reads, `a.b` or `a["b"]`. */
export const memberKey = (member: NodePath): string | undefined => {
  const { node } = member;
  if (node.type !== "MemberExpression") {
    return undefined;
  }
  if (!node.computed) {
    return keyName(node.property);
  }
  return node.property.type === "StringLiteral"
    ? node.property.value
    : undefined;
};

export const isFunction = (node: Node): boolean =>
  node.type === "ArrowFunctionExpression" ||
  node.type === "FunctionExpression" ||
  node.type === "FunctionDeclaration";

/** Whether `inner` is `outer` or inside it. */
export const contains = (outer: Node, inner: Node): boolean =>
  (outer.start ?? -1) <= (inner.start ?? -2) &&
  (inner.end ?? -1) <= (outer.end ?? -2);

/**
 * How a name in a binding pattern is reached from the value it destructures (`{ a: { b } }` →
 * `a.b`), and its default; none when it is gathered by a rest element or an array.
 */
export const accessTo = (
  pattern: Node,
  identifier: Node
): { keys: string[]; fallback?: NodePath } | undefined => {
  if (pattern === identifier) {
    return { keys: [] };
  }
  if (pattern.type === "AssignmentPattern") {
    return accessTo(pattern.left, identifier);
  }
  if (pattern.type === "ObjectPattern") {
    for (const property of pattern.properties) {
      if (property.type === "ObjectProperty" && !property.computed) {
        const name = keyName(property.key);
        const inner = accessTo(property.value, identifier);
        if (name !== undefined && inner !== undefined) {
          return { keys: [name, ...inner.keys] };
        }
      }
    }
  }
  return undefined;
};

/** The binding a function is called by: its declaration's name, or the const it is assigned to. */
export const functionBinding = (fn: NodePath): Binding | undefined => {
  const { node } = fn;
  if (node.type === "FunctionDeclaration" && node.id) {
    return fn.parentPath?.scope.getBinding(node.id.name);
  }
  // A function handed to a wrapper and assigned (`const f = Effect.fn("f")(function* (…) {…})`)
  // is called by the wrapper's name.
  let parent = fn.parentPath;
  while (parent?.node.type === "CallExpression") {
    parent = parent.parentPath;
  }
  if (
    parent?.node.type === "VariableDeclarator" &&
    parent.node.id.type === "Identifier"
  ) {
    return parent.scope.getBinding(parent.node.id.name);
  }
  return undefined;
};

/** The function a binding names, when it is one the worker wrote. */
export const functionOf = (binding: Binding): NodePath | undefined => {
  const declared = binding.path;
  if (isFunction(declared.node)) {
    return declared;
  }
  if (declared.node.type !== "VariableDeclarator") {
    return undefined;
  }
  // Through wrappers such as Effect.fn: the function is the last argument of the innermost call.
  let init = child(declared, "init");
  while (init?.node.type === "CallExpression") {
    const last = children(init, "arguments").at(-1);
    init =
      last !== undefined && isFunction(last.node)
        ? last
        : child(init, "callee");
  }
  return init !== undefined && isFunction(init.node) ? init : undefined;
};

/** What a function returns: its expression body, or every `return` of its own. */
export const returnsIn = (fn: NodePath): NodePath[] => {
  const body = child(fn, "body");
  if (body === undefined) {
    return [];
  }
  if (body.node.type !== "BlockStatement") {
    return [body];
  }
  const found: NodePath[] = [];
  body.traverse({
    Function(inner) {
      inner.skip();
    },
    ReturnStatement(statement) {
      const argument = child(statement, "argument");
      if (argument !== undefined) {
        found.push(argument);
      }
    },
  });
  return found;
};
