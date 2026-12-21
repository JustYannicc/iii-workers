// One browser module for workers with or without a page. ADE provides the console kit and React.
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import type { Plugin } from "esbuild";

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
    format: "esm",
    jsx: "automatic",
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
