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

/** Whether a specifier is written out: a literal, or a choice between literals. */
const written = (node: Node | undefined): boolean =>
  node?.type === "ConditionalExpression"
    ? written(node.consequent) && written(node.alternate)
    : stringOf(node) !== undefined;

/** Whether `name` here is the module loader's own, not a variable of the file's. */
const isLoaders = (at: NodePath, name: string) =>
  !at.scope.hasBinding(name, { noGlobals: true });

/**
 * Loads whose module the graph cannot name: an `import()` or `require()` of something computed,
 * and `require` handed on under another name. Read from the source, before Rolldown folds
 * constants: what it cannot follow it leaves for the runtime without a word.
 */
const hiddenLoads = (code: string, file: string): string[] => {
  const found: string[] = [];
  const report = (node: Node, what: string) => {
    found.push(`${file}:${placeOf(node).line}: ${what}`);
  };
  traverse(treeOf(code, file), {
    ImportExpression({ node }) {
      if (!written(node.source)) {
        report(node, "an import() of a computed module");
      }
    },
    Identifier(at) {
      const { node, parent } = at;
      if (!at.isReferencedIdentifier()) {
        return;
      }
      // `module.require` is the same loader, and no graph shows what it loads.
      if (
        node.name === "module" &&
        isLoaders(at, "module") &&
        pathOf(parent)?.[1] === "require"
      ) {
        report(node, "an indirect use of require");
      }
      if (node.name !== "require" || !isLoaders(at, "require")) {
        return;
      }
      if (parent.type === "CallExpression" && parent.callee === node) {
        if (parent.arguments.length !== 1 || !written(parent.arguments[0])) {
          report(node, "a require() of a computed module");
        }
        return;
      }
      // `require.resolve`, `require.cache` and the like load nothing.
      if (!(parent.type === "MemberExpression" && parent.object === node)) {
        report(node, "an indirect use of require");
      }
    },
  });
  return found;
};

// A load of a module written out, which the graph names.
const PLAIN_LOAD =
  /(?<![\w$.])(?:require|import)\s*\(\s*(?:"[^"\\\n]*"|'[^'\\\n]*')\s*\)/gu;
// What is left when every load is plain: no `require`, no `import(`, not spelled with escapes or
// with a comment before its bracket either.
const OTHER_LOAD = /\brequire\b|\bimport\s*[(/]|\\u(?:\{0*|00)[67]/iu;

/** Every module of the graph is checked, what tree-shaking leaves out of the bundle too. */
export const gatewayBundle: Plugin = {
  name: "gateway-bundle",
  transform: {
    handler(code, id, { moduleType }) {
      // Rolldown's own helpers name `require` to hand it out; what calls them is read in its module.
      if (id === RUNTIME_MODULE_ID || !/^[jt]sx?$/u.test(moduleType)) {
        return;
      }
      // Most files load only plainly, and parsing every one would take most of the build.
      if (!OTHER_LOAD.test(code.replaceAll(PLAIN_LOAD, ""))) {
        return;
      }
      const hidden = hiddenLoads(code, id.replace(/[?#].*$/u, ""));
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
