// What iii-effect's own shapes are in a source file, read from source-tree.ts's syntax tree: each
// `implement(contract, handler)` handler and how its body begins, and each `defineFunction` id.
//
// What it leaves to a rule:
// - A handler's place is its function. A name there is the same file's top-level function or
//   `const` of that name; a helper it calls, defined elsewhere, is not within it. Nested handlers
//   are all listed by start: of those holding a node, the last is the innermost.
// - A handler's `body` is its function's top-level statements, or, when it is or returns a
//   generator given to `Effect.gen`/`Effect.fn`/`Effect.fnUntraced` (also inside `.pipe(…)`), the
//   generator's. An arrow with an expression body has one statement: `return <expression>`. A
//   handler that is not a function (an unresolved name, a call that builds one) has no body, and
//   its `first` is the first call it holds.
// - `first` is the body's first `yield*` in a generator, else its first call, by where each
//   starts (of `x(a).pipe(f)`, `x`), never inside a function the body defines. A `yield*` of a name (`yield* EvlogLogger`)
//   has that name as callee and no `firstArg`.
// - A `defineFunction` id is read when it is a literal or a top-level `const` holding one; built,
//   spread in or interpolated, it is undefined. `exportedAs` is the name an `export const` or an
//   `export { x as y }` gives the `const` the call initializes; a default export has none.

import type { File, Node, Statement } from "@babel/types";

import {
  callOf,
  callsWithin,
  nameOf,
  nodesWithin,
  pathOf,
  placeOf,
  stringOf,
  treeOf,
} from "./source-tree.ts";
import type { Place } from "./source-tree.ts";

/** How a handler's body begins: its first `yield*` or call. */
export interface First {
  readonly kind: "yield*" | "call";
  readonly callee: string;
  readonly path: readonly string[];
  readonly firstArg?: string | undefined;
  readonly line: number;
}

/** `implement(contract, handler)`: the contract as written, the handler's node and its body. */
export interface Handler extends Place {
  readonly contract: string;
  readonly node: Node;
  readonly body: readonly Statement[];
  readonly first?: First | undefined;
}

/** A `defineFunction(…)` call: its id when it can be read, the name it is exported as. */
export interface Defined extends Place {
  readonly id?: string | undefined;
  readonly exportedAs?: string | undefined;
}

type Fn = Extract<
  Node,
  {
    type:
      | "ArrowFunctionExpression"
      | "FunctionExpression"
      | "FunctionDeclaration";
  }
>;

const asFunction = (node: Node | null | undefined): Fn | undefined =>
  node?.type === "ArrowFunctionExpression" ||
  node?.type === "FunctionExpression" ||
  node?.type === "FunctionDeclaration"
    ? node
    : undefined;

/** The generator an `Effect.gen(function* …)`-like call runs, through any `.pipe(…)`. */
const generatorOf = (node: Node | null | undefined): Fn | undefined => {
  const call = node ? callOf(node) : undefined;
  const piped = call?.callee === "pipe" && node?.type === "CallExpression";
  if (piped && node.callee.type === "MemberExpression") {
    return generatorOf(node.callee.object);
  }
  const curried =
    node?.type === "CallExpression" ? callOf(node.callee)?.callee : undefined;
  const runs = /^(?:gen|fn|fnUntraced)$/u;
  if (!(runs.test(call?.callee ?? "") || runs.test(curried ?? ""))) {
    return undefined;
  }
  return call?.args.map(asFunction).find((fn) => fn?.generator === true);
};

/** What a function returns when its body is that alone. */
const returned = (fn: Fn): Node | undefined => {
  if (fn.body.type !== "BlockStatement") {
    return fn.body;
  }
  const [only, ...more] = fn.body.body;
  return only?.type === "ReturnStatement" && more.length === 0
    ? (only.argument ?? undefined)
    : undefined;
};

/** The function whose statements are the handler's body. */
const bodyFunction = (handler: Node): Fn | undefined => {
  const fn = asFunction(handler);
  if (fn?.generator === true) {
    return fn;
  }
  return generatorOf(fn ? returned(fn) : handler) ?? fn;
};

const statementsOf = (fn: Fn): Statement[] =>
  fn.body.type === "BlockStatement"
    ? fn.body.body
    : [
        {
          argument: fn.body,
          end: fn.body.end ?? null,
          loc: fn.body.loc ?? null,
          start: fn.body.start ?? null,
          type: "ReturnStatement",
        },
      ];

const firstOf = (handler: Node, fn: Fn | undefined): First | undefined => {
  const under = nodesWithin(fn?.body ?? handler, { intoFunctions: false });
  if (fn?.generator === true) {
    const found = under.find(
      (node) => node.type === "YieldExpression" && node.delegate
    );
    const argument =
      found?.type === "YieldExpression" ? found.argument : undefined;
    if (!(found && argument)) {
      return undefined;
    }
    const call = callOf(argument);
    const named = {
      path: pathOf(argument) ?? [],
      callee: nameOf(argument) ?? "",
    };
    return { ...(call ?? named), kind: "yield*", line: placeOf(found).line };
  }
  // Of calls starting together (`x(a).pipe(f)`), the inner one, which runs first.
  const [call] = under
    .flatMap((node) => callOf(node) ?? [])
    .toSorted((a, b) => a.start - b.start || a.end - b.end);
  return call ? { ...call, kind: "call" } : undefined;
};

/** Top-level functions and `const`s holding one, by name. */
const topLevelFunctions = (file: File): Map<string, Node> => {
  const found = new Map<string, Node>();
  for (const statement of file.program.body) {
    const declared =
      "declaration" in statement && statement.declaration
        ? statement.declaration
        : statement;
    const named =
      declared.type === "VariableDeclaration"
        ? declared.declarations
        : [{ id: "id" in declared ? declared.id : undefined, init: declared }];
    for (const { id, init } of named) {
      const fn = asFunction(init);
      if (id?.type === "Identifier" && fn) {
        found.set(id.name, fn);
      }
    }
  }
  return found;
};

/** Every `implement(contract, handler)` call, ordered by where the handler starts. */
export const handlersOf = (text: string, path: string): Handler[] => {
  const file = treeOf(text, path);
  const functions = topLevelFunctions(file);
  return callsWithin(file.program)
    .flatMap(({ args: [contract, handler], callee }) => {
      if (callee !== "implement" || !contract || !handler) {
        return [];
      }
      const node = functions.get(nameOf(handler) ?? "") ?? handler;
      const fn = bodyFunction(node);
      const body = fn ? statementsOf(fn) : [];
      const name = pathOf(contract)?.join(".") ?? "";
      const first = firstOf(node, fn);
      return { ...placeOf(node), body, contract: name, first, node };
    })
    .toSorted((a, b) => a.start - b.start);
};

/** Top-level `const`s by name, and the names exported, by local name. */
const topLevelBindings = (file: File) => {
  const values = new Map<string, Node>();
  const exported = new Map<string, string>();
  for (const statement of file.program.body) {
    const isExport = statement.type === "ExportNamedDeclaration";
    const declared = isExport ? statement.declaration : statement;
    if (declared?.type === "VariableDeclaration" && declared.kind === "const") {
      for (const { id, init } of declared.declarations) {
        if (id.type === "Identifier" && init) {
          values.set(id.name, init);
          if (isExport) {
            exported.set(id.name, id.name);
          }
        }
      }
    }
    for (const spec of isExport && !statement.source
      ? statement.specifiers
      : []) {
      if (spec.type === "ExportSpecifier") {
        exported.set(
          spec.local.name,
          stringOf(spec.exported) ?? nameOf(spec.exported) ?? ""
        );
      }
    }
  }
  return { exported, values };
};

/** Every `defineFunction(…)` call, in order of where each starts. */
export const definedIds = (text: string, path: string): Defined[] => {
  const file = treeOf(text, path);
  const { exported, values } = topLevelBindings(file);
  const named = new Map([...values].map(([name, init]) => [init.start, name]));
  return callsWithin(file.program).flatMap(
    ({ args: [spec], callee, ...place }) => {
      if (callee !== "defineFunction") {
        return [];
      }
      const id =
        spec?.type === "ObjectExpression"
          ? spec.properties.findLast(
              (property) =>
                property.type === "ObjectProperty" &&
                !property.computed &&
                (nameOf(property.key) ?? stringOf(property.key)) === "id"
            )
          : undefined;
      const value = id?.type === "ObjectProperty" ? id.value : undefined;
      const constant = values.get(nameOf(value) ?? "");
      const local = named.get(place.start);
      return {
        exportedAs: exported.get(local ?? ""),
        id: stringOf(value) ?? stringOf(constant),
        ...place,
      };
    }
  );
};
