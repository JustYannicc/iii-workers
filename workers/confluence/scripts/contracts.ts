// Writes src/contracts/generated.ts: each generated function's contract as a named export, so a
// worker calling one imports it from confluence/contracts as it would a hand-written one, and the
// repository's checks, which read src/contracts.ts, see every function the worker serves.
// tests/generated.test.ts fails when the file and the tables disagree. Format it after writing
// (pnpm fix), which wraps the long lines.
//   pnpm --filter confluence contracts
import { writeFileSync } from "node:fs";

import { tables } from "atlassian/tables";

const camel = (words: string) =>
  words
    .split("-")
    .map((word, index) =>
      index === 0 ? word : `${word.charAt(0).toUpperCase()}${word.slice(1)}`
    )
    .join("");

/** The export's name: the segment, then the operation (confluence::api-v1::move-page is apiV1MovePage). */
export const nameOf = (segment: string, operation: string) =>
  camel(`${segment}-${operation}`);

/** The file's text. */
export const generatedContracts = () => {
  const lines = [tables.confluenceV2, tables.confluenceV1].flatMap((table) =>
    table.operations.map(
      (operation) =>
        `export const ${nameOf(table.segment, operation.name)} = contractOf("${table.worker}::${table.segment}::${operation.name}");\n`
    )
  );
  return [
    "// Written by scripts/contracts.ts (pnpm --filter confluence contracts); do not edit. One export\n",
    "// per operation of Atlassian's Confluence v2 and v1 documents, named for its function:\n",
    "// confluence::api::get-page-by-id is apiGetPageById, confluence::api-v1::move-page apiV1MovePage.\n",
    'import { contractOf } from "../api.ts";\n',
    "\n",
    ...lines,
  ].join("");
};

if (import.meta.main) {
  writeFileSync(
    new URL("../src/contracts/generated.ts", import.meta.url),
    generatedContracts()
  );
}
