// Write what follows from Atlassian's Service Management documents, the contracts and src/marks.ts,
// so it stays exact: src/contracts/generated.ts, a named contract per generated function, and its
// re-export at the end of src/contracts.ts; src/generated-handlers.ts, a handler per function that
// asks or refuses; the catalog in skills/SKILL.md; iii-permissions.yaml; and this worker's part of
// agent-guard's default deny list. tests/generated.test.ts fails when one is out of date. After a
// function is added or taken away, run it twice: it reads the files it writes.
//   pnpm --filter jira-service-management generate
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { CATALOG_END, CATALOG_START, withCatalog } from "atlassian";
import { exportName, handlersFile } from "atlassian/handlers";
import { Schema } from "effect";
import { format } from "oxfmt";

import layout from "../../../oxfmt.config.ts";
import { implementations } from "../src/functions.ts";
import { marks } from "../src/marks.ts";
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

const MARK = "// generated: scripts/generate.ts writes the rest of this file.";

/** The key of every function that asks, in order: each has one that says what a call would do. */
const asking = () =>
  Object.entries(marks)
    .flatMap(([key, mark]) => ("asks" in mark ? [key] : []))
    .toSorted();
const describing = (key: string) => exportName(`describe-${key}`);

/** src/contracts/generated.ts: a contract per operation, then the lines of those that ask. */
export const contractsText = async () => {
  const contracts = operations().map((each) => {
    const key = `${each.table.segment}::${each.name}`;
    return `/** ${each.method} ${each.path}${each.experimental ? " (experimental)" : ""} */\nexport const ${exportName(key)} = contractOf("${WORKER}::${key}");\n\n`;
  });
  const lines = asking().map(
    (key) =>
      `export const ${describing(key)} = lineOf("${WORKER}::${key}::describe");\n`
  );
  const { code } = await format(
    "generated.ts",
    [
      "// Written by scripts/generate.ts from Atlassian's Service Management documents; do not edit.\n",
      "// One contract per operation, exported by name, its segment first, so callers import them as\n",
      '// they import the hand-written ones: `call(apiGetQueues, { serviceDeskId: "1" })`. Then the\n',
      "// functions that say, for the person asked, what a call would do.\n",
      'import { contractOf, lineOf } from "../api.ts";\n\n',
      ...contracts,
      ...lines,
      `export const describeRefused = lineOf("${WORKER}::refused::describe");\n`,
    ].join(""),
    layout
  );
  return code;
};

/** src/generated-handlers.ts: one handler per function that asks or refuses, for check:worker to read. */
export const handlersText = async () => await handlersFile(TABLES, marks);

/** src/contracts.ts with its generated part, the re-export of every generated contract, current. */
export const indexText = (current: string) => {
  const names = [
    ...operations().map((each) =>
      exportName(`${each.table.segment}::${each.name}`)
    ),
    ...asking().map(describing),
    "describeRefused",
  ].toSorted();
  const [handWritten = ""] = current.split(MARK);
  return `${handWritten}${MARK}
export {
${names.map((name) => `  ${name},`).join("\n")}
} from "./contracts/generated.ts";
`;
};

const HEAD = `# Agent permissions for the ${WORKER} worker. First match wins.
# Written by scripts/generate.ts; run pnpm --filter ${WORKER} generate after changing a contract or
# a mark.
#
# Reading changes nothing, and three writes touch only what the person themselves is told and a file
# nobody sees yet, so an agent may do both without approval. Everything else that writes is left
# out: it asks the person, or always refuses (src/marks.ts says which, and why).
#
# No process loads this file at runtime: the live policy is the approval-gate configuration
# entry of the deployment. This file records the posture the worker is written for.
version: 1

rules:
  # Re-reads the worker's settings; only the configuration worker's event should run it.
  - "!${WORKER}::on-config-change"
`;

/** Reads an agent has no business with, by id, each with why. */
const NOT_FOR_AGENTS = {
  [`${WORKER}::ops::validate-stakeholder-comms-subscriber-token`]:
    "Says whether a token is a status page reader's: an agent could try tokens out with it.",
};

/** Every function no agent ever calls: what administers, what answers a key, and those above. */
export const denied = (): readonly (typeof Entry.Type)[] =>
  [
    ...specs().flatMap(({ id, onBehalf, returnsCredential }) => {
      if (returnsCredential !== undefined) {
        return [{ glob: id, why: returnsCredential }];
      }
      const why =
        marks[id.slice(WORKER.length + 2)]?.why ??
        "It would be somebody else's login.";
      return onBehalf === "administers"
        ? [{ glob: id, why: `${why} It always refuses.` }]
        : [];
    }),
    ...Object.entries(NOT_FOR_AGENTS).map(([glob, why]) => ({ glob, why })),
  ].toSorted((one, other) => (one.glob < other.glob ? -1 : 1));

const specs = () =>
  implementations.map(
    ({
      spec: { id, internal, onBehalf, readOnly, refuses, returnsCredential },
    }) => ({
      id,
      internal: internal === true,
      onBehalf,
      readOnly: readOnly === true,
      refuses,
      returnsCredential,
    })
  );

const GENERATED = new RegExp(`^${WORKER}::(?:api|assets|ops)::`, "u");

const allow = (ids: readonly string[]) => ids.map((id) => `  - ${id}\n`);

/** iii-permissions.yaml: what is denied first, then what runs, then every read. */
export const permissionsText = () => {
  const never = new Set(denied().map(({ glob }) => glob));
  const reads = specs()
    .filter(
      ({ id, internal, readOnly }) => readOnly && !internal && !never.has(id)
    )
    .map(({ id }) => id);
  const runs = specs()
    .filter(
      ({ onBehalf, refuses }) =>
        onBehalf === "nobody_else" && refuses === undefined
    )
    .map(({ id }) => id);
  const generated = reads.filter((id) => GENERATED.test(id));
  return [
    HEAD,
    "  # What reaches every team or decides who may do what, and what answers or tries out a key: no\n",
    "  # agent ever calls these.\n",
    ...[...never].map((id) => `  - "!${id}"\n`),
    "  # The person's own mails about a request, and a file that is on none yet.\n",
    ...allow(runs),
    "  # Hand-written reads, and the reads among the functions that name a route.\n",
    ...allow(reads.filter((id) => !GENERATED.test(id)).toSorted()),
    `  # The generated reads: ${generated.length} of Atlassian's documented operations.\n`,
    ...allow(generated),
  ].join("");
};

const LIST = new URL(
  "../../agent-guard/src/default-deny.json",
  import.meta.url
);
const Entry = Schema.Struct({ glob: Schema.String, why: Schema.String });

/** agent-guard's default deny list as it is. */
export const denyList = () =>
  Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Entry)))(
    readFileSync(LIST, "utf-8")
  );

const asText = ({ glob, why }: typeof Entry.Type) =>
  `  {\n    "glob": ${JSON.stringify(glob)},\n    "why": ${JSON.stringify(why)}\n  }`;

/** An entry of this worker's as the list holds one, with the comma before it. */
const OURS =
  /,\n {2}\{\n {4}"glob": "jira-service-management::[^\n]*\n {4}"why": [^\n]*\n {2}\}/gu;

/** The list's text with this worker's entries at its end and nobody else's line touched. */
export const withDenied = (list: string) =>
  `${list.replaceAll(OURS, "").replace(/\n\]\n$/u, "")},\n${denied().map(asText).join(",\n")}\n]\n`;

if (import.meta.main) {
  const root = path.resolve(import.meta.dirname, "..");
  const at = (file: string) => path.join(root, file);
  writeFileSync(at("src/contracts/generated.ts"), await contractsText());
  writeFileSync(at("src/generated-handlers.ts"), await handlersText());
  const skill = readFileSync(at("skills/SKILL.md"), "utf-8");
  writeFileSync(at("skills/SKILL.md"), skillText(skill));
  const index = readFileSync(at("src/contracts.ts"), "utf-8");
  writeFileSync(at("src/contracts.ts"), indexText(index));
  writeFileSync(at("iii-permissions.yaml"), permissionsText());
  writeFileSync(LIST, withDenied(readFileSync(LIST, "utf-8")));
  console.log(
    `${operations().length} generated contracts; ${denied().length} functions denied to agents.`
  );
}
