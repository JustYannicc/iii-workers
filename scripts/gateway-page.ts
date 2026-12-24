// gateway-bundle.ts's rules for the Gateway's console page, which iii's own driver
// (`buildWorkerUi` in @iii-dev/console-ui) builds with esbuild. Once that driver takes Rolldown's
// plugins, the page takes `gatewayBundle` and this file goes.
import type { Plugin } from "esbuild";

import { refusePools } from "./gateway-bundle.ts";

export const gatewayPage: Plugin = {
  name: "gateway-page",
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
      refusePools(
        Object.keys(result.metafile.inputs),
        Object.entries(result.metafile.outputs).map(([from, output]) => ({
          from,
          imports: output.imports
            .filter((item) => item.external === true)
            .map((item) => item.path),
        })),
        options.absWorkingDir ?? process.cwd()
      );
    });
  },
};
