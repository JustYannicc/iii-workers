// Writes src/contracts/generated.ts: each generated function's contract as a named export, so a
// worker calling one imports it from jira/contracts as it would a hand-written one, and the
// repository's checks, which read src/contracts.ts, see every function the worker serves. After
// them, the functions that say what a call would do, for the person asked about it.
// tests/generated.test.ts fails when the file is not what this writes.
//   pnpm --filter jira contracts
import { writeFileSync } from "node:fs";

import { exportName } from "atlassian/handlers";
import { tables } from "atlassian/tables";
import { format } from "oxfmt";

import layout from "../../../oxfmt.config.ts";
import { marks } from "../src/marks.ts";

/** The file's text, laid out as the formatter leaves it. */
export const generatedContracts = async () => {
  const contracts = [tables.jira, tables.jiraSoftware].flatMap((table) =>
    table.operations.map(({ name }) => {
      const key = `${table.segment}::${name}`;
      return `export const ${exportName(key)} = contractOf("jira::${key}");\n`;
    })
  );
  const lines = Object.entries(marks)
    .flatMap(([key, mark]) => ("asks" in mark ? [key] : []))
    .toSorted()
    .map(
      (key) =>
        `export const ${exportName(`describe-${key}`)} = lineOf("jira::${key}::describe");\n`
    );
  const { code } = await format(
    "generated.ts",
    [
      "// Written by scripts/contracts.ts (pnpm --filter jira contracts); do not edit. One export per\n",
      "// operation of Atlassian's Jira platform and Jira Software documents, named for its function:\n",
      "// jira::api::get-issue is apiGetIssue. Then the functions that say what a call would do.\n",
      'import { contractOf, lineOf } from "../api.ts";\n',
      "\n",
      ...contracts,
      "\n",
      ...lines,
      'export const describeRefused = lineOf("jira::refused::describe");\n',
    ].join(""),
    layout
  );
  return code;
};

if (import.meta.main) {
  writeFileSync(
    new URL("../src/contracts/generated.ts", import.meta.url),
    await generatedContracts()
  );
}
