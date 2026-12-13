// One file from node:test to Vitest, as text in and text out: what scripts/to-vitest.ts does to
// each file that imports node:test. A file with no such import comes back as it was, so a second
// run changes nothing.
// - The import moves to "vitest", `after` and `before` becoming `afterAll` and `beforeAll`.
// - `await test(` loses its `await` (Vitest's `test` registers and returns nothing); a function
//   left with no `await` loses its `async`, and so on up through the helpers that awaited it. An
//   `await Promise.all(xs.map(async (x) => { … }))` left with no `await` becomes a `for … of`.
// - A `no-await-in-loop` disable above an `await test(` goes with the `await`.
// - A test context's `after(` becomes `onTestFinished(`.
// What it cannot decide alone comes back in `manual`, one line each, for a person to finish:
// to-vitest-context.ts lists those shapes.
import { parse } from "@babel/parser";
import traverse from "@babel/traverse";
import type { NodePath } from "@babel/traverse";
import type * as T from "@babel/types";

import {
  awaitedTests,
  contextParams,
  laterTopLevel,
  rewriteImport,
} from "./to-vitest-context.ts";
import type { Run } from "./to-vitest-context.ts";

export interface Result {
  readonly text: string;
  /** What a person has to finish, as `<line>: <what>`. */
  readonly manual: readonly string[];
}

type Fn = NodePath<
  T.ArrowFunctionExpression | T.FunctionDeclaration | T.FunctionExpression
>;

const LOOP_DISABLE =
  /^\s*\/\/\s*(?:oxlint|eslint)-disable-next-line\s+no-await-in-loop(?:\s+--.*)?$/u;
const PROMISE_TYPE = /^Promise<(?<inner>[\s\S]*)>$/u;
const ASYNC = /^async\s+/u;

const isFunction = (path: NodePath): path is Fn =>
  path.isArrowFunctionExpression() ||
  path.isFunctionDeclaration() ||
  path.isFunctionExpression();

const enclosingFunction = (path: NodePath): Fn | undefined => {
  const found = path.findParent((parent) => isFunction(parent));
  return found !== null && isFunction(found) ? found : undefined;
};

const applyEdits = (source: string, run: Run) => {
  let text = source;
  let floor = Number.POSITIVE_INFINITY;
  for (const edit of run.edits.toSorted((a, b) => b.start - a.start)) {
    if (edit.end > floor) {
      throw new Error(`overlapping edits at ${edit.start}`);
    }
    text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
    floor = edit.start;
  }
  return text;
};

const programOf = (tree: T.File): NodePath<T.Program> | undefined => {
  let program: NodePath<T.Program> | undefined;
  traverse(tree, {
    Program(found) {
      program = found;
      found.stop();
    },
  });
  return program;
};

const removeLoopDisables = (run: Run, awaited: NodePath<T.AwaitExpression>) => {
  const statement = awaited.parentPath;
  if (!statement.isExpressionStatement()) {
    return;
  }
  for (const comment of statement.node.leadingComments ?? []) {
    const lineStart = run.source.lastIndexOf("\n", comment.start ?? 0) + 1;
    const lineEnd = run.source.indexOf("\n", comment.end ?? 0);
    if (LOOP_DISABLE.test(run.source.slice(lineStart, lineEnd))) {
      run.edits.push({ end: lineEnd + 1, start: lineStart, text: "" });
    }
  }
};

const dropAwait = (
  run: Run,
  queue: Fn[],
  awaited: NodePath<T.AwaitExpression>
) => {
  run.removed.add(awaited.node);
  run.edits.push({
    end: awaited.node.argument.start ?? 0,
    start: awaited.node.start ?? 0,
    text: "",
  });
  removeLoopDisables(run, awaited);
  const fn = enclosingFunction(awaited);
  if (fn !== undefined) {
    queue.push(fn);
  }
};

const stillAwaits = (run: Run, fn: Fn) => {
  let found = false;
  fn.traverse({
    AwaitExpression(path) {
      if (!run.removed.has(path.node)) {
        found = true;
        path.stop();
      }
    },
    ForOfStatement(path) {
      if (path.node.await) {
        found = true;
        path.stop();
      }
    },
    Function(path) {
      path.skip();
    },
  });
  return found;
};

const nameOf = (fn: Fn): string | undefined => {
  if (fn.isFunctionDeclaration()) {
    return fn.node.id?.name;
  }
  const parent = fn.parentPath;
  if (parent.isVariableDeclarator() && parent.node.id.type === "Identifier") {
    return parent.node.id.name;
  }
  return undefined;
};

const textOf = (run: Run, node: T.Node) =>
  run.source.slice(node.start ?? 0, node.end ?? 0);

/** The loop variable for `xs.map((x) => …)`: one parameter, no type written on a pattern. */
const loopBinding = (run: Run, fn: Fn): string | undefined => {
  const [param, ...rest] = fn.node.params;
  if (param === undefined || rest.length > 0) {
    return undefined;
  }
  if (param.type === "Identifier") {
    return param.name;
  }
  if (param.type === "ObjectPattern" && param.typeAnnotation === undefined) {
    return textOf(run, param);
  }
  return undefined;
};

/** The awaited `Promise.all(xs.map(fn))` statement around fn, when that is what it is. */
const mappedStatement = (run: Run, fn: Fn) => {
  const map = fn.parentPath;
  const all = map.parentPath;
  const awaited = all?.parentPath;
  const statement = awaited?.parentPath;
  if (
    !map.isCallExpression() ||
    map.node.callee.type !== "MemberExpression" ||
    textOf(run, map.node.callee.property) !== "map" ||
    map.node.arguments.length !== 1 ||
    !all?.isCallExpression() ||
    textOf(run, all.node.callee) !== "Promise.all" ||
    !awaited?.isAwaitExpression() ||
    !statement?.isExpressionStatement()
  ) {
    return null;
  }
  return { awaited, list: map.node.callee.object, statement };
};

// `await Promise.all(xs.map((x) => { … }))` as a statement becomes `for (const x of xs) { … }`.
const returnsOwn = (fn: Fn) => {
  let found = false;
  fn.traverse({
    Function(path) {
      path.skip();
    },
    ReturnStatement(path) {
      found = true;
      path.stop();
    },
  });
  return found;
};

const loopOverMap = (run: Run, queue: Fn[], fn: Fn): boolean => {
  if (returnsOwn(fn)) {
    // In a loop, its `return` would leave the function around it, and skip what follows.
    return false;
  }
  const found = mappedStatement(run, fn);
  const binding = loopBinding(run, fn);
  const { body } = fn.node;
  if (
    found === null ||
    binding === undefined ||
    body.type !== "BlockStatement"
  ) {
    return false;
  }
  // The edits inside the body stay; what is around it is replaced.
  run.edits.push(
    {
      end: body.start ?? 0,
      start: found.statement.node.start ?? 0,
      text: `for (const ${binding} of ${textOf(run, found.list)}) `,
    },
    {
      end: found.statement.node.end ?? 0,
      start: body.end ?? 0,
      text: "",
    }
  );
  run.removed.add(found.awaited.node);
  const outer = enclosingFunction(found.statement);
  if (outer !== undefined) {
    queue.push(outer);
  }
  return true;
};

const dropAsync = (run: Run, fn: Fn): boolean => {
  const start = fn.node.start ?? 0;
  const keyword = ASYNC.exec(run.source.slice(start));
  if (keyword === null) {
    run.flag(fn.node, "a function that registers tests stays async");
    return false;
  }
  run.edits.push({ end: start + keyword[0].length, start, text: "" });
  const returns = fn.node.returnType;
  if (returns?.type === "TSTypeAnnotation") {
    const inner = PROMISE_TYPE.exec(textOf(run, returns.typeAnnotation))?.groups
      ?.inner;
    if (inner !== undefined) {
      run.edits.push({
        end: returns.typeAnnotation.end ?? 0,
        start: returns.typeAnnotation.start ?? 0,
        text: inner,
      });
    }
  }
  return true;
};

const dropAwaitsOfCalls = (run: Run, queue: Fn[], fn: Fn, named: string) => {
  run.registering.add(named);
  for (const reference of fn.parentPath.scope.getBinding(named)
    ?.referencePaths ?? []) {
    const call = reference.parentPath;
    if (!call?.isCallExpression() || call.node.callee !== reference.node) {
      run.flag(
        reference.node,
        `${named} no longer returns a promise; check this use`
      );
      continue;
    }
    const awaited = call.parentPath;
    if (awaited.isAwaitExpression()) {
      dropAwait(run, queue, awaited);
    }
  }
};

// A function left with no `await` loses its `async`, and its callers their `await`, until none
// is left to change.
const settle = (run: Run, queue: Fn[]) => {
  const seen = new Set<T.Node>();
  for (let fn = queue.pop(); fn !== undefined; fn = queue.pop()) {
    if (seen.has(fn.node) || !fn.node.async || stillAwaits(run, fn)) {
      continue;
    }
    seen.add(fn.node);
    const named = nameOf(fn);
    if (named === undefined && loopOverMap(run, queue, fn)) {
      continue;
    }
    if (!dropAsync(run, fn)) {
      continue;
    }
    if (named === undefined) {
      run.flag(
        fn.node,
        "a callback that registers tests is no longer async; check its caller"
      );
    } else {
      dropAwaitsOfCalls(run, queue, fn, named);
    }
  }
};

const lineOf = (source: string, index: number) =>
  source.slice(0, index).split("\n").length;

export const toVitest = (source: string, file: string): Result => {
  if (!source.includes('"node:test"')) {
    return { manual: [], text: source };
  }
  const tree = parse(source, {
    plugins: file.endsWith("x") ? ["typescript", "jsx"] : ["typescript"],
    sourceType: "module",
  });
  const program = programOf(tree);
  if (program === undefined) {
    return { manual: [], text: source };
  }
  const manual: string[] = [];
  const run: Run = {
    edits: [],
    flag: (node, what) => {
      manual.push(`${lineOf(source, node.start ?? 0)}: ${what}`);
    },
    registering: new Set(),
    removed: new Set(),
    source,
    testNames: new Set(),
  };
  const queue: Fn[] = [];
  rewriteImport(run, program);
  for (const awaited of awaitedTests(run, program)) {
    dropAwait(run, queue, awaited);
  }
  contextParams(run, program);
  settle(run, queue);
  laterTopLevel(run, program);
  return { manual, text: applyEdits(source, run) };
};
