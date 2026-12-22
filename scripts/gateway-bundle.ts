// The ordinary Gateway bundle carries no Account Pools code. Inspect the
// resolved inputs and the imports esbuild leaves for the runtime.
import path from "node:path";

import type { Metafile, Plugin } from "esbuild";

import cli from "../packages/pools-cli/package.json" with { type: "json" };
import tools from "../packages/pools-tools/package.json" with { type: "json" };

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

export const checkGatewayBundle = (graph: Metafile, base: string) => {
  const inputs = Object.keys(graph.inputs).filter((file) =>
    forbidden(file, base, false)
  );
  const imports = Object.entries(graph.outputs).flatMap(([file, output]) =>
    output.imports
      .filter(
        (item) =>
          item.external === true &&
          (forbidden(item.path, path.dirname(path.resolve(base, file)), true) ||
            externalModules.some((name) =>
              `${item.path}/`.startsWith(`${name}/`)
            ))
      )
      .map((item) => item.path)
  );
  const paths = [...new Set([...inputs, ...imports])];
  if (paths.length > 0) {
    throw new Error(
      `Account Pools code in the ordinary Gateway bundle:\n${paths.join("\n")}`
    );
  }
};

export const gatewayBundle: Plugin = {
  name: "gateway-bundle",
  setup(build) {
    const options = build.initialOptions;
    options.metafile = true;
    // A computed import would otherwise be invisible in the graph.
    options.logOverride = {
      ...options.logOverride,
      "indirect-require": "error",
      "unsupported-dynamic-import": "error",
      "unsupported-require-call": "error",
    };
    build.onEnd((result) => {
      if (result.errors.length > 0) {
        return;
      }
      if (!result.metafile) {
        throw new Error("Missing Gateway build graph");
      }
      checkGatewayBundle(
        result.metafile,
        options.absWorkingDir ?? process.cwd()
      );
    });
  },
};
