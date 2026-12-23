// One browser module for workers with or without a page. ADE provides the console kit and React.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import type { Plugin } from "esbuild";

// A worker adds its own mark to the script, and most marks are svgl's: its notice goes with them.
const notice = readFileSync(
  new URL("../packages/service-logos/vendor/svgl/LICENSE", import.meta.url),
  "utf-8"
);

export const settingsAsset = async (plugins: Plugin[] = []) => {
  const result = await build({
    bundle: true,
    entryPoints: [
      fileURLToPath(
        new URL(
          "../packages/iii-effect-ui/src/settings-form.tsx",
          import.meta.url
        )
      ),
    ],
    external: ["@iii-dev/console-ui", "react", "react/jsx-runtime"],
    footer: { js: `/*!\n${notice}*/` },
    format: "esm",
    jsx: "automatic",
    // Names stay: the worker's own script calls `registerSettings` by its name.
    minifySyntax: true,
    minifyWhitespace: true,
    platform: "browser",
    plugins,
    target: "es2022",
    write: false,
  });
  const [script] = result.outputFiles;
  if (!script) {
    throw new Error("The console settings form produced no script");
  }
  return script.text;
};
