import assert from "node:assert/strict";
import { test } from "node:test";

import { EVER, LEGACY, legacyProblems } from "./web-sessions-legacy.ts";

const site = `import { NotAsAgreed } from "web-sessions/site";\n`;
const oldPath = `${site}export const intent = { legacy: true, write: "x" };\n`;
const newPath = `${site}export const intent = { write: "x" };\n`;

await test("the list only shrinks: it never names a worker that was not on it", () => {
  assert.deepEqual(
    LEGACY.filter((w) => !EVER.includes(w)),
    []
  );
});

await test("a worker off the list that drives the old path fails, naming the line and the fix", () => {
  const [problem, ...rest] = legacyProblems("newcomer", [
    { path: "src/a.ts", text: oldPath },
  ]);
  assert.deepEqual(rest, []);
  assert.match(
    problem ?? "",
    /^src\/a\.ts:2: drives web-sessions' old write path/u
  );
  assert.match(problem ?? "", /approvedWrite/u);
});

// A list naming one worker, as LEGACY did while a worker was still moving.
const listed = ["linkedin"];

await test("a listed worker may drive it, also from a file that imports nothing of web-sessions", () => {
  assert.deepEqual(
    legacyProblems(
      "linkedin",
      [
        { path: "src/site.ts", text: site },
        { path: "src/routes.ts", text: `export const i = { legacy: true };\n` },
      ],
      listed
    ),
    []
  );
});

await test("a listed worker that no longer drives it must come off the list", () => {
  assert.match(
    legacyProblems(
      "linkedin",
      [{ path: "src/a.ts", text: newPath }],
      listed
    ).join(","),
    /linkedin no longer uses web-sessions' old write path\. Fix: take it off LEGACY/u
  );
});

await test("a legacy key in a worker that never imports web-sessions is not the old path", () => {
  assert.deepEqual(
    legacyProblems("other", [
      { path: "src/a.ts", text: `export const x = { legacy: true };\n` },
    ]),
    []
  );
});

await test("calling web-sessions::run past the kit fails, listed or not", () => {
  const text = `import { call } from "iii-effect";\nimport { run as go } from "web-sessions/contracts";\nexport const r = call(go, {});\n`;
  for (const worker of ["linkedin", "newcomer"]) {
    assert.match(
      legacyProblems(worker, [{ path: "src/r.ts", text }]).join(","),
      /src\/r\.ts:3: calls web-sessions::run itself/u
    );
  }
});

await test("web-sessions itself is the kit, and is not held", () => {
  assert.deepEqual(
    legacyProblems("web-sessions", [{ path: "src/a.ts", text: oldPath }]),
    []
  );
});
