// The snapshots of the tool lists services publish, which connect/testing's stand-in holds a
// worker's calls to. A server answers `tools/list` without a sign-in: this asks that and nothing
// else, and never calls a tool.
//   pnpm tool-schemas           write the snapshots from the live lists
//   pnpm tool-schemas --check   exit 1 when a live list differs from its snapshot, and say where
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import {
  differenceReport,
  differences,
  readList,
  snapshotOf,
} from "./tool-schemas-reduce.ts";

const root = path.resolve(import.meta.dirname, "..");
const PROTOCOL = "2026-07-28";

/** Each server whose tools a worker calls, and where its snapshot is. */
const SERVERS = [
  {
    file: "packages/google-suite/src/testing/calendar-tools.json",
    url: "https://calendarmcp.googleapis.com/mcp/v1",
  },
  {
    file: "packages/google-suite/src/testing/docs-tools.json",
    url: "https://docsmcp.googleapis.com/mcp/v1",
  },
  {
    file: "packages/google-suite/src/testing/drive-tools.json",
    url: "https://drivemcp.googleapis.com/mcp/v1",
  },
  {
    file: "packages/google-suite/src/testing/gmail-tools.json",
    url: "https://gmailmcp.googleapis.com/mcp/v1",
  },
  {
    file: "packages/google-suite/src/testing/sheets-tools.json",
    url: "https://sheetsmcp.googleapis.com/mcp/v1",
  },
  {
    file: "packages/google-suite/src/testing/slides-tools.json",
    url: "https://slidesmcp.googleapis.com/mcp/v1",
  },
];

const readJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

const listOf = async (url: string) => {
  const response = await fetch(url, {
    body: JSON.stringify({
      id: 1,
      jsonrpc: "2.0",
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": {
            name: "iii",
            version: "1.0.0",
          },
          "io.modelcontextprotocol/protocolVersion": PROTOCOL,
        },
      },
    }),
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-method": "tools/list",
      "mcp-protocol-version": PROTOCOL,
    },
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`${url} answered HTTP ${response.status}`);
  }
  return readList(await response.json());
};

const check = process.argv.includes("--check");

/** Writes one server's snapshot, or says where the live list differs from it. */
const refresh = async ({ file, url }: (typeof SERVERS)[number]) => {
  const at = path.join(root, file);
  const live = snapshotOf(url, await listOf(url));
  if (!check) {
    writeFileSync(at, `${JSON.stringify(live, undefined, 2)}\n`);
    return [];
  }
  const found = differences(readJson(readFileSync(at, "utf-8")), live);
  return found.length === 0
    ? []
    : [
        `${file} is not what ${url} lists now:`,
        ...found.map((each) => `  ${each}`),
        "Fix: pnpm tool-schemas, then read what changed for the workers that call it",
      ];
};

/** Google's products whose tools no worker calls yet, by where they are: held by their names alone. */
const NAMED = "packages/google-suite/src/testing/google-tools.json";
const PRODUCTS = {
  calendar: "https://calendarmcp.googleapis.com/mcp/v1",
  docs: "https://docsmcp.googleapis.com/mcp/v1",
  drive: "https://drivemcp.googleapis.com/mcp/v1",
  gmail: "https://gmailmcp.googleapis.com/mcp/v1",
  people: "https://people.googleapis.com/mcp/v1",
  sheets: "https://sheetsmcp.googleapis.com/mcp/v1",
  slides: "https://slidesmcp.googleapis.com/mcp/v1",
};

const readTable = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      read_on: Schema.String,
      tools: Schema.Record(
        Schema.String,
        Schema.Record(Schema.String, Schema.Array(Schema.String))
      ),
    })
  )
);

/**
 * Where the table of what each tool does for us is behind the live lists. Never written here: which
 * of our functions a new tool does is for a person to say.
 */
const behind = async ({ tools }: ReturnType<typeof readTable>) => {
  const each = await Promise.all(
    Object.entries(PRODUCTS).map(async ([product, url]) => {
      const { result } = await listOf(url);
      const live = result.tools.map(({ name }) => name);
      const known = Object.keys(tools[product] ?? {});
      return [
        ...live.flatMap((name) =>
          known.includes(name) ? [] : [`  ${product} has a new tool, ${name}`]
        ),
        ...known.flatMap((name) =>
          live.includes(name) ? [] : [`  ${product} no longer lists ${name}`]
        ),
      ];
    })
  );
  const found = each.flat();
  return found.length === 0
    ? []
    : [
        `${NAMED} is not what Google lists now:`,
        ...found,
        "Fix: name beside each tool the functions that do what it does, and take those off their worker's list of functions without a tool",
      ];
};

const table = check
  ? readTable(readFileSync(path.join(root, NAMED), "utf-8"))
  : undefined;
const found = await Promise.all([
  ...SERVERS.map(refresh),
  ...(table === undefined ? [] : [behind(table)]),
]);
const report =
  table === undefined ? "" : differenceReport(table.read_on, found.flat());
if (report !== "") {
  process.stderr.write(report);
  process.exitCode = 1;
}
