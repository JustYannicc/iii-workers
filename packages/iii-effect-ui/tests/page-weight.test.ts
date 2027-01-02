import assert from "node:assert/strict";
import path from "node:path";

import { build } from "esbuild";
import { test } from "vitest";

const contracts = path.resolve(
  import.meta.dirname,
  "../../iii-effect/src/contract-entry.ts"
);

const client = path.resolve(
  import.meta.dirname,
  "../../iii-effect/src/client-entry.ts"
);

/** Whether a bundle for `platform` brings the code that writes JSON Schemas. */
const writesJsonSchema = async (
  platform: "browser" | "node",
  entry = contracts
) => {
  const { metafile } = await build({
    bundle: true,
    format: "esm",
    metafile: true,
    platform,
    entryPoints: [entry],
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

test("calling from a page leaves out JSON Schema conversion too", async () => {
  assert.equal(await writesJsonSchema("browser", client), false);
});
