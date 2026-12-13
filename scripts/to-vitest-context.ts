// The parts of to-vitest-transform.ts that read what node:test names: the import, the test calls
// and their contexts and options, and top-level code that runs between tests. Each says what it
// cannot rewrite through `run.flag`, which to-vitest.ts prints for a person to finish.
import traverse from "@babel/traverse";
import type { NodePath } from "@babel/traverse";
import type * as T from "@babel/types";

/** One text replacement, by index into the source. */
export interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** What a pass over one file shares. */
export interface Run {
  readonly source: string;
  readonly edits: Edit[];
  /** The `await`s taken out, so a function holding only those has none left. */
  readonly removed: Set<T.Node>;
  /** The local names of node:test's `test` and `it`. */
  readonly testNames: Set<string>;
  /** Functions that register tests, so a top-level call of one is a test. */
  readonly registering: Set<string>;
  readonly flag: (node: T.Node, what: string) => void;
}

// node:test's names, as Vitest calls them.
const RENAMED = new Map([
  ["after", "afterAll"],
  ["before", "beforeAll"],
]);
const SAME = new Set([
  "afterEach",
  "beforeEach",
  "describe",
  "it",
  "suite",
  "test",
  "TestContext",
]);
// What a node:test context offers that Vitest's has under another name or not at all.
const CONTEXT_BY_HAND = new Map([
  ["afterEach", "no per-test hooks on Vitest's context"],
  ["before", "no per-test hooks on Vitest's context"],
  ["beforeEach", "no per-test hooks on Vitest's context"],
  ["diagnostic", "context.diagnostic(…) is `await context.annotate(…)`"],
  ["fullName", "the name is context.task.fullName"],
  ["mock", "node:test's mocks are vi.spyOn and vi.useFakeTimers"],
  ["name", "the name is context.task.name"],
  ["plan", "Vitest has no plan; expect.assertions(n)"],
  ["runOnly", "Vitest has no runOnly"],
  ["skip", "context.skip(…) ends the test where node:test's went on"],
  ["test", "a subtest: Vitest has none, make it a test of its own"],
  ["todo", "context.todo has no Vitest form"],
]);
const OPTIONS_BY_HAND = new Set([
  "concurrency",
  "only",
  "plan",
  "skip",
  "todo",
]);

const importedName = (specifier: T.ImportDeclaration["specifiers"][number]) => {
  if (specifier.type === "ImportDefaultSpecifier") {
    return "test";
  }
  if (specifier.type === "ImportNamespaceSpecifier") {
    return "*";
  }
  return specifier.imported.type === "Identifier"
    ? specifier.imported.name
    : specifier.imported.value;
};

const rewriteSpecifier = (
  run: Run,
  program: NodePath<T.Program>,
  specifier: T.ImportDeclaration["specifiers"][number]
): string => {
  const local = specifier.local.name;
  const imported = importedName(specifier);
  const type =
    specifier.type === "ImportSpecifier" && specifier.importKind === "type"
      ? "type "
      : "";
  const name = RENAMED.get(imported) ?? (SAME.has(imported) ? imported : "");
  if (name === "") {
    run.flag(
      specifier,
      imported === "mock"
        ? "node:test's mock is Vitest's vi"
        : `node:test's ${imported} has no Vitest form here`
    );
    return `${type}${local}`;
  }
  if (name === "test" || name === "it") {
    run.testNames.add(local);
  } else if (name !== "TestContext") {
    // A hook or a suite at the top level is not code that runs between tests.
    run.registering.add(local);
  }
  if (local !== imported || name === imported) {
    return local === name ? `${type}${name}` : `${type}${name} as ${local}`;
  }
  // Renamed with the import: `after(` becomes `afterAll(`.
  for (const reference of program.scope.getBinding(local)?.referencePaths ??
    []) {
    run.edits.push({
      end: reference.node.end ?? 0,
      start: reference.node.start ?? 0,
      text: name,
    });
  }
  return `${type}${name}`;
};

export const rewriteImport = (run: Run, program: NodePath<T.Program>) => {
  for (const statement of program.get("body")) {
    if (
      !statement.isImportDeclaration() ||
      statement.node.source.value !== "node:test"
    ) {
      continue;
    }
    const parts = statement.node.specifiers.map((specifier) =>
      rewriteSpecifier(run, program, specifier)
    );
    const typeOnly = statement.node.importKind === "type" ? "type " : "";
    run.edits.push({
      end: statement.node.end ?? 0,
      start: statement.node.start ?? 0,
      text: `import ${typeOnly}{ ${parts.join(", ")} } from "vitest";`,
    });
  }
};

const visitPattern = (run: Run, pattern: T.ObjectPattern) => {
  for (const property of pattern.properties) {
    if (
      property.type === "ObjectProperty" &&
      property.key.type === "Identifier" &&
      (CONTEXT_BY_HAND.has(property.key.name) || property.key.name === "after")
    ) {
      run.flag(property, `context.${property.key.name}, destructured`);
    }
  }
};

// A context's members: `after` renamed, the rest flagged.
const visitContext = (run: Run, owner: NodePath, param: T.Node | undefined) => {
  if (param?.type === "ObjectPattern") {
    visitPattern(run, param);
    return;
  }
  if (param?.type !== "Identifier") {
    return;
  }
  for (const reference of owner.scope.getBinding(param.name)?.referencePaths ??
    []) {
    const parent = reference.parentPath;
    if (
      !parent?.isMemberExpression() ||
      parent.node.object !== reference.node ||
      parent.node.property.type !== "Identifier"
    ) {
      continue;
    }
    const member = parent.node.property.name;
    if (member === "after") {
      run.edits.push({
        end: parent.node.property.end ?? 0,
        start: parent.node.property.start ?? 0,
        text: "onTestFinished",
      });
    }
    const why = CONTEXT_BY_HAND.get(member);
    if (why !== undefined) {
      run.flag(parent.node, why);
    }
  }
};

const visitOptions = (run: Run, args: T.CallExpression["arguments"]) => {
  for (const arg of args) {
    if (arg.type !== "ObjectExpression") {
      continue;
    }
    for (const property of arg.properties) {
      if (
        property.type === "ObjectProperty" &&
        property.key.type === "Identifier" &&
        OPTIONS_BY_HAND.has(property.key.name)
      ) {
        run.flag(property, `the option ${property.key.name}: Vitest's differs`);
      }
    }
  }
};

const testCall = (
  reference: NodePath
): NodePath<T.CallExpression> | undefined => {
  let call = reference.parentPath;
  if (call?.isMemberExpression() && call.node.object === reference.node) {
    call = call.parentPath;
  }
  return call?.isCallExpression() ? call : undefined;
};

const visitTest = (run: Run, call: NodePath<T.CallExpression>) => {
  const args = call.get("arguments");
  const last = args.at(-1);
  if (
    last?.isArrowFunctionExpression() === true ||
    last?.isFunctionExpression() === true
  ) {
    visitContext(run, last, last.node.params[0]);
  } else if (args.length < 2) {
    run.flag(call.node, "a test with no function");
  }
  visitOptions(run, call.node.arguments);
};

/** Every `await test(…)`, each test's context and options read on the way. */
export const awaitedTests = (
  run: Run,
  program: NodePath<T.Program>
): NodePath<T.AwaitExpression>[] => {
  const awaited: NodePath<T.AwaitExpression>[] = [];
  for (const name of run.testNames) {
    for (const reference of program.scope.getBinding(name)?.referencePaths ??
      []) {
      const call = testCall(reference);
      if (call === undefined) {
        continue;
      }
      visitTest(run, call);
      if (call.parentPath.isAwaitExpression()) {
        awaited.push(call.parentPath);
      }
    }
  }
  return awaited;
};

const typedAsContext = (path: NodePath<T.Identifier>) => {
  const annotation = path.node.typeAnnotation;
  return (
    annotation?.type === "TSTypeAnnotation" &&
    annotation.typeAnnotation.type === "TSTypeReference" &&
    annotation.typeAnnotation.typeName.type === "Identifier" &&
    annotation.typeAnnotation.typeName.name === "TestContext"
  );
};

/** Parameters typed as the context, in helpers a test hands its context to. */
export const contextParams = (run: Run, program: NodePath<T.Program>) => {
  program.traverse({
    Identifier(path) {
      if (typedAsContext(path) && path.parentPath.isFunction()) {
        visitContext(run, path.parentPath, path.node);
      }
    },
  });
};

/** Whether a top-level statement registers a test: calls test, or a function that does. */
const registers = (
  run: Run,
  program: NodePath<T.Program>,
  node: T.Node
): boolean => {
  let found = false;
  traverse(
    node,
    {
      Function(path) {
        path.skip();
      },
      Identifier(path) {
        if (
          run.testNames.has(path.node.name) ||
          run.registering.has(path.node.name)
        ) {
          found = true;
          path.stop();
        }
      },
    },
    program.scope,
    undefined,
    program
  );
  return found;
};

const holdsAwait = (program: NodePath<T.Program>, node: T.Node): boolean => {
  let found = false;
  traverse(
    node,
    {
      AwaitExpression(path) {
        found = true;
        path.stop();
      },
      Function(path) {
        path.skip();
      },
    },
    program.scope,
    undefined,
    program
  );
  return found;
};

// What runs, rather than declares: a statement that is not a declaration, or a declaration that
// waits on something.
const acts = (program: NodePath<T.Program>, statement: T.Statement) => {
  if (statement.type === "VariableDeclaration") {
    return holdsAwait(program, statement);
  }
  return !(
    statement.type === "ImportDeclaration" ||
    statement.type === "FunctionDeclaration" ||
    statement.type === "ClassDeclaration" ||
    statement.type === "ExportNamedDeclaration" ||
    statement.type.startsWith("TS")
  );
};

/**
 * Top-level code after the first test that does something: Vitest runs every top-level statement
 * while it collects the tests, so it now runs before each of them.
 */
export const laterTopLevel = (run: Run, program: NodePath<T.Program>) => {
  let tested = false;
  for (const statement of program.node.body) {
    if (!acts(program, statement) && statement.type !== "ExpressionStatement") {
      continue;
    }
    if (
      registers(run, program, statement) ||
      (statement.type === "ExpressionStatement" &&
        run.removed.has(statement.expression))
    ) {
      tested = true;
    } else if (tested && acts(program, statement)) {
      run.flag(
        statement,
        "top-level code after a test: Vitest runs it before every test"
      );
    }
  }
};
