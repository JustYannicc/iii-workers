// Write what follows from Atlassian's Service Management documents and the contracts, so it stays
// exact: src/contracts/api.ts, a named contract per generated function, its re-export at the end
// of src/contracts.ts, the catalog of them in skills/SKILL.md, and iii-permissions.yaml, every
// read open to agents. tests/generated.test.ts fails when either is out of date.
//   pnpm --filter jira-service-management generate
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { CATALOG_END, CATALOG_START, withCatalog } from "atlassian";
import type { OperationTable } from "atlassian";

import { TABLES } from "../src/service.ts";

const WORKER = "jira-service-management";

/** How many lines the skill's catalog of every generated function takes. */
export const CATALOG_LINES = 30;
/** skills/SKILL.md with its catalog current, laid out as the formatter leaves it: a blank line
 * after the start marker and before the end marker. */
export const skillText = (skill: string) =>
  withCatalog(
    skill
      .replace(`${CATALOG_START}\n\n`, `${CATALOG_START}\n`)
      .replace(`\n\n${CATALOG_END}`, `\n${CATALOG_END}`),
    TABLES,
    CATALOG_LINES
  )
    .replace(`${CATALOG_START}\n`, `${CATALOG_START}\n\n`)
    .replace(`\n${CATALOG_END}`, `\n\n${CATALOG_END}`);

/** Every generated operation with the table it comes from. */
const operations = () =>
  TABLES.flatMap((table) =>
    table.operations.map((each) => ({ ...each, table }))
  );

/** An operation's export name, its segment first: `api` `get-queues` is `apiGetQueues`. */
export const exportName = (segment: string, operation: string) =>
  `${segment}${operation
    .split("-")
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join("")}`;

/**
 * Reads whose answer is a credential (a JEC channel's apiKey), by `<segment>::<operation>`.
 * connect withholds the field, but an agent has no business reading for it: these are left off
 * the allow-list and ask first.
 */
const ANSWERS_A_CREDENTIAL = new Set(["ops::get-jec-channel"]);

/** An operation's function id. */
const idOf = (table: OperationTable, name: string) =>
  `${WORKER}::${table.segment}::${name}`;

const MARK = "// generated: scripts/generate.ts writes the rest of this file.";
const WIDTH = 80;

/** One generated contract, as the formatter lays it out. */
const contractLine = (segment: string, name: string) => {
  const head = `export const ${exportName(segment, name)} =`;
  const call = `operation("${segment}", "${name}");`;
  if (`${head} ${call}`.length <= WIDTH) {
    return `${head} ${call}`;
  }
  if (`${head} operation(`.length <= WIDTH) {
    return `${head} operation(\n  "${segment}",\n  "${name}"\n);`;
  }
  return `  ${call}`.length <= WIDTH
    ? `${head}\n  ${call}`
    : `${head}\n  operation(\n    "${segment}",\n    "${name}"\n  );`;
};

/** src/contracts/api.ts, from the table. */
export const contractsText = () => {
  const lines = operations().map(
    (each) =>
      `/** ${each.method} ${each.path}${each.experimental ? " (experimental)" : ""} */\n${contractLine(each.table.segment, each.name)}`
  );
  return `// Written by scripts/generate.ts from Atlassian's Service Management documents; do not edit.
// One contract per operation, exported by name, its segment first, so callers import them as
// they import the hand-written ones: \`call(apiGetQueues, { serviceDeskId: "1" })\`.
import { operation } from "../api.ts";

${lines.join("\n\n")}
`;
};

/** src/contracts.ts with its generated part, the re-export of every generated contract, current. */
export const indexText = (current: string) => {
  const names = operations()
    .map((each) => exportName(each.table.segment, each.name))
    .toSorted();
  const [handWritten = ""] = current.split(MARK);
  return `${handWritten}${MARK}
export {
${names.map((name) => `  ${name},`).join("\n")}
} from "./contracts/api.ts";
`;
};

/** iii-permissions.yaml: the settings hook denied first, then every read, hand-written and generated. */
export const permissionsText = (
  reads: readonly string[],
  generatedReads: readonly string[]
) => `# Agent permissions for the ${WORKER} worker. First match wins.
# Written by scripts/generate.ts; run pnpm --filter ${WORKER} generate after changing a contract.
#
# Reading changes nothing, so an agent may do it without approval: the hand-written reads, the
# generated operations Atlassian documents as reads (and the POSTs that only query or check), and
# the functions that refuse with a route until one is built. Everything that writes is left out and
# needs approval: it acts in the person's name, and customers and agents see it. So is a read whose
# answer is a credential (a JEC channel and its apiKey), though connect withholds the key.
#
# No process loads this file at runtime: the live policy is the approval-gate configuration
# entry of the deployment. This file records the posture the worker is written for.
version: 1

rules:
  # Re-reads the worker's settings; only the configuration worker's event should run it.
  - "!${WORKER}::on-config-change"
${reads.map((id) => `  - ${id}`).join("\n")}
  # Atlassian's operations that only read, generated from its documents.
${generatedReads.map((id) => `  - ${id}`).join("\n")}
`;

/** The ids to list: hand-written reads from the contracts, generated reads from the table. */
export const readsOf = (contracts: Record<string, unknown>) => {
  const generated = new Set(
    operations().map((each) => idOf(each.table, each.name))
  );
  const handWritten = Object.values(contracts)
    .filter(
      (value): value is { id: string; readOnly?: boolean } =>
        typeof value === "object" &&
        value !== null &&
        "id" in value &&
        typeof value.id === "string" &&
        "readOnly" in value &&
        value.readOnly === true
    )
    .map((spec) => spec.id)
    .filter((id) => !generated.has(id));
  const generatedReads = operations()
    .filter(
      (each) =>
        each.effect === "read" &&
        !ANSWERS_A_CREDENTIAL.has(`${each.table.segment}::${each.name}`)
    )
    .map((each) => idOf(each.table, each.name));
  return { generatedReads, reads: [...new Set(handWritten)].toSorted() };
};

if (import.meta.main) {
  const root = path.resolve(import.meta.dirname, "..");
  writeFileSync(path.join(root, "src/contracts/api.ts"), contractsText());
  const skill = path.join(root, "skills/SKILL.md");
  writeFileSync(skill, skillText(readFileSync(skill, "utf-8")));
  const index = path.join(root, "src/contracts.ts");
  writeFileSync(index, indexText(readFileSync(index, "utf-8")));
  // Read after writing, so the generated contracts are the ones just written.
  const contracts: Record<string, unknown> =
    await import("../src/contracts.ts");
  const { reads, generatedReads } = readsOf(contracts);
  writeFileSync(
    path.join(root, "iii-permissions.yaml"),
    permissionsText(reads, generatedReads)
  );
  console.log(
    `${operations().length} generated contracts; ${reads.length + generatedReads.length} reads open to agents.`
  );
}
