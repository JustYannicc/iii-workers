// Writes the generated catalog block into a worker's skills/SKILL.md (between the markers).
//   node scripts/catalog.ts <skill file> <lines> <table name>...
// such as: node scripts/catalog.ts ../../workers/jira/skills/SKILL.md 24 jira jiraSoftware
import { readFileSync, writeFileSync } from "node:fs";

import { withCatalog } from "../src/catalog.ts";
import { tables } from "../src/tables.ts";

const [file, lines, ...names] = process.argv.slice(2);
if (file === undefined || lines === undefined || names.length === 0) {
  console.error(
    "usage: node scripts/catalog.ts <skill file> <lines> <table name>..."
  );
  process.exit(2);
}
const chosen = names.map((name) => {
  const table = Object.entries(tables).find(([key]) => key === name)?.[1];
  if (table === undefined) {
    console.error(
      `no table ${name}; there are ${Object.keys(tables).join(", ")}`
    );
    process.exit(2);
  }
  return table;
});
writeFileSync(
  file,
  withCatalog(readFileSync(file, "utf-8"), chosen, Number(lines))
);
