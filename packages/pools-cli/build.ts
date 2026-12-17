import { copyFile } from "node:fs/promises";

import { build } from "esbuild";

const options = {
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node24",
} as const;
await build({
  ...options,
  entryPoints: { pools: "src/main.ts", hook: "src/hook.ts" },
  external: ["effect", "jsonc-parser", "@napi-rs/keyring"],
  outdir: "dist",
});
// The permission-restricted counter cannot load dependencies outside its bundle.
await build({
  ...options,
  entryPoints: ["@iii-workers/pools-tools/hook"],
  outfile: "dist/counter.mjs",
  target: "node26",
});
await copyFile("node_modules/effect/LICENSE", "dist/effect-LICENSE");
