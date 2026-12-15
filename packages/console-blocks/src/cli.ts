// Builds a page on the kit from the command line, for a page outside this repository's workers:
//   node <kit>/src/cli.ts --root <page folder> --out <out folder> --scope <worker> [--watch]
// The same as buildConsoleBlocksPage: the page's page.tsx and styles.css into page.js and
// styles.css, every rule under [data-iii-ui="<worker>"], checked by iii's buildWorkerUi.
import path from "node:path";
import { parseArgs } from "node:util";

import { buildConsoleBlocksPage } from "./build.ts";

const { values } = parseArgs({
  options: {
    out: { type: "string" },
    root: { type: "string" },
    scope: { type: "string" },
    watch: { default: false, type: "boolean" },
  },
});

if (values.root === undefined || values.scope === undefined) {
  throw new Error(
    "usage: node src/cli.ts --root <page folder> --scope <worker> [--out <out folder, default <root>/dist>] [--watch]"
  );
}

await buildConsoleBlocksPage({
  outdir: path.resolve(values.out ?? path.join(values.root, "dist")),
  root: path.resolve(values.root),
  scope: values.scope,
  watch: values.watch,
});
