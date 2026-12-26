// The tables in the root README.md, generated from what the workers and packages say about
// themselves: each worker's iii.worker.yaml (name, description, tags) and package.json (what it
// depends on, whether it records a real-use proof), each package's own README. Written by hand they
// went stale within a day. CI on main reruns it after every merge and commits what changed, so
// nobody has to remember; `--check` says whether the README is current without writing it.
//   pnpm readme            write the tables
//   pnpm readme --check    exit 1 when they are stale
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { parse } from "yaml";

import { recordsProof } from "./publish-proof.ts";
import { TEMPLATES } from "./templates.ts";

const root = path.resolve(import.meta.dirname, "..");
const README = path.join(root, "README.md");
const START = "<!-- pnpm readme: from here -->";
const END = "<!-- pnpm readme: to here -->";

/** A tag that groups services by the company behind them, and the heading it gets. */
const VENDORS: Readonly<Record<string, string>> = {
  atlassian: "Atlassian",
  google: "Google",
  microsoft: "Microsoft",
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};

const text = (value: unknown, otherwise: string) =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : otherwise;

const read = (...parts: string[]) =>
  readFileSync(path.join(root, ...parts), "utf-8");

const folders = (parent: string) =>
  readdirSync(path.join(root, parent), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((folder) => {
      try {
        read(parent, folder, "package.json");
        return true;
      } catch {
        return false;
      }
    })
    .toSorted();

interface Row {
  readonly name: string;
  readonly link: string;
  readonly about: string;
  readonly tags: readonly string[];
  readonly uses: readonly string[];
  /** A valid real-use proof in package.json (scripts/publish-proof.ts). */
  readonly proofRecorded: boolean;
}

const workerRow = (folder: string): Row => {
  const manifest = record(parse(read("workers", folder, "iii.worker.yaml")));
  const packageJson = read("workers", folder, "package.json");
  const pkg = record(JSON.parse(packageJson));
  return {
    about: text(manifest.description, ""),
    link: `workers/${folder}`,
    name: text(manifest.name, folder),
    proofRecorded: recordsProof(packageJson, text(manifest.name, folder)),
    tags: Array.isArray(manifest.tags) ? manifest.tags.map(String) : [],
    uses: Object.keys(record(pkg.dependencies)),
  };
};

/** A package's first sentence, from its README, without its links. */
const packageRow = (folder: string): Row => {
  const pkg = record(JSON.parse(read("packages", folder, "package.json")));
  const lead =
    read("packages", folder, "README.md")
      .split("\n\n")
      .find((block) => block.trim() !== "" && !block.startsWith("#")) ?? "";
  const sentence =
    /^[\s\S]*?[.:](?=\s|$)/u.exec(lead.replaceAll("\n", " "))?.[0] ?? lead;
  return {
    about: sentence
      .replaceAll(/\[(?<text>[^\]]*)\]\([^)]*\)/gu, "$<text>")
      .replace(/:$/u, ".")
      .trim(),
    link: `packages/${folder}`,
    name: text(pkg.name, folder),
    proofRecorded: false,
    tags: [],
    uses: [],
  };
};

export const table = (
  rows: readonly Row[],
  showProofColumn: boolean
): string => {
  const head = showProofColumn
    ? "| Worker | What it does | Proof recorded |\n| --- | --- | --- |"
    : "| Worker | What it does |\n| --- | --- |";
  const lines = rows.map((row) => {
    const cells = [
      `[${row.name}](${row.link})`,
      row.about.replaceAll("|", "\\|"),
      ...(showProofColumn ? [row.proofRecorded ? "yes" : ""] : []),
    ];
    return `| ${cells.join(" | ")} |`;
  });
  return [head, ...lines].join("\n");
};

const isTemplate = (row: Row) =>
  TEMPLATES.includes(row.link.slice("workers/".length));

/** The generated part of the README. */
export const generated = (): string => {
  const workers = folders("workers")
    .map(workerRow)
    .toSorted((a, b) => a.name.localeCompare(b.name));
  const connect = workers.find((row) => row.link === "workers/connect")?.name;
  const isService = (row: Row) =>
    connect !== undefined && row.uses.includes(connect);
  const vendorOf = (row: Row) =>
    row.tags.map((tag) => VENDORS[tag]).find((vendor) => vendor !== undefined);
  const showProofColumn = workers.some((row) => row.proofRecorded);

  const ours = workers.filter((row) => !isService(row) && !isTemplate(row));
  const services = workers.filter((row) => isService(row) && !isTemplate(row));
  const byVendor = Object.values(VENDORS).flatMap((vendor) => {
    const rows = services.filter((row) => vendorOf(row) === vendor);
    return rows.length === 0 ? [] : [[vendor, rows] as const];
  });
  const others = services.filter((row) => vendorOf(row) === undefined);
  const sections = [
    "### Workers of our own\n\nLayers and tools beside iii's own workers.",
    table(ours, showProofColumn),
    "### Services\n\nOne outside product each, reached as the accounts a person connected through `connect`.",
    ...byVendor.flatMap(([vendor, rows]) => [
      `#### ${vendor}`,
      table(rows, showProofColumn),
    ]),
    ...(others.length === 0
      ? []
      : ["#### Others", table(others, showProofColumn)]),
    "### Templates\n\n`pnpm new-worker` and `pnpm new-service` copy these; they are never published.",
    table(workers.filter(isTemplate), false),
    "### Packages\n\nShared code the workers are built on; each is bundled into the workers that use it.",
    table(folders("packages").map(packageRow), false).replace(
      "| Worker |",
      "| Package |"
    ),
  ];
  return `${START}\n\n${sections.join("\n\n")}\n\n${END}`;
};

/** The README as it should be: its own text, the generated part between the markers. */
export const expectedReadme = (current: string): string => {
  const start = current.indexOf(START);
  const end = current.indexOf(END);
  if (start === -1 || end === -1) {
    return current;
  }
  return `${current.slice(0, start)}${generated()}${current.slice(end + END.length)}`;
};

/** The text with table spacing evened out: the formatter pads columns, which says nothing. */
export const tablesEven = (markdown: string) =>
  markdown
    .split("\n")
    .map((line) =>
      line.startsWith("|")
        ? line.replaceAll(/ {2,}/gu, " ").replaceAll(/-{3,}/gu, "---")
        : line
    )
    .join("\n");

/** Why the README is not as `pnpm readme` would write it, if it is not. */
export const readmeProblem = (): string | undefined => {
  const current = readFileSync(README, "utf-8");
  if (!current.includes(START) || !current.includes(END)) {
    return `README.md has lost its markers. Fix: put ${START} and ${END} back around the tables, then run pnpm readme`;
  }
  return tablesEven(expectedReadme(current)) === tablesEven(current)
    ? undefined
    : "README.md's tables differ from the workers and packages, as they do after every merge that adds or changes a worker until pnpm readme reruns. Fix: run pnpm readme (CI on main does it after each merge)";
};

if (import.meta.main && process.argv.includes("--check")) {
  const problem = readmeProblem();
  if (problem !== undefined) {
    console.error(problem);
    process.exit(1);
  }
  console.log("README.md's tables are current.");
} else if (import.meta.main) {
  const current = readFileSync(README, "utf-8");
  writeFileSync(README, expectedReadme(current));
  // Started by its path: where CI runs this there is no pnpm.
  execFileSync(path.join(root, "node_modules/.bin/oxfmt"), ["README.md"], {
    cwd: root,
    stdio: "inherit",
  });
  console.log(`README.md lists ${folders("workers").length} workers.`);
}
