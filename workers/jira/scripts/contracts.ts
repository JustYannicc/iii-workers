// Writes src/contracts/generated.ts: each generated function's contract as a named export, so a
// worker calling one imports it from jira/contracts as it would a hand-written one, and the
// repository's checks, which read src/contracts.ts, see every function the worker serves.
// tests/generated.test.ts fails when the file and the tables disagree. Format it after writing
// (pnpm fix), which wraps the long lines.
//   pnpm --filter jira contracts
import { writeFileSync } from "node:fs";

import { tables } from "atlassian/tables";

// The export's name: the segment, then the operation in camel case (jira::api::get-issue is
// apiGetIssue).
const nameOf = (segment: string, operation: string) =>
  `${segment}${operation
    .split("-")
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join("")}`;

/** The file's text. */
export const generatedContracts = () => {
  const lines = [tables.jira, tables.jiraSoftware].flatMap((table) =>
    table.operations.map(
      (operation) =>
        `export const ${nameOf(table.segment, operation.name)} = contractOf("${table.worker}::${table.segment}::${operation.name}");\n`
    )
  );
  return [
    "// Written by scripts/contracts.ts (pnpm --filter jira contracts); do not edit. One export per\n",
    "// operation of Atlassian's Jira platform and Jira Software documents, named for its function:\n",
    "// jira::api::get-issue is apiGetIssue.\n",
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
