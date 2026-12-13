// Where a request's `path` comes from, followed through a worker's own source: whether it holds
// only what the worker wrote (literals, constants, a choice between them, a template of those) or a
// value that arrives while it runs (a function's input, anything read from elsewhere). The files
// are parsed by source-tree.ts's parser and walked with @babel/traverse's scopes, so a name is
// resolved to what it is bound to: a local const, a parameter, a top-level constant, an import of
// another file of the worker. A parameter of a named function is followed to every call of it in
// the worker, a function a factory returns to every call of the const the factory's call is
// assigned to, and a function handed to one of the worker's own to each call that one makes of
// it; a parameter of any other function passed as an argument is a value. A call of the worker's
// own function is followed into what it returns, its parameters bound to the call's arguments.
//
// What it does not read: what a function outside the worker returns (`given(…)`, a package's
// helper) has no `path` as far as it is concerned, and an import from a package is a value.
import path from "node:path";

import type { Binding, NodePath } from "@babel/traverse";
import type { Node } from "@babel/types";

import {
  accessTo,
  child,
  children,
  contains,
  functionBinding,
  functionOf,
  isFunction,
  isPath,
  keyName,
  memberKey,
  programOf,
  returnsIn,
  unwrapped,
} from "./request-path-ast.ts";
import { parseFile, UnparsedError } from "./source-tree.ts";
import type { SourceFile } from "./trace-payloads.ts";

/** Holds only what the worker wrote, or holds a value: the expression it comes from. */
export type Verdict =
  | { readonly fixed: true }
  | { readonly fixed: false; readonly at: NodePath; readonly file: string };

const FIXED: Verdict = { fixed: true };
/** A property the object does not have, as far as can be read. */
const ABSENT = "absent";
type Read = Verdict | typeof ABSENT;

/** Arguments bound to a function's parameters while what it returns is read. */
interface Env {
  readonly bound: ReadonlyMap<Binding, { arg: NodePath; env: Env }>;
}
const EMPTY: Env = { bound: new Map() };

const MOST_DEPTH = 40;

/** Calls that hand back their argument's text, or one made from it. */
const TRANSPARENT = new Set(["String", "encodeURIComponent", "encodeURI"]);
const TRANSPARENT_METHODS = new Set([
  "toString",
  "toLowerCase",
  "toUpperCase",
  "trim",
]);

interface Module {
  readonly file: string;
  readonly program: NodePath;
}

/** A worker's source, parsed once, with every import of one of its files indexed. */
export class Flow {
  readonly modules = new Map<string, Module>();
  readonly unparsed: string[] = [];
  /** `file#name` → each place another file reads that export through its import. */
  private readonly importers = new Map<string, NodePath[]>();
  private readonly stack = new Set<Node>();

  constructor(files: readonly SourceFile[]) {
    for (const source of files) {
      const tree = parseFile(source.path, source.text);
      if (tree instanceof UnparsedError) {
        this.unparsed.push(tree.message);
        continue;
      }
      this.modules.set(source.path, {
        file: source.path,
        program: programOf(tree),
      });
    }
    for (const module of this.modules.values()) {
      for (const binding of Object.values(module.program.scope.bindings)) {
        const target = this.importTarget(module.file, binding);
        if (target !== undefined) {
          const key = `${target.file}#${target.name}`;
          this.importers.set(key, [
            ...(this.importers.get(key) ?? []),
            ...binding.referencePaths,
          ]);
        }
      }
    }
  }

  /** The file and name an import of the worker's own file binds, if it is one. */
  private importTarget(
    file: string,
    binding: Binding
  ): { file: string; name: string } | undefined {
    const specifier = binding.path.node;
    const declaration = binding.path.parent;
    if (
      binding.kind !== "module" ||
      declaration?.type !== "ImportDeclaration" ||
      !declaration.source.value.startsWith(".")
    ) {
      return undefined;
    }
    const target = path.posix.normalize(
      path.posix.join(path.posix.dirname(file), declaration.source.value)
    );
    if (!this.modules.has(target)) {
      return undefined;
    }
    if (specifier.type === "ImportSpecifier") {
      const name =
        specifier.imported.type === "Identifier"
          ? specifier.imported.name
          : specifier.imported.value;
      return { file: target, name };
    }
    return undefined;
  }

  /** The top-level binding a name of a file's own resolves to, through its imports. */
  private resolve(
    file: string,
    binding: Binding
  ): { binding: Binding; file: string } | undefined {
    const target = this.importTarget(file, binding);
    if (target === undefined) {
      return binding.kind === "module" ? undefined : { binding, file };
    }
    const exported = this.modules
      .get(target.file)
      ?.program.scope.getBinding(target.name);
    return exported === undefined
      ? undefined
      : this.resolve(target.file, exported);
  }

  /** The function whose call a name is bound to, followed through the worker's imports: `defineService`. */
  madeBy(expression: NodePath, file: string): string | undefined {
    const { node } = expression;
    if (node.type !== "Identifier") {
      return undefined;
    }
    const binding = expression.scope.getBinding(node.name);
    const found =
      binding === undefined ? undefined : this.resolve(file, binding);
    const declared = found?.binding.path;
    if (declared?.node.type !== "VariableDeclarator") {
      return undefined;
    }
    const { init } = declared.node;
    return init?.type === "CallExpression" && init.callee.type === "Identifier"
      ? init.callee.name
      : undefined;
  }

  /** The package and name a name is imported as, when it comes from outside the worker. */
  static packageImport(
    expression: NodePath
  ): { source: string; name: string } | undefined {
    const { node } = expression;
    if (node.type !== "Identifier") {
      return undefined;
    }
    const binding = expression.scope.getBinding(node.name);
    const specifier = binding?.path.node;
    const declaration = binding?.path.parent;
    if (
      binding?.kind !== "module" ||
      specifier?.type !== "ImportSpecifier" ||
      declaration?.type !== "ImportDeclaration" ||
      declaration.source.value.startsWith(".")
    ) {
      return undefined;
    }
    const name =
      specifier.imported.type === "Identifier"
        ? specifier.imported.name
        : specifier.imported.value;
    return { name, source: declaration.source.value };
  }

  /** Whether the text `expression` makes holds only what the worker wrote. */
  text(expression: NodePath, file: string, env = EMPTY, depth = 0): Verdict {
    const { node } = expression;
    if (depth > MOST_DEPTH || this.stack.has(node)) {
      return depth > MOST_DEPTH ? valueAt(expression, file) : FIXED;
    }
    this.stack.add(node);
    try {
      return this.textOf(expression, file, env, depth + 1);
    } finally {
      this.stack.delete(node);
    }
  }

  private all(
    parts: readonly NodePath[],
    file: string,
    env: Env,
    depth: number
  ): Verdict {
    for (const part of parts) {
      const verdict = this.text(part, file, env, depth);
      if (!verdict.fixed) {
        return verdict;
      }
    }
    return FIXED;
  }

  private textOf(
    expression: NodePath,
    file: string,
    env: Env,
    depth: number
  ): Verdict {
    const { node } = expression;
    if (
      node.type === "StringLiteral" ||
      node.type === "NumericLiteral" ||
      node.type === "BooleanLiteral" ||
      node.type === "NullLiteral"
    ) {
      return FIXED;
    }
    const inner = unwrapped(expression);
    if (inner !== undefined) {
      return this.text(inner, file, env, depth);
    }
    if (node.type === "TemplateLiteral") {
      return this.all(children(expression, "expressions"), file, env, depth);
    }
    if (node.type === "BinaryExpression" || node.type === "LogicalExpression") {
      return this.all(
        [child(expression, "left"), child(expression, "right")].filter(isPath),
        file,
        env,
        depth
      );
    }
    if (node.type === "ConditionalExpression") {
      return this.all(
        [
          child(expression, "consequent"),
          child(expression, "alternate"),
        ].filter(isPath),
        file,
        env,
        depth
      );
    }
    if (node.type === "Identifier") {
      return named(this.textOfName(expression, file, env, depth), expression);
    }
    if (node.type === "MemberExpression") {
      const key = memberKey(expression);
      const object = child(expression, "object");
      if (object !== undefined && key === undefined) {
        const read = this.anyEntry(object, [], file, env, depth);
        return read === ABSENT ? valueAt(expression, file) : read;
      }
      if (key === undefined || object === undefined) {
        return valueAt(expression, file);
      }
      const read = this.property(object, [key], file, env, depth);
      return read === ABSENT
        ? valueAt(expression, file)
        : named(read, expression);
    }
    if (node.type === "CallExpression") {
      return this.textOfCall(expression, file, env, depth);
    }
    return valueAt(expression, file);
  }

  private textOfName(
    expression: NodePath,
    file: string,
    env: Env,
    depth: number
  ): Verdict {
    const { node } = expression;
    if (node.type !== "Identifier") {
      return valueAt(expression, file);
    }
    const binding = expression.scope.getBinding(node.name);
    if (binding === undefined) {
      return node.name === "undefined" ? FIXED : valueAt(expression, file);
    }
    const found = this.resolve(file, binding);
    if (found === undefined) {
      return valueAt(expression, file);
    }
    const read = this.bindingRead(found.binding, found.file, [], env, depth);
    return read === ABSENT ? valueAt(expression, file) : read;
  }

  /** What a binding holds, or its property at `keys` when `keys` is not empty. */
  private bindingRead(
    binding: Binding,
    file: string,
    keys: readonly string[],
    env: Env,
    depth: number
  ): Read {
    const declared = binding.path;
    if (binding.kind === "param") {
      return this.paramRead(binding, file, keys, env, depth);
    }
    if (
      (binding.kind === "const" ||
        binding.kind === "let" ||
        binding.kind === "var") &&
      binding.constantViolations.length === 0 &&
      declared.node.type === "VariableDeclarator"
    ) {
      const init = child(declared, "init");
      const id = child(declared, "id");
      if (init === undefined || id === undefined) {
        return valueAt(declared, file);
      }
      const access = accessTo(id.node, binding.identifier);
      if (access === undefined) {
        return valueAt(declared, file);
      }
      const all = [...access.keys, ...keys];
      return all.length === 0
        ? this.text(init, file, EMPTY, depth)
        : this.property(init, all, file, EMPTY, depth);
    }
    return valueAt(declared, file);
  }

  /** A parameter: the argument it is bound to, else every call of its function in the worker. */
  private paramRead(
    binding: Binding,
    file: string,
    keys: readonly string[],
    env: Env,
    depth: number
  ): Read {
    const fn = binding.scope.path;
    const params = children(fn, "params");
    const index = params.findIndex((param) =>
      contains(param.node, binding.identifier)
    );
    const param = params[index];
    if (param === undefined) {
      return valueAt(binding.path, file);
    }
    const access = accessTo(param.node, binding.identifier);
    if (access === undefined) {
      return valueAt(param, file);
    }
    const all = [...access.keys, ...keys];
    const bound = env.bound.get(binding);
    if (bound !== undefined) {
      return this.readArg(bound.arg, all, file, bound.env, depth);
    }
    const calls = this.callsOf(fn, file);
    // Called by no name in the worker (a handler, a callback): its parameters come from outside.
    if (calls === undefined || calls.length === 0) {
      return valueAt(param, file);
    }
    for (const call of calls) {
      const arg = children(call.path, "arguments")[index];
      const read =
        arg === undefined
          ? this.defaultRead(access.fallback, all, file, depth)
          : this.readArg(arg, all, call.file, EMPTY, depth);
      if (read !== ABSENT && !read.fixed) {
        return read;
      }
    }
    return FIXED;
  }

  private defaultRead(
    fallback: NodePath | undefined,
    keys: readonly string[],
    file: string,
    depth: number
  ): Read {
    if (fallback === undefined) {
      return keys.length === 0 ? FIXED : ABSENT;
    }
    return keys.length === 0
      ? this.text(fallback, file, EMPTY, depth)
      : this.property(fallback, keys, file, EMPTY, depth);
  }

  private readArg(
    arg: NodePath,
    keys: readonly string[],
    file: string,
    env: Env,
    depth: number
  ): Read {
    if (arg.node.type === "SpreadElement") {
      return valueAt(arg, file);
    }
    return keys.length === 0
      ? this.text(arg, file, env, depth)
      : this.property(arg, keys, file, env, depth);
  }

  /** Every call of a named function in the worker; none when it has no name to be called by. */
  private callsOf(
    fn: NodePath,
    file: string
  ): { path: NodePath; file: string }[] | undefined {
    const direct = functionBinding(fn);
    const names =
      direct === undefined
        ? this.madeByFactory(fn, file)
        : [{ binding: direct, file }];
    if (names === undefined) {
      return this.handedTo(fn, file) ?? this.methodCalls(fn, file);
    }
    const references = names.flatMap(({ binding, file: where }) => [
      ...binding.referencePaths.map((reference) => ({
        file: where,
        reference,
      })),
      ...exportedNames(fn, binding).flatMap((name) =>
        (this.importers.get(`${where}#${name}`) ?? []).map((reference) => ({
          file: this.fileOf(reference) ?? where,
          reference,
        }))
      ),
    ]);
    return references.flatMap(({ file: at, reference }) => {
      const parent = reference.parentPath;
      return parent?.node.type === "CallExpression" &&
        parent.node.callee === reference.node
        ? [{ file: at, path: parent }]
        : [];
    });
  }

  /**
   * Where a function handed to one of the worker's own (`chrome(who, "printers", (at) => …)`) is
   * called: each call that function makes of the parameter it is handed as.
   */
  private handedTo(
    fn: NodePath,
    file: string
  ): { path: NodePath; file: string }[] | undefined {
    const call = fn.parentPath;
    const callee = call === null ? undefined : child(call, "callee");
    if (
      call?.node.type !== "CallExpression" ||
      callee?.node.type !== "Identifier"
    ) {
      return undefined;
    }
    const index = children(call, "arguments").findIndex(
      (arg) => arg.node === fn.node
    );
    const binding = callee.scope.getBinding(callee.node.name);
    const found =
      binding === undefined ? undefined : this.resolve(file, binding);
    const receiver =
      found === undefined ? undefined : functionOf(found.binding);
    const param =
      receiver === undefined ? undefined : children(receiver, "params")[index];
    if (
      param?.node.type !== "Identifier" ||
      receiver === undefined ||
      found === undefined
    ) {
      return undefined;
    }
    const handed = receiver.scope.getBinding(param.node.name);
    return handed?.referencePaths.flatMap((reference) => {
      const parent = reference.parentPath;
      return parent?.node.type === "CallExpression" &&
        parent.node.callee === reference.node
        ? [{ file: found.file, path: parent }]
        : [];
    });
  }

  /**
   * Where a method of an object a factory returns is called (`const at = yield* siteOf(input);
   * at.send(…)`): each call of it on a const the factory's call is assigned to, and on a parameter
   * of the worker's own function that const is handed to whole.
   */
  private methodCalls(
    fn: NodePath,
    file: string
  ): { path: NodePath; file: string }[] | undefined {
    const property = fn.parentPath;
    if (
      property?.node.type !== "ObjectProperty" ||
      property.node.value !== fn.node
    ) {
      return undefined;
    }
    const method = keyName(property.node.key);
    const object = property.parentPath;
    const factory = object?.findParent((each) => isFunction(each.node));
    if (
      method === undefined ||
      object === null ||
      factory === null ||
      factory === undefined ||
      !returnsIn(factory).some((returned) => returned.node === object.node)
    ) {
      return undefined;
    }
    const holders = (this.callsOf(factory, file) ?? []).flatMap((call) => {
      let holder = call.path.parentPath;
      while (
        holder?.node.type === "YieldExpression" ||
        holder?.node.type === "AwaitExpression"
      ) {
        holder = holder.parentPath;
      }
      if (
        holder?.node.type !== "VariableDeclarator" ||
        holder.node.id.type !== "Identifier"
      ) {
        return [];
      }
      const binding = holder.scope.getBinding(holder.node.id.name);
      return binding === undefined ? [] : [{ binding, file: call.file }];
    });
    return this.methodCallsOn(holders, method, new Set());
  }

  /** The calls of `method` on what each binding holds, following it into the worker's functions. */
  private methodCallsOn(
    holders: readonly { binding: Binding; file: string }[],
    method: string,
    seen: Set<Binding>
  ): { path: NodePath; file: string }[] {
    return holders.flatMap(({ binding, file }) => {
      if (seen.has(binding)) {
        return [];
      }
      seen.add(binding);
      return binding.referencePaths.flatMap((reference) => {
        const parent = reference.parentPath;
        const grand = parent?.parentPath;
        if (
          parent?.node.type === "MemberExpression" &&
          parent.node.object === reference.node &&
          memberKey(parent) === method &&
          grand?.node.type === "CallExpression" &&
          grand.node.callee === parent.node
        ) {
          return [{ file, path: grand }];
        }
        return this.methodCallsOn(this.handedOn(reference, file), method, seen);
      });
    });
  }

  /** The parameter a reference is handed to whole, as an argument of one of the worker's functions. */
  private handedOn(
    reference: NodePath,
    file: string
  ): { binding: Binding; file: string }[] {
    const call = reference.parentPath;
    if (
      call?.node.type !== "CallExpression" ||
      call.node.callee === reference.node
    ) {
      return [];
    }
    const index = children(call, "arguments").findIndex(
      (arg) => arg.node === reference.node
    );
    const callee = child(call, "callee");
    const binding =
      callee?.node.type === "Identifier"
        ? callee.scope.getBinding(callee.node.name)
        : undefined;
    const found =
      binding === undefined ? undefined : this.resolve(file, binding);
    const receiver =
      found === undefined ? undefined : functionOf(found.binding);
    const param =
      receiver === undefined ? undefined : children(receiver, "params")[index];
    if (
      param?.node.type !== "Identifier" ||
      receiver === undefined ||
      found === undefined
    ) {
      return [];
    }
    const handed = receiver.scope.getBinding(param.node.name);
    return handed === undefined ? [] : [{ binding: handed, file: found.file }];
  }

  /**
   * The names a function a factory returns is called by: a const each call of the factory is
   * assigned to (`const readBranch = reader(Branch)` for the function `reader` returns).
   */
  private madeByFactory(
    fn: NodePath,
    file: string
  ): { binding: Binding; file: string }[] | undefined {
    const factory = fn.findParent((each) => isFunction(each.node));
    if (
      factory === undefined ||
      factory === null ||
      !returnsIn(factory).some((returned) => returned.node === fn.node)
    ) {
      return undefined;
    }
    const calls = this.callsOf(factory, file);
    return calls?.flatMap((call) => {
      const declarator = call.path.parentPath;
      if (
        declarator?.node.type !== "VariableDeclarator" ||
        declarator.node.id.type !== "Identifier"
      ) {
        return [];
      }
      const binding = declarator.scope.getBinding(declarator.node.id.name);
      return binding === undefined ? [] : [{ binding, file: call.file }];
    });
  }

  private fileOf(reference: NodePath): string | undefined {
    const program = reference.findParent((each) => each.isProgram());
    for (const module of this.modules.values()) {
      if (module.program === program) {
        return module.file;
      }
    }
    return undefined;
  }

  /** What a call makes as text: a function of the worker's followed into its returns. */
  private textOfCall(
    call: NodePath,
    file: string,
    env: Env,
    depth: number
  ): Verdict {
    const callee = child(call, "callee");
    const args = children(call, "arguments");
    if (callee === undefined) {
      return valueAt(call, file);
    }
    const name = callee.node.type === "Identifier" ? callee.node.name : "";
    if (TRANSPARENT.has(name) && call.scope.getBinding(name) === undefined) {
      return this.all(args, file, env, depth);
    }
    if (callee.node.type === "MemberExpression") {
      return this.textOfMethod(call, callee, args, file, env, depth);
    }
    const reads = this.returnsOf(call, file, env, depth);
    if (reads === undefined) {
      return valueAt(call, file);
    }
    for (const { env: inner, file: at, returned } of reads) {
      const verdict = this.text(returned, at, inner, depth);
      if (!verdict.fixed) {
        return verdict;
      }
    }
    return FIXED;
  }

  private textOfMethod(
    call: NodePath,
    callee: NodePath,
    args: readonly NodePath[],
    file: string,
    env: Env,
    depth: number
  ): Verdict {
    const method = memberKey(callee);
    const receiver = child(callee, "object");
    if (receiver === undefined) {
      return valueAt(call, file);
    }
    if (method !== undefined && TRANSPARENT_METHODS.has(method)) {
      return this.text(receiver, file, env, depth);
    }
    const reads = this.methodReturns(call, callee, file, env, depth);
    if (reads !== undefined) {
      for (const { env: inner, file: at, returned } of reads) {
        const verdict = this.text(returned, at, inner, depth);
        if (!verdict.fixed) {
          return verdict;
        }
      }
      return FIXED;
    }
    if (method === "join" && receiver.node.type === "ArrayExpression") {
      return this.all(
        [...children(receiver, "elements"), ...args],
        file,
        env,
        depth
      );
    }
    return valueAt(call, file);
  }

  /** What a call of one of the worker's functions returns, its parameters bound to the call's arguments. */
  private returnsOf(
    call: NodePath,
    file: string,
    env: Env,
    depth: number
  ): { returned: NodePath; file: string; env: Env }[] | undefined {
    const callee = child(call, "callee");
    if (callee?.node.type === "MemberExpression") {
      return this.methodReturns(call, callee, file, env, depth);
    }
    if (callee?.node.type !== "Identifier") {
      return this.calledParam(call, callee, file, env, depth);
    }
    const binding = callee.scope.getBinding(callee.node.name);
    const found =
      binding === undefined ? undefined : this.resolve(file, binding);
    const fn = found === undefined ? undefined : functionOf(found.binding);
    if (fn === undefined || found === undefined) {
      return this.calledParam(call, callee, file, env, depth);
    }
    const bound = new Map(env.bound);
    for (const [index, param] of children(fn, "params").entries()) {
      const arg = children(call, "arguments")[index];
      for (const name of Object.keys(param.getBindingIdentifiers())) {
        const paramBinding = fn.scope.getBinding(name);
        if (paramBinding !== undefined && arg !== undefined) {
          bound.set(paramBinding, { arg, env });
        }
      }
    }
    return returnsIn(fn).map((returned) => ({
      env: { bound },
      file: found.file,
      returned,
    }));
  }

  /**
   * What a call of a method returns, when the object is one a factory of the worker's returns
   * (`at.issue(key)` on `const at = yield* siteOf(input)`): the method's returns, its parameters
   * bound to the call's arguments.
   */
  private methodReturns(
    call: NodePath,
    callee: NodePath,
    file: string,
    env: Env,
    depth: number
  ): { returned: NodePath; file: string; env: Env }[] | undefined {
    const method = memberKey(callee);
    const holder = child(callee, "object");
    const makers =
      holder === undefined
        ? undefined
        : this.madeFrom(holder, file, env, depth + 1);
    if (method === undefined || makers === undefined) {
      return undefined;
    }
    const objects = makers.flatMap(({ call: made, file: where }) =>
      made.node.type === "ObjectExpression"
        ? [{ env: EMPTY, file: where, returned: made }]
        : (this.returnsOf(made, where, EMPTY, depth + 1) ?? [])
    );
    const methods = objects.flatMap(({ file: at, returned }) =>
      returned.node.type === "ObjectExpression"
        ? children(returned, "properties").flatMap((entry) => {
            const value =
              entry.node.type === "ObjectProperty" &&
              !entry.node.computed &&
              keyName(entry.node.key) === method
                ? child(entry, "value")
                : undefined;
            return value !== undefined && isFunction(value.node)
              ? [{ fn: value, file: at }]
              : [];
          })
        : []
    );
    if (methods.length === 0) {
      return undefined;
    }
    return methods.flatMap(({ fn, file: at }) => {
      const bound = new Map(env.bound);
      for (const [index, param] of children(fn, "params").entries()) {
        const arg = children(call, "arguments")[index];
        for (const name of Object.keys(param.getBindingIdentifiers())) {
          const paramBinding = fn.scope.getBinding(name);
          if (paramBinding !== undefined && arg !== undefined) {
            bound.set(paramBinding, { arg, env });
          }
        }
      }
      return returnsIn(fn).map((returned) => ({
        env: { bound },
        file: at,
        returned,
      }));
    });
  }

  /**
   * The factory calls an object comes from: the call a const is assigned (`yield* siteOf(input)`),
   * followed through a parameter it is handed in as to every call of that function.
   */
  private madeFrom(
    holder: NodePath,
    file: string,
    env: Env,
    depth: number
  ): { call: NodePath; file: string }[] | undefined {
    if (depth > MOST_DEPTH || holder.node.type !== "Identifier") {
      return undefined;
    }
    const binding = holder.scope.getBinding(holder.node.name);
    const found =
      binding === undefined ? undefined : this.resolve(file, binding);
    if (found === undefined) {
      return undefined;
    }
    if (found.binding.kind === "param") {
      const bound = env.bound.get(found.binding);
      if (bound !== undefined) {
        return this.madeFrom(bound.arg, found.file, bound.env, depth + 1);
      }
      const fn = found.binding.scope.path;
      const index = children(fn, "params").findIndex(
        (param) => param.node === found.binding.identifier
      );
      const calls = this.callsOf(fn, found.file);
      if (index === -1 || calls === undefined || calls.length === 0) {
        return undefined;
      }
      const made = calls.map((call) => {
        const arg = children(call.path, "arguments")[index];
        return arg === undefined
          ? undefined
          : this.madeFrom(arg, call.file, EMPTY, depth + 1);
      });
      return made.every((each) => each !== undefined) ? made.flat() : undefined;
    }
    const declared = found.binding.path;
    const init =
      declared.node.type === "VariableDeclarator"
        ? child(declared, "init")
        : undefined;
    const call = init === undefined ? undefined : (unwrapped(init) ?? init);
    // A const that is an object literal of the worker's (`const paths = { … }`) is its own maker.
    return call?.node.type === "CallExpression" ||
      call?.node.type === "ObjectExpression"
      ? [{ call, file: found.file }]
      : undefined;
  }

  /** A call of a function the worker was handed as a parameter: each function it is handed. */
  private calledParam(
    call: NodePath,
    callee: NodePath | undefined,
    file: string,
    env: Env,
    depth: number
  ): { returned: NodePath; file: string; env: Env }[] | undefined {
    if (callee?.node.type !== "Identifier") {
      return undefined;
    }
    const binding = callee.scope.getBinding(callee.node.name);
    if (binding?.kind !== "param") {
      return undefined;
    }
    const handed = this.handed(binding, file, env, depth);
    return handed?.flatMap(({ env: made, fn, file: at }) => {
      const bound = new Map(made.bound);
      for (const [index, param] of children(fn, "params").entries()) {
        const arg = children(call, "arguments")[index];
        for (const name of Object.keys(param.getBindingIdentifiers())) {
          const paramBinding = fn.scope.getBinding(name);
          if (paramBinding !== undefined && arg !== undefined) {
            bound.set(paramBinding, { arg, env });
          }
        }
      }
      return returnsIn(fn).map((returned) => ({
        env: { bound },
        file: at,
        returned,
      }));
    });
  }

  /**
   * The functions a parameter that is called is handed: written inline at each call, or made by a
   * call of a factory of the worker's (`thin(spec, get("imap"), …)`), its arguments kept bound.
   */
  private handed(
    binding: Binding,
    file: string,
    env: Env,
    depth: number
  ): { fn: NodePath; file: string; env: Env }[] | undefined {
    const bound = env.bound.get(binding);
    const fn = binding.scope.path;
    const index = children(fn, "params").findIndex((param) =>
      contains(param.node, binding.identifier)
    );
    const args = bound
      ? [{ arg: bound.arg, env: bound.env, file }]
      : (this.callsOf(fn, file) ?? []).flatMap((call) => {
          const arg = children(call.path, "arguments")[index];
          return arg === undefined
            ? []
            : [{ arg, env: EMPTY, file: call.file }];
        });
    if (depth > MOST_DEPTH || args.length === 0) {
      return undefined;
    }
    const fns = args.map(({ arg, env: at, file: where }) => {
      if (isFunction(arg.node)) {
        return [{ env: at, file: where, fn: arg }];
      }
      const made =
        arg.node.type === "CallExpression"
          ? this.returnsOf(arg, where, at, depth + 1)
          : undefined;
      const returned = made?.filter(({ returned: each }) =>
        isFunction(each.node)
      );
      return returned === undefined || returned.length === 0
        ? undefined
        : returned.map(({ env: inner, file: place, returned: each }) => ({
            env: inner,
            file: place,
            fn: each,
          }));
    });
    return fns.every((each) => each !== undefined) ? fns.flat() : undefined;
  }

  /** Whether the property at `keys` of what `expression` makes holds only what the worker wrote. */
  property(
    expression: NodePath,
    keys: readonly string[],
    file: string,
    env = EMPTY,
    depth = 0
  ): Read {
    if (depth > MOST_DEPTH) {
      return valueAt(expression, file);
    }
    const { node } = expression;
    const inner = unwrapped(expression);
    if (inner !== undefined) {
      return this.property(inner, keys, file, env, depth + 1);
    }
    if (node.type === "ObjectExpression") {
      return this.propertyOfObject(expression, keys, file, env, depth + 1);
    }
    if (
      node.type === "ConditionalExpression" ||
      node.type === "LogicalExpression"
    ) {
      const branches =
        node.type === "ConditionalExpression"
          ? [child(expression, "consequent"), child(expression, "alternate")]
          : [child(expression, "left"), child(expression, "right")];
      return either(
        branches
          .filter(isPath)
          .map((branch) => this.property(branch, keys, file, env, depth + 1))
      );
    }
    if (node.type === "Identifier") {
      const binding = expression.scope.getBinding(node.name);
      const found =
        binding === undefined ? undefined : this.resolve(file, binding);
      return found === undefined
        ? ABSENT
        : this.bindingRead(found.binding, found.file, keys, env, depth + 1);
    }
    if (node.type === "MemberExpression") {
      const key = memberKey(expression);
      const object = child(expression, "object");
      if (object !== undefined && key === undefined) {
        return this.anyEntry(object, keys, file, env, depth + 1);
      }
      return key === undefined || object === undefined
        ? ABSENT
        : this.property(object, [key, ...keys], file, env, depth + 1);
    }
    if (node.type === "CallExpression") {
      const reads = this.returnsOf(expression, file, env, depth + 1);
      return reads === undefined
        ? ABSENT
        : either(
            reads.map(({ env: at, file: where, returned }) =>
              this.property(returned, keys, where, at, depth + 1)
            )
          );
    }
    return ABSENT;
  }

  /**
   * An entry of a table read by a key that is a value (`SOURCES[source]`): whatever the key, so
   * every entry the table of the worker's own holds, at `keys`.
   */
  private anyEntry(
    table: NodePath,
    keys: readonly string[],
    file: string,
    env: Env,
    depth: number
  ): Read {
    let object: NodePath | undefined = table;
    let place = file;
    // A table is a const the worker defines, here or in another of its files.
    if (table.node.type === "Identifier") {
      const binding = table.scope.getBinding(table.node.name);
      const found =
        binding === undefined ? undefined : this.resolve(file, binding);
      const declared = found?.binding.path;
      object =
        declared?.node.type === "VariableDeclarator" &&
        found?.binding.constantViolations.length === 0
          ? child(declared, "init")
          : undefined;
      place = found?.file ?? file;
    }
    const inner = object === undefined ? undefined : unwrapped(object);
    const literal = inner ?? object;
    if (literal?.node.type !== "ObjectExpression") {
      return ABSENT;
    }
    const entries = children(literal, "properties");
    const reads = entries.map((entry) => {
      const value =
        entry.node.type === "ObjectProperty"
          ? child(entry, "value")
          : undefined;
      if (value === undefined) {
        return valueAt(entry, place);
      }
      return keys.length === 0
        ? this.text(value, place, env, depth)
        : this.property(value, keys, place, env, depth);
    });
    return either(reads);
  }

  private propertyOfObject(
    object: NodePath,
    keys: readonly string[],
    file: string,
    env: Env,
    depth: number
  ): Read {
    const [key, ...rest] = keys;
    let current: Read = ABSENT;
    for (const property of children(object, "properties")) {
      if (property.node.type === "SpreadElement") {
        const argument = child(property, "argument");
        const read =
          argument === undefined
            ? ABSENT
            : this.property(argument, keys, file, env, depth);
        current = read === ABSENT ? current : read;
        continue;
      }
      if (
        property.node.type === "ObjectProperty" &&
        !property.node.computed &&
        keyName(property.node.key) === key
      ) {
        const value = child(property, "value");
        if (value === undefined) {
          continue;
        }
        current =
          rest.length === 0
            ? this.text(value, file, env, depth)
            : this.property(value, rest, file, env, depth);
      }
    }
    return current;
  }
}

/**
 * A value that came from a function's parameter, shown where it is read (`input.id`) rather than
 * where the parameter is declared, which says nothing of which field it was.
 */
const named = (verdict: Verdict, reference: NodePath): Verdict => {
  if (verdict.fixed) {
    return verdict;
  }
  const declared = verdict.at;
  const isParam =
    declared.listKey === "params" &&
    declared.parentPath !== null &&
    isFunction(declared.parentPath.node);
  return isParam && declared.findParent((each) => each === reference) === null
    ? { at: reference, file: verdict.file, fixed: false }
    : verdict;
};

const valueAt = (at: NodePath, file: string): Verdict => ({
  at,
  file,
  fixed: false,
});

/** The names a function is exported by, so another file's calls of it are found too. */
const exportedNames = (fn: NodePath, binding: Binding): string[] => {
  const exported =
    binding.path.parentPath?.parentPath?.node.type ===
      "ExportNamedDeclaration" ||
    fn.parentPath?.node.type === "ExportNamedDeclaration";
  return exported ? [binding.identifier.name] : [];
};

/** Two reads of what may be either: a value if either holds one. */
const either = (reads: readonly Read[]): Read => {
  const held = reads.filter((read): read is Verdict => read !== ABSENT);
  return held.find((read) => !read.fixed) ?? held[0] ?? ABSENT;
};
