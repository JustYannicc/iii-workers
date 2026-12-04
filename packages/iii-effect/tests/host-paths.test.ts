// Taking this host's paths out of text: only real paths under known roots, once.
import assert from "node:assert/strict";
import { test } from "node:test";

import { cleanPaths, patternsFor } from "../src/host-paths.ts";

// Made up, and built so no file here holds a home directory as text.
const HOME = ["", "Users", "Jane Doe"].join("/");
const WIN = ["C:", "Users", "Jane"].join("\\");
const unix = { cwd: `${HOME}/work/app`, home: HOME };
const windows = { cwd: `${WIN}\\app`, home: WIN };

const cases: [string, string, typeof unix][] = [
  // Left alone: URLs, dates, fractions, prose, paths outside the known roots.
  [
    "fetch https://api.example.com/v1/users failed",
    "fetch https://api.example.com/v1/users failed",
    unix,
  ],
  ["3/4 and/or 12/04/2026", "3/4 and/or 12/04/2026", unix],
  [
    "see https://cdn.example.com/node_modules/x.js",
    "see https://cdn.example.com/node_modules/x.js",
    unix,
  ],
  [
    `https://example.com${HOME}/work/app/x`,
    `https://example.com${HOME}/work/app/x`,
    unix,
  ],
  ["ENOENT: open '/etc/app/key'", "ENOENT: open '/etc/app/key'", unix],
  [`${HOME}r/x`, `${HOME}r/x`, unix],
  // The worker's directory, with spaces, plain or as a file URL.
  [`at f (${HOME}/work/app/src/a.ts:1:2)`, "at f (src/a.ts:1:2)", unix],
  [
    `at f (file://${encodeURI(HOME)}/work/app/src/a.ts:1:2)`,
    "at f (src/a.ts:1:2)",
    unix,
  ],
  // The home directory.
  // check-public: allow-next-line made-up path, test data
  [`open '${HOME}/notes/x.txt'`, "open '~/notes/x.txt'", unix],
  // After a colon (a PATH-like list, a file name), a dash, JSON-escaped, climbed into.
  [`PATH=/usr/bin:${HOME}/bin:/bin`, "PATH=/usr/bin:~/bin:/bin", unix],
  [`at x.ts:${HOME}/y`, "at x.ts:~/y", unix],
  [`-${HOME}/x`, "-~/x", unix],
  // check-public: allow-next-line made-up path, test data
  [`../..${HOME}/.ssh/id`, "~/.ssh/id", unix],
  [`../../..${HOME}/work/app/src/a.ts`, "src/a.ts", unix],
  [
    JSON.stringify({ file: `${HOME}/notes` }).replaceAll("/", String.raw`\/`),
    String.raw`{"file":"~\/notes"}`,
    unix,
  ],
  // Dependencies, pnpm's nesting included, from wherever they are installed.
  [
    `at g (${HOME}/work/app/node_modules/.pnpm/x@1/node_modules/x/i.js:3:4)`,
    "at g (node_modules/x/i.js:3:4)",
    unix,
  ],
  [
    "at h (/opt/srv/node_modules/effect/dist/a.js:1:1)",
    "at h (node_modules/effect/dist/a.js:1:1)",
    unix,
  ],
  // Windows.
  [
    `at f (${WIN}\\app\\src\\a.ts:1:2)`,
    String.raw`at f (src\a.ts:1:2)`,
    windows,
  ],
  [
    `at f (file:///${WIN.replaceAll("\\", "/")}/app/src/a.ts:1:2)`,
    "at f (src/a.ts:1:2)",
    windows,
  ],
  [
    `open ${WIN}\\Documents\\x.txt`,
    // check-public: allow-next-line made-up path, test data
    String.raw`open ~/Documents\x.txt`,
    windows,
  ],
  [
    `at (${WIN}\\app\\node_modules\\x\\i.js:1:1)`,
    String.raw`at (node_modules\x\i.js:1:1)`,
    windows,
  ],
];

await test("only real paths under the worker's directory, the home directory or a dependency change", () => {
  for (const [input, expected, roots] of cases) {
    assert.equal(cleanPaths(input, roots), expected, input);
  }
});

await test("cleaning twice changes nothing", () => {
  for (const [input, , roots] of cases) {
    const once = cleanPaths(input, roots);
    assert.equal(cleanPaths(once, roots), once, input);
  }
});

await test("a root too short to be specific is ignored", () => {
  assert.equal(cleanPaths("a/b /c/d", { cwd: "/", home: "/root" }), "a/b /c/d");
});

await test("the patterns for a pair of roots are compiled once, not for every string", () => {
  assert.equal(patternsFor(unix), patternsFor({ ...unix }));
});
