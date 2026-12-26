import assert from "node:assert/strict";
import path from "node:path";

import { build } from "esbuild";
import { test } from "vitest";

const contracts = path.resolve(
  import.meta.dirname,
  "../../iii-effect/src/contract-entry.ts"
);

/** Whether a contract bundled for `platform` brings the code that writes JSON Schemas. */
const writesJsonSchema = async (platform: "browser" | "node") => {
  const { metafile } = await build({
    bundle: true,
    format: "esm",
    metafile: true,
    platform,
    stdin: {
      contents: `import { defineFunction } from ${JSON.stringify(contracts)}; console.log(defineFunction);`,
      resolveDir: import.meta.dirname,
    },
    write: false,
  });
  return Object.values(metafile.outputs).some(({ inputs }) =>
    Object.entries(inputs).some(
      ([file, { bytesInOutput }]) =>
        file.endsWith("/toJsonSchemaDocument.js") && bytesInOutput > 0
    )
  );
};

test("a page leaves out the check of its contracts' numbers, which a worker makes", async () => {
  assert.equal(await writesJsonSchema("browser"), false);
  assert.equal(await writesJsonSchema("node"), true);
});
