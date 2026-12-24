// One browser module for workers with or without a page. ADE provides the console kit and React.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { build } from "rolldown";
import type { Plugin } from "rolldown";

import { licencesOnly, refuseUnresolved } from "./bundle.ts";

// A worker adds its own mark to the script, and most marks are svgl's: its notice goes with them.
const notice = readFileSync(
  new URL("../packages/service-logos/vendor/svgl/LICENSE", import.meta.url),
  "utf-8"
);

export const settingsAsset = async (plugins: Plugin[] = []) => {
  const result = await build({
    external: ["@iii-dev/console-ui", "react", "react/jsx-runtime"],
    input: fileURLToPath(
      new URL(
        "../packages/iii-effect-ui/src/settings-form.tsx",
        import.meta.url
      )
    ),
    onLog: refuseUnresolved,
    output: {
      codeSplitting: false,
      comments: licencesOnly,
      format: "esm",
      // Names stay: the worker's own script calls `registerSettings` by its name.
      minify: { codegen: true, compress: true, mangle: false },
      postFooter: `/*!\n${notice}*/`,
    },
    platform: "browser",
    plugins,
    transform: { jsx: "react-jsx", target: "es2022" },
    write: false,
  });
  return result.output[0].code;
};
