import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, test } from "vitest";

import {
  addedDisables,
  allowsOf,
  blessings,
  blessingsSince,
  countsOf,
  offsOf,
} from "./lint-since.ts";

const counts = (entries: Record<string, Record<string, number>>) =>
  `${JSON.stringify(entries, null, 2)}\n`;

const config = (allow: Record<string, number>, offFor: readonly string[]) => `
const landmines = {
  "landmines/no-fixed-sleep": [
    "error",
    { allow: ${JSON.stringify(allow)} },
  ],
};
export default defineConfig({
  overrides: [
    ...(gdp.overrides ?? []),
    {
      files: ${JSON.stringify(offFor)},
      rules: { "landmines/no-test-doubles": "off" },
    },
    ...countedOff,
  ],
});
`;

const base = {
  config: config({ "a.test.ts": 1 }, ["page.test.ts"]),
  counts: counts({ "anti-slop/no-runtime-typeof": { "a.ts": 2, "b.ts": 1 } }),
};

test("reads counts, landmines' allow lists and the files a literal override turns a rule off for", () => {
  assert.deepEqual(
    [...countsOf(base.counts)].map(([entry, count]) => [
      entry.split("\u0000"),
      count,
    ]),
    [
      [["anti-slop/no-runtime-typeof", "a.ts"], 2],
      [["anti-slop/no-runtime-typeof", "b.ts"], 1],
    ]
  );
  assert.deepEqual(
    [...allowsOf(base.config)].map(([entry, count]) => [
      entry.split("\u0000"),
      count,
    ]),
    [[["landmines/no-fixed-sleep", "a.test.ts"], 1]]
  );
  assert.deepEqual(
    [...offsOf(base.config)].map((entry) => entry.split("\u0000")),
    [["landmines/no-test-doubles", "page.test.ts"]]
  );
});

test("nothing raised, a count lowered, or a count moved to the file its code went to: passes", () => {
  assert.deepEqual(blessings(base, base), []);
  assert.deepEqual(
    blessings(base, {
      ...base,
      counts: counts({ "anti-slop/no-runtime-typeof": { "a.ts": 1 } }),
    }),
    []
  );
  assert.deepEqual(
    blessings(base, {
      ...base,
      counts: counts({
        "anti-slop/no-runtime-typeof": { "a.ts": 1, "b.ts": 1, "c.ts": 1 },
      }),
    }),
    []
  );
});

test("a count raised in lint-counts.json, or one for a new file, fails with its fix", () => {
  const raised = blessings(base, {
    ...base,
    counts: counts({ "anti-slop/no-runtime-typeof": { "a.ts": 3, "b.ts": 1 } }),
  });
  assert.equal(raised.length, 1);
  assert.match(
    raised[0] ?? "",
    /^a\.ts: anti-slop\/no-runtime-typeof is counted 3 in lint-counts\.json here and 2 at the merge base\. Fix the finding/u
  );
  const added = blessings(base, {
    ...base,
    counts: counts({
      "anti-slop/no-runtime-typeof": { "a.ts": 2, "b.ts": 1, "c.ts": 1 },
    }),
  });
  assert.equal(added.length, 1);
  assert.match(
    added[0] ?? "",
    /^c\.ts: .* not at the merge base\. Fix the finding: new code gets no counts/u
  );
});

test("a landmines allow raised or added, or a rule turned off for a new file, fails", () => {
  const problems = blessings(base, {
    ...base,
    config: config({ "a.test.ts": 2, "b.test.ts": 1 }, [
      "page.test.ts",
      "other.test.ts",
    ]),
  });
  assert.equal(problems.length, 3);
  assert.match(
    problems[0] ?? "",
    /^a\.test\.ts: landmines\/no-fixed-sleep is counted 2 in a landmines allow/u
  );
  assert.match(
    problems[1] ?? "",
    /^b\.test\.ts: landmines\/no-fixed-sleep is counted \(1\)/u
  );
  assert.match(
    problems[2] ?? "",
    /^other\.test\.ts: an override in oxlint\.config\.ts turns landmines\/no-test-doubles off here and not at the merge base/u
  );
});

test("an added comment that turns a landmines or a counted preset rule off fails; one for another rule passes", () => {
  const diff = [
    "diff --git a/x.test.ts b/x.test.ts",
    "--- a/x.test.ts",
    "+++ b/x.test.ts",
    "@@ -10,0 +11,4 @@ const a = 1;",
    "+  // oxlint-disable-next-line landmines/no-test-doubles -- swaps a global",
    '+  Reflect.set(globalThis, "x", 1);',
    "+  // oxlint-disable-next-line no-await-in-loop -- one message at a time",
    "+  const y = 2; // oxlint-disable-line anti-slop/no-runtime-typeof, eslint/no-console",
  ].join("\n");
  assert.deepEqual(addedDisables(diff), [
    "x.test.ts:11: a comment turns landmines/no-test-doubles off here and not at the merge base. Fix the finding instead of turning the rule off.",
    "x.test.ts:14: a comment turns anti-slop/no-runtime-typeof off here and not at the merge base. Fix the finding instead of turning the rule off.",
  ]);
});

test("a disable in pinned upstream code is its authors', not a blessing of ours", () => {
  // Built, so this file's own diff adds no such comment for the check to find.
  const directive = ["oxlint", "disable", "next", "line"].join("-");
  const autofocusOff = `+// ${directive} jsx-a11y/no-autofocus`;
  const diff = [
    "+++ b/packages/console-blocks/src/generated/dashboardblocks/forms.tsx",
    "@@ -0,0 +1,2 @@",
    `${autofocusOff} -- the field replaces the button just pressed`,
    "+<input autoFocus />",
    "+++ b/packages/console-blocks/src/build.ts",
    "@@ -0,0 +1 @@",
    `${autofocusOff} -- ours`,
  ].join("\n");
  assert.deepEqual(addedDisables(diff), [
    "packages/console-blocks/src/build.ts:1: a comment turns jsx-a11y/no-autofocus off here and not at the merge base. Fix the finding instead of turning the rule off.",
  ]);
});

test("a line of code that reads as a file header stays in its own file", () => {
  // Built, so this file's own diff adds no such comment for the check to find.
  const directive = ["oxlint", "disable", "next", "line"].join("-");
  const diff = [
    "diff --git a/x.test.ts b/x.test.ts",
    "--- a/x.test.ts",
    "+++ b/x.test.ts",
    "@@ -0,0 +1,3 @@",
    "+++ b/packages/console-blocks/src/generated/x.tsx",
    `+// ${directive} landmines/no-test-doubles -- hidden`,
    '+Reflect.set(globalThis, "x", 1);',
  ].join("\n");
  assert.deepEqual(addedDisables(diff), [
    "x.test.ts:2: a comment turns landmines/no-test-doubles off here and not at the merge base. Fix the finding instead of turning the rule off.",
  ]);
});

// A repository whose main counts two findings in a.ts; a branch raises b.ts's count, and main,
// after the branch left it, raises a.ts's. The branch is blamed for b.ts only.
const repository = mkdtempSync(path.join(tmpdir(), "lint-since-"));
afterAll(() => {
  rmSync(repository, { force: true, recursive: true });
});
const git = (...args: string[]) =>
  execFileSync("git", ["-C", repository, ...args], { encoding: "utf-8" });
const write = (file: string, text: string) => {
  writeFileSync(path.join(repository, file), text);
};
git("init", "--quiet", "--initial-branch=main");
git("config", "user.email", "test@example.com");
git("config", "user.name", "test");
write("oxlint.config.ts", base.config);
write(
  "lint-counts.json",
  counts({ "anti-slop/no-runtime-typeof": { "a.ts": 2 } })
);
git("add", ".");
git("commit", "--quiet", "-m", "counts");
git("switch", "--quiet", "-c", "branch");
write(
  "lint-counts.json",
  counts({ "anti-slop/no-runtime-typeof": { "a.ts": 2, "b.ts": 1 } })
);
git("commit", "--quiet", "-am", "branch raises b.ts");
git("switch", "--quiet", "main");
write(
  "lint-counts.json",
  counts({ "anti-slop/no-runtime-typeof": { "a.ts": 5 } })
);
git("commit", "--quiet", "-am", "main raises a.ts");
git("switch", "--quiet", "branch");

test("compares against the merge base, so what main did after the branch left is not the branch's", () => {
  const { problems } = blessingsSince(repository, "main", (file) =>
    readFileSync(path.join(repository, file), "utf-8")
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /^b\.ts: /u);
});
