// A source file as a syntax tree, for checks that look for an import or a call in it.
// Each file is parsed alone by @babel/parser (TypeScript; JSX for .tsx and .jsx), so a comment, a
// string, a regex or JSX text is never code, and a unicode-escaped identifier is the name it spells.
//
// What it leaves to a rule:
// - Names are read as written, not resolved: `const f = requirePersonApproval; f(x)` calls `f`, a
//   shadowed `require` still loads, and `fn.call(…)` calls `call`.
// - An import whose specifier is not a literal (`import(\`x/${y}\`)`, `require(name)`) is an entry
//   with `dynamic: true` and no specifier: what it loads cannot be read, so a rule that must know
//   refuses it. `new X()`, tagged templates and `import()` are not calls.
// - A file the parser cannot read is an `UnparsedError`, returned by `parseFile` and thrown by the
//   others. Errors the parser recovers from (a redeclared name, say) do not fail a file.
//
// What iii-effect's own shapes mean (handlers, `defineFunction` ids) is in source-tree-defs.ts.

import { parse } from "@babel/parser";
import type { ParserPlugin } from "@babel/parser";
import { traverseFast } from "@babel/types";
import type { File, Node } from "@babel/types";

/** A span of the source, as indexes into its text. */
export interface Range {
  readonly start: number;
  readonly end: number;
}

/** A span and the line it starts on. */
export interface Place extends Range {
  readonly line: number;
}

/** Anything with a place in the source, as every node has. */
type Located = Readonly<Pick<Node, "start" | "end">>;

/** A file the parser could not read: a finding, never a pass. */
export class UnparsedError extends Error {
  override readonly name = "UnparsedError";
  readonly path: string;
  readonly line: number;
  constructor(path: string, line: number, reason: string) {
    super(`${path}:${line}: does not parse: ${reason}`);
    this.path = path;
    this.line = line;
  }
}

/** A module the file loads; `dynamic` when its specifier is not a literal. */
export type Import = Place &
  (
    | {
        readonly dynamic: false;
        readonly specifier: string;
        readonly typeOnly: boolean;
      }
    | { readonly dynamic: true }
  );

/**
 * A call: `callee` is its last name (`""` when it has none), `path` its whole member chain when
 * static (`["iii", "call"]`, else `[]`), `firstArg` the first argument's name when it is one.
 */
export interface Call extends Place {
  readonly callee: string;
  readonly path: readonly string[];
  readonly args: readonly Node[];
  readonly firstArg?: string | undefined;
}

const byStart = (a: Located, b: Located) => (a.start ?? 0) - (b.start ?? 0);

export const isFunction = (node: Node) =>
  /^(?:Arrow)?Function(?:Expression|Declaration)$|Method$/u.test(node.type);

/**
 * The node and every node under it, ordered by where each starts; with `intoFunctions: false`,
 * not what functions under it hold (the node itself is always walked).
 */
export const nodesWithin = (
  root: Node,
  { intoFunctions = true }: { readonly intoFunctions?: boolean } = {}
): Node[] => {
  const found: Node[] = [];
  traverseFast(root, (node) => {
    found.push(node);
    return !intoFunctions && node !== root && isFunction(node)
      ? traverseFast.skip
      : undefined;
  });
  return found.toSorted(byStart);
};

/** A file's syntax tree, or why it has none. */
export type Parsed = File | UnparsedError;

const parsed = new Map<string, { text: string; result: Parsed }>();

// TypeScript, with what Babel still asks to be told about: the import phases (`import defer * as x`
// and `import.defer(…)`, `import source x` and `import.source(…)`), decorators and `accessor` fields.
const SYNTAX: ParserPlugin[] = [
  "typescript",
  "deferredImportEvaluation",
  "sourcePhaseImports",
  "decorators",
  "decoratorAutoAccessors",
];

/** Parses the file, once per path and text. */
export const parseFile = (path: string, text: string): Parsed => {
  const cached = parsed.get(path);
  if (cached?.text === text) {
    return cached.result;
  }
  let result: Parsed;
  try {
    result = parse(text, {
      // Comments stay out of the tree, so no walk can find code in one.
      attachComment: false,
      errorRecovery: true,
      plugins: /\.[jt]sx$/u.test(path) ? [...SYNTAX, "jsx"] : SYNTAX,
      sourceFilename: path,
      sourceType: "module",
    });
  } catch (error) {
    // Babel's message ends in where it stopped: "Unexpected token (1:13)".
    const reason = error instanceof Error ? error.message : String(error);
    const at = /\((?<line>\d+):\d+\)$/u.exec(reason)?.groups?.line;
    result = new UnparsedError(path, Number(at ?? 0), reason);
  }
  parsed.set(path, { result, text });
  return result;
};

/** The file's syntax tree; throws its `UnparsedError` when it has none. */
export const treeOf = (text: string, path: string): File => {
  const result = parseFile(path, text);
  if (result instanceof UnparsedError) {
    throw result;
  }
  return result;
};

/** Where the node is. */
export const placeOf = (node: Node): Place => ({
  end: node.end ?? 0,
  line: node.loc?.start.line ?? 0,
  start: node.start ?? 0,
});

/** The node with type assertions, `!` and `(0, x)` taken off. */
export const bare = (node: Node): Node => {
  if (node.type === "SequenceExpression") {
    return bare(node.expressions.at(-1) ?? node);
  }
  return node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSNonNullExpression" ||
    node.type === "TSTypeAssertion"
    ? bare(node.expression)
    : node;
};

/** A string literal's value, or a template literal's without `${}`. */
export const stringOf = (node: Node | null | undefined): string | undefined => {
  if (node?.type === "StringLiteral") {
    return node.value;
  }
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
};

/** An identifier's name. */
export const nameOf = (node: Node | null | undefined): string | undefined => {
  const b = node ? bare(node) : undefined;
  return b?.type === "Identifier" ? b.name : undefined;
};

const propertyName = (node: Node, computed: boolean): string | undefined => {
  if (!computed && node.type === "Identifier") {
    return node.name;
  }
  if (node.type === "PrivateName") {
    return `#${node.id.name}`;
  }
  return computed ? stringOf(node) : undefined;
};

/** The names of a member chain rooted in an identifier or `this`: `a.b.c` is `["a","b","c"]`. */
export const pathOf = (node: Node | null | undefined): string[] | undefined => {
  const b = node ? bare(node) : undefined;
  if (b?.type === "Identifier") {
    return [b.name];
  }
  if (b?.type === "ThisExpression") {
    return ["this"];
  }
  if (
    b?.type === "MemberExpression" ||
    b?.type === "OptionalMemberExpression"
  ) {
    const name = propertyName(b.property, b.computed);
    const object = pathOf(b.object);
    return name === undefined || object === undefined
      ? undefined
      : [...object, name];
  }
  return undefined;
};

const isCall = (node: Node) =>
  node.type === "CallExpression" || node.type === "OptionalCallExpression";

const lastName = (callee: Node): string => {
  const b = bare(callee);
  if (b.type === "MemberExpression" || b.type === "OptionalMemberExpression") {
    return propertyName(b.property, b.computed) ?? "";
  }
  return nameOf(b) ?? "";
};

/** Whether `node` lies inside `range`. */
export const within = (range: Range, node: Located): boolean =>
  // A node without a position is within nothing: every comparison with NaN is false.
  range.start <= (node.start ?? Number.NaN) &&
  (node.end ?? Number.NaN) <= range.end;

const loads = (
  node: Node,
  source: Node | null | undefined,
  typeOnly: boolean
): Import => {
  const specifier = stringOf(source);
  return specifier === undefined
    ? { ...placeOf(node), dynamic: true }
    : { ...placeOf(node), dynamic: false, specifier, typeOnly };
};

const importOf = (node: Node): Import | undefined => {
  if (
    node.type === "ImportDeclaration" ||
    node.type === "ExportNamedDeclaration" ||
    node.type === "ExportAllDeclaration"
  ) {
    const kind =
      node.type === "ImportDeclaration" ? node.importKind : node.exportKind;
    const typeOnly = kind === "type" || kind === "typeof";
    return node.source ? loads(node, node.source, typeOnly) : undefined;
  }
  if (node.type === "ImportExpression" || node.type === "TSImportType") {
    return loads(node, node.source, node.type === "TSImportType");
  }
  if (node.type === "TSExternalModuleReference") {
    return loads(node, node.expression, false);
  }
  const required =
    node.type === "CallExpression" &&
    node.callee.type === "Identifier" &&
    node.callee.name === "require";
  const [only, ...more] = required ? node.arguments : [];
  return required
    ? loads(node, more.length === 0 ? only : undefined, false)
    : undefined;
};

/** Every module the file imports, re-exports, `import()`s or `require`s, in source order. */
export const importsOf = (text: string, path: string): Import[] =>
  nodesWithin(treeOf(text, path).program).flatMap(
    (node) => importOf(node) ?? []
  );

/** The call, when the node is one. */
export const callOf = (node: Node): Call | undefined => {
  const b = bare(node);
  if (b.type !== "CallExpression" && b.type !== "OptionalCallExpression") {
    return undefined;
  }
  const { arguments: args, callee } = b;
  const path = pathOf(callee) ?? [];
  const firstArg = args[0] ? nameOf(args[0]) : undefined;
  return { ...placeOf(b), args, callee: lastName(callee), firstArg, path };
};

/** Every call under the node, its own included, in order of where each starts. */
export const callsWithin = (node: Node): Call[] =>
  nodesWithin(node).flatMap((each) =>
    isCall(each) ? (callOf(each) ?? []) : []
  );

/** Every call in the file's code, in order of where each starts. */
export const callsIn = (text: string, path: string): Call[] =>
  callsWithin(treeOf(text, path).program);
