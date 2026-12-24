// The ordinary Gateway bundle carries no Account Pools code. Inspect the
// resolved inputs and the imports the bundle leaves for the runtime.
// gateway-page.ts holds the Gateway's console page to the same rules.
import path from "node:path";

import traverse from "@babel/traverse";
import type { NodePath } from "@babel/traverse";
import type { Node } from "@babel/types";
import { RUNTIME_MODULE_ID } from "rolldown";
import type { Plugin } from "rolldown";

import cli from "../packages/pools-cli/package.json" with { type: "json" };
import tools from "../packages/pools-tools/package.json" with { type: "json" };
import { pathOf, placeOf, stringOf, treeOf } from "./source-tree.ts";

const poolSources = [
  "workers/access",
  "workers/ledger",
  "workers/watch",
  "packages/pools-tools",
  "packages/pool-routing",
  "packages/pools-cli",
  "packages/pool-restore",
  "examples/pool-runtime",
];
const poolModules = [
  "access",
  "ledger",
  "watch",
  tools.name,
  "pool-routing",
  cli.name,
  "pool-restore",
  "pool-runtime",
];

// Managed startup and dispatch belong to the separate team entry.
const managedSources = ["workers/pools"];
const managedTeam =
  /\/workers\/gateway\/src\/team\/(?:managed|dispatch|runtime\.ts(?:[?#]|$))/u;
const modules = [...poolModules, "pools"];
const blocked = [
  ...poolSources,
  ...managedSources,
  ...modules.map((name) => `node_modules/${name}`),
];

// These packages are contract only, so each new file needs an explicit place here.
const contracts = [
  { name: "managed-contract", files: ["src/status.ts", "src/routes.ts"] },
  {
    name: "health-contract",
    files: [
      "src/status.ts",
      "src/status-unavailable.ts",
      "src/tools.ts",
      "src/usage.ts",
      "src/view.ts",
      "src/forecast.ts",
      "src/forecast-view.ts",
      "src/gauges.ts",
      "src/quota-speed.ts",
      "src/gauge-source.ts",
      "src/live-limits.ts",
      "src/claude-weeks.ts",
      "src/live-limits-source.ts",
      "src/claude-weeks-source.ts",
      "src/planning-status.ts",
      "src/planning-status-source.ts",
      "src/dashboard-input.ts",
    ],
  },
];
const externalModules = [...modules, ...contracts.map(({ name }) => name)];

// Only bundled contracts have a graph we can check, including their transitive imports.
const forbidden = (file: string, base: string, external: boolean) => {
  const normalized = path.resolve(base, file).replaceAll("\\", "/");
  return (
    managedTeam.test(normalized) ||
    contracts.some(({ name, files }) =>
      ["packages", "node_modules"].some((root) => {
        const dir = `/${root}/${name}/`;
        return (
          normalized.includes(dir) &&
          (external || !files.some((entry) => normalized.endsWith(dir + entry)))
        );
      })
    ) ||
    blocked.some((dir) => `${normalized}/`.includes(`/${dir}/`))
  );
};

/** Refuses pools code among `inputs`, or among what each of `left` leaves to the runtime. */
export const refusePools = (
  inputs: readonly string[],
  left: readonly {
    readonly from: string;
    readonly imports: readonly string[];
  }[],
  base: string
) => {
  const imports = left.flatMap(({ from, imports: paths }) =>
    paths.filter(
      (item) =>
        forbidden(item, path.dirname(path.resolve(base, from)), true) ||
        externalModules.some((name) => `${item}/`.startsWith(`${name}/`))
    )
  );
  const paths = new Set([
    ...inputs.filter((file) => forbidden(file, base, false)),
    ...imports,
  ]);
  if (paths.size > 0) {
    throw new Error(
      `Account Pools code in the ordinary Gateway bundle:\n${[...paths].join("\n")}`
    );
  }
};

/** Whether a node only casts the expression it holds: `x as any`, `x!`. */
const isCast = (node: Node) =>
  node.type === "TSAsExpression" ||
  node.type === "TSSatisfiesExpression" ||
  node.type === "TSNonNullExpression" ||
  node.type === "TSTypeAssertion";

/** Whether a specifier is written out: a literal, or a choice between literals. */
const written = (node: Node | undefined): boolean => {
  if (node?.type === "ConditionalExpression") {
    return written(node.consequent) && written(node.alternate);
  }
  return node !== undefined && isCast(node)
    ? written(node.expression)
    : stringOf(node) !== undefined;
};

/** Whether a binding exists for types only (`declare const x`, `import type { x }`): it is erased. */
const isErased = ({ node, parent }: NodePath) =>
  [node, parent].some(
    (one) =>
      ("declare" in one && one.declare === true) ||
      ("importKind" in one && one.importKind === "type")
  );

/** Whether `name` is a `constructor(private name)` around here, which Babel's scope leaves out. */
const isParameterProperty = (at: NodePath, name: string) =>
  at.findParent(
    ({ node }) =>
      node.type === "ClassMethod" &&
      node.params.some((param) => {
        if (param.type !== "TSParameterProperty") {
          return false;
        }
        const { parameter } = param;
        const own =
          parameter.type === "AssignmentPattern" ? parameter.left : parameter;
        return own.type === "Identifier" && own.name === name;
      })
  ) !== null;

/** Whether `name` here is the module loader's own, not a variable of the file's. */
const isLoaders = (at: NodePath, name: string) => {
  const binding = at.scope.getBinding(name);
  return binding === undefined
    ? !isParameterProperty(at, name)
    : isErased(binding.path);
};

/** Where a value is used, past what only types see: `(x as any).y` uses `x` in `.y`. */
const usedAt = (at: NodePath): NodePath =>
  at.parentPath !== null && isCast(at.parent) ? usedAt(at.parentPath) : at;

/** Whether a value is only compared, as in `require.main === module`. */
const isCompared = (at: NodePath) =>
  usedAt(at).parent.type === "BinaryExpression";

/** The name asked of `at`'s value: `resolve` of `require` in `require.resolve(…)`. */
const askedOf = (at: NodePath): string | undefined => {
  const { node, parent } = usedAt(at);
  return "object" in parent && parent.object === node
    ? pathOf(parent)?.at(-1)
    : undefined;
};

/** What is wrong with a use of the loader's `require`, if anything. */
const wrongRequire = (at: NodePath, own: boolean): string | undefined => {
  const use = usedAt(at);
  if (use.parent.type === "CallExpression" && use.parent.callee === use.node) {
    const [asked, ...more] = use.parent.arguments;
    return more.length === 0 && written(asked)
      ? undefined
      : "a require() of a computed module";
  }
  const asked = askedOf(at);
  const harmless =
    asked === "resolve" ||
    // What patches modules as they load (require-in-the-middle) looks into the cache.
    (asked === "cache" && !own) ||
    (asked === "main" && use.parentPath !== null && isCompared(use.parentPath));
  return harmless ? undefined : "an indirect use of require";
};

// Node's other ways to a loader, by the name each goes by.
const LOADERS = new Set(["_load", "createRequire", "mainModule"]);

/** Types are erased, and Babel takes a parameter's name in one for a use of that name. */
const skipTypes = (at: NodePath) => {
  at.skip();
};

/**
 * Loads whose module the graph cannot name: an `import()` or `require()` of something computed, and
 * `require` used for anything but a plain load, `require.resolve` and `require.main === module`.
 * This repository's own files may not use `module` for more than a comparison either, nor name
 * `createRequire` or its like; an installed package may, as iii-sdk does to read its own
 * package.json, since none of them knows a pool. Read from the source, before Rolldown folds
 * constants: what it cannot follow it leaves for the runtime without a word. Code in a string
 * (`eval`) is not read, nor a name put together while it runs.
 */
const hiddenLoads = (code: string, file: string, own: boolean): string[] => {
  const found: string[] = [];
  const report = (node: Node, what: string | undefined) => {
    if (what !== undefined) {
      found.push(`${file}:${placeOf(node).line}: ${what}`);
    }
  };
  const named = (node: Node, name: string) => {
    if (own && LOADERS.has(name)) {
      report(node, `another way to a loader (${name})`);
    }
  };
  traverse(treeOf(code, file), {
    TSDeclareFunction: skipTypes,
    TSDeclareMethod: skipTypes,
    TSIndexSignature: skipTypes,
    TSInterfaceDeclaration: skipTypes,
    TSType: skipTypes,
    TSTypeAliasDeclaration: skipTypes,
    ImportExpression({ node }) {
      if (!written(node.source)) {
        report(node, "an import() of a computed module");
      }
    },
    Identifier(at) {
      const { node } = at;
      named(node, node.name);
      if (!at.isReferencedIdentifier() || !isLoaders(at, node.name)) {
        return;
      }
      if (node.name === "require") {
        report(node, wrongRequire(at, own));
      }
      // `module.require` is the same loader, and no graph shows what it loads.
      if (
        node.name === "module" &&
        (own ? !isCompared(at) : askedOf(at) === "require")
      ) {
        report(node, "an indirect use of require");
      }
    },
    "StringLiteral|TemplateLiteral": ({ node }: NodePath) => {
      named(node, stringOf(node) ?? "");
    },
  });
  return found;
};

// What an installed file that may load something hidden holds somewhere: `require`, an `import`
// that is a call (`import(`, `import.defer(`, a comment in between), or either spelled with
// escapes. A static import and `import.meta` are neither.
const MAY_LOAD =
  /\brequire\b|\bimport\s*(?:[(/]|\.(?!meta\b))|\\u(?:\{0*|00)[67]/iu;

/** Every module of the graph is checked, what tree-shaking leaves out of the bundle too. */
export const gatewayBundle: Plugin = {
  name: "gateway-bundle",
  transform: {
    handler(code, id, { moduleType }) {
      // Rolldown's own helpers name `require` to hand it out; what calls them is read in its module.
      if (id === RUNTIME_MODULE_ID || !/^[jt]sx?$/u.test(moduleType)) {
        return;
      }
      const file = id.replace(/[?#].*$/u, "");
      const own = !file.split(/[\\/]/u).includes("node_modules");
      // Most installed files only import statically, which the graph names; the others are parsed.
      if (!own && !MAY_LOAD.test(code)) {
        return;
      }
      const hidden = hiddenLoads(code, file, own);
      if (hidden.length > 0) {
        throw new Error(
          `The Gateway build graph cannot name what these load:\n${hidden.join("\n")}`
        );
      }
    },
  },
  buildEnd(failed) {
    if (failed) {
      return;
    }
    // Rolldown has the code of every module it bundles, and none of one it leaves to the runtime.
    const isExternal = (id: string) =>
      (this.getModuleInfo(id)?.code ?? null) === null;
    const inputs = [...this.getModuleIds()].filter((id) => !isExternal(id));
    refusePools(
      inputs,
      inputs.map((id) => {
        const module = this.getModuleInfo(id);
        return {
          from: id,
          imports: [
            ...(module?.importedIds ?? []),
            ...(module?.dynamicallyImportedIds ?? []),
          ].filter(isExternal),
        };
      }),
      "/"
    );
  },
};
