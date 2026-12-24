// The snapshots of the tool lists services publish, which connect/testing's stand-in holds a
// worker's calls to. A server answers `tools/list` without a sign-in: this asks that and nothing
// else, and never calls a tool.
//   pnpm tool-schemas           write the snapshots from the live lists
//   pnpm tool-schemas --check   exit 1 when a live list differs from its snapshot, and say where
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import { differences, readList, snapshotOf } from "./tool-schemas-reduce.ts";

const root = path.resolve(import.meta.dirname, "..");
const PROTOCOL = "2026-07-28";

/** Each server whose tools a worker calls, and where its snapshot is. */
const SERVERS = [
  {
    file: "packages/google-suite/src/testing/gmail-tools.json",
    url: "https://gmailmcp.googleapis.com/mcp/v1",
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

const found = await Promise.all(SERVERS.map(refresh));
const stale = found.flat();
if (stale.length > 0) {
  process.stderr.write(`${stale.join("\n")}\n`);
  process.exitCode = 1;
}
