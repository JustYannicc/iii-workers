import { copyFile } from "node:fs/promises";

import { build } from "rolldown";
import type { BuildOptions } from "rolldown";

import {
  licencesOnly,
  packages,
  refuseUnresolved,
} from "../../scripts/bundle.ts";

const options = {
  onLog: refuseUnresolved,
  platform: "node",
} satisfies BuildOptions;
const output = {
  comments: licencesOnly,
  format: "esm",
} as const;
// Two builds, so neither bin shares a chunk with the other: the archive holds each file by name.
const bin = async (name: string, input: string) => {
  await build({
    ...options,
    external: packages("effect", "jsonc-parser", "@napi-rs/keyring"),
    input,
    output: { ...output, codeSplitting: false, file: `dist/${name}.js` },
    transform: { target: "node24" },
  });
};
await bin("pools", "src/main.ts");
await bin("hook", "src/hook.ts");
// The permission-restricted counter cannot load dependencies outside its bundle.
await build({
  ...options,
  input: "@iii-workers/pools-tools/hook",
  output: { ...output, codeSplitting: false, file: "dist/counter.mjs" },
  transform: { target: "node26" },
});
await copyFile("node_modules/effect/LICENSE", "dist/effect-LICENSE");
