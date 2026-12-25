// The README explains every word a short line says in capitals.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

import { test } from "vitest";

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf-8");
const SOURCES = [
  ...["said.ts", "phrases.ts", "follows.ts", "api-table.ts"].map(
    (name) => `../src/${name}`
  ),
  ...readdirSync(new URL("../src/contracts", import.meta.url)).map(
    (name) => `../src/contracts/${name}`
  ),
];
const BRIEF = /brief:\s*"(?<words>[^"]*[A-Z]{3}[^"]*)"/gu;

test("every short word is in the README's table", () => {
  const said = SOURCES.flatMap((path) =>
    Array.from(read(path).matchAll(BRIEF), ({ groups }) => groups?.words ?? "")
  ).flatMap((words) => words.replace(/^[;\s]+/u, "").split(/, |: /u));
  assert.ok(said.length > 30, `${said.length}`);
  const explained = read("../README.md")
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .map((line) => line.split(" | ")[0])
    .join("\n");
  assert.deepEqual(
    [...new Set(said)].filter((words) => !explained.includes(words)),
    []
  );
});
