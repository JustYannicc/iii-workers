// The tables at the top of docs/upstream.md, written from the entries below them. Every entry is
// a `### ` heading whose first line is its status:
//   Status: **filed** [iii-hq/workers#2110](https://github.com/…), open.
//   Status: **pr** to iii-hq/workers (`state`). …
//   Status: **issue** to iii-hq/iii. …
//   Status: **ours**. <why it is not upstream>
//   Status: **withdrawn**. <why: no longer true, done upstream, or a duplicate of …>
// A filed entry names its link and its state. Who looks after a filing, and the order things will
// be filed in, are private: this repository is public, so a status line that names them is refused.
// `--check` says whether the tables are current and every entry has a status, without writing.
//   pnpm upstream            write the tables
//   pnpm upstream --check    exit 1 when an entry has no status or the tables are stale
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { tablesEven } from "./readme.ts";

const FILE = path.resolve(import.meta.dirname, "..", "docs", "upstream.md");
const START = "<!-- pnpm upstream: from here -->";
const END = "<!-- pnpm upstream: to here -->";

export const STATUSES = ["filed", "pr", "issue", "ours", "withdrawn"] as const;
type Status = (typeof STATUSES)[number];

const LABELS: Readonly<Record<Status, string>> = {
  filed: "Filed",
  issue: "To file as an issue",
  ours: "Ours, not upstream",
  pr: "To file as a pull request",
  withdrawn: "Withdrawn",
};

export interface Entry {
  readonly title: string;
  readonly line: number;
  readonly status: Status | undefined;
  readonly statusLine: string;
}

const STATUS = /^Status: \*\*(?<kind>[a-z]+)\*\*/u;

/** What a public status line must not say: who looks after a filing, or when it goes out. */
const PRIVATE = /\bthread\b|looked after|dispatcher|waits for the|filed once/iu;

/** Each `### ` heading after the generated tables, with the status line that follows it. */
export const entries = (markdown: string): Entry[] => {
  const lines = markdown.split("\n");
  const end = lines.indexOf(END);
  const found: Entry[] = [];
  for (let index = end + 1; index < lines.length; index += 1) {
    const heading = /^### (?<title>.+)$/u.exec(lines[index] ?? "");
    if (heading === null) {
      continue;
    }
    let next = index + 1;
    while (next < lines.length && (lines[next] ?? "").trim() === "") {
      next += 1;
    }
    const statusLine = lines[next] ?? "";
    const kind = STATUS.exec(statusLine)?.groups?.kind;
    found.push({
      line: index + 1,
      status: STATUSES.find((status) => status === kind),
      statusLine,
      title: (heading.groups?.title ?? "").trim(),
    });
  }
  return found;
};

const anchor = (title: string) =>
  title
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replaceAll(/\s/gu, "-");

/** The problems that make the ledger wrong, one line each. */
export const problems = (list: readonly Entry[]): string[] =>
  list.flatMap((entry) => {
    const where = `docs/upstream.md:${entry.line} "${entry.title}"`;
    if (entry.status === undefined) {
      return [
        `${where}: the line after the heading must be "Status: **<${STATUSES.join("|")}>** …"`,
      ];
    }
    const out: string[] = [];
    if (PRIVATE.test(entry.statusLine)) {
      out.push(
        `${where}: who looks after a filing, and when it will be filed, are private; keep them in the private backlog`
      );
    }
    if (
      entry.status === "filed" &&
      !/\]\(https:\/\/github\.com\/[^)]+\/(?:pull|issues)\/\d+\)/u.test(
        entry.statusLine
      )
    ) {
      out.push(`${where}: a filed entry links its pull request or issue`);
    }
    return out;
  });

const filedRow = (entry: Entry) => {
  const link =
    /\[(?<label>[^\]]+)\]\((?<url>https:\/\/github\.com\/[^)]+)\)/u.exec(
      entry.statusLine
    );
  const state =
    /\),\s*(?<state>[^.]+)/u.exec(entry.statusLine)?.groups?.state?.trim() ??
    "";
  return `| ${link === null ? "" : `[${link.groups?.label}](${link.groups?.url})`} | [${entry.title}](#${anchor(entry.title)}) | ${state} |`;
};

/** The generated block: counts by status, then every filing with its state. */
export const tables = (list: readonly Entry[]): string => {
  const counts = STATUSES.map(
    (status) =>
      `| ${LABELS[status]} | ${list.filter((entry) => entry.status === status).length} |`
  );
  const filed = list.filter((entry) => entry.status === "filed");
  return [
    START,
    "",
    "| Status | Entries |",
    "| --- | ---: |",
    ...counts,
    `| **All** | **${list.length}** |`,
    "",
    "| Filing | Entry | State |",
    "| --- | --- | --- |",
    ...filed.map(filedRow),
    "",
    END,
  ].join("\n");
};

const main = () => {
  const markdown = readFileSync(FILE, "utf-8");
  const start = markdown.indexOf(START);
  const stop = markdown.indexOf(END);
  if (start === -1 || stop === -1) {
    console.error(`docs/upstream.md needs the markers ${START} and ${END}`);
    process.exit(1);
  }
  const list = entries(markdown);
  const wrong = problems(list);
  const next =
    markdown.slice(0, start) + tables(list) + markdown.slice(stop + END.length);
  if (process.argv.includes("--check")) {
    if (tablesEven(next) !== tablesEven(markdown)) {
      wrong.push("docs/upstream.md: the tables are stale; run pnpm upstream");
    }
  } else {
    writeFileSync(FILE, next);
    execFileSync("pnpm", ["exec", "oxfmt", FILE], { stdio: "inherit" });
  }
  for (const line of wrong) {
    console.error(line);
  }
  process.exit(wrong.length === 0 ? 0 : 1);
};

if (import.meta.main) {
  main();
}
