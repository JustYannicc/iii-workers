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
const managedSources = ["packages/managed-contract", "workers/pools"];
const managedTeam =
  /\/workers\/gateway\/src\/team\/(?:managed|dispatch|runtime\.ts(?:[?#]|$))/u;
const modules = [...poolModules, "managed-contract", "pools"];
const blocked = [
  ...poolSources,
  ...managedSources,
  ...modules.map((name) => `node_modules/${name}`),
];

const forbidden = (file: string, base: string) => {
  const normalized = path.resolve(base, file).replaceAll("\\", "/");
  return (
    managedTeam.test(normalized) ||
    blocked.some((dir) => `${normalized}/`.includes(`/${dir}/`))
  );
};

export const checkGatewayBundle = (graph: Metafile, base: string) => {
  const inputs = Object.keys(graph.inputs).filter((file) =>
    forbidden(file, base)
  );
  const imports = Object.entries(graph.outputs).flatMap(([file, output]) =>
    output.imports
      .filter(
        (item) =>
          item.external === true &&
          (forbidden(item.path, path.dirname(path.resolve(base, file))) ||
            modules.some((name) => `${item.path}/`.startsWith(`${name}/`)))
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
