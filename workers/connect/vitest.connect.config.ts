// The console provides its frame through an import map. Its npm entry throws outside the console.
import path from "node:path";

import shared from "../../vitest.config.ts";

export default {
  ...shared,
  resolve: {
    alias: [
      {
        find: /^@iii-dev\/console-ui$/u,
        replacement: path.join(
          import.meta.dirname,
          "tests/page-dom/console.ts"
        ),
      },
    ],
  },
};
