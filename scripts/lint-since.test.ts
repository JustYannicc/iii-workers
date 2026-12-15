import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, test } from "vitest";

import {
  addedDisables,
  allowsOf,
  blessings,
  blessingsSince,
  countsOf,
  diffArgs,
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

test("a hunk with context lines ends where its counts say, so the next file's disable is read", () => {
  // What git prints with `diff.interHunkContext=1`: two edits one unchanged line apart in pinned
  // code, joined into one hunk by the line between them.
  const directive = ["oxlint", "disable", "next", "line"].join("-");
  const generated = "packages/console-blocks/src/generated/x.tsx";
  const diff = [
    `diff --git a/${generated} b/${generated}`,
    `--- a/${generated}`,
    `+++ b/${generated}`,
    "@@ -1,3 +1,3 @@",
    "-one",
    "+One",
    " two",
    "-three",
    "+Three",
    "diff --git a/workers/greeter/test.ts b/workers/greeter/test.ts",
    "--- a/workers/greeter/test.ts",
    "+++ b/workers/greeter/test.ts",
    "@@ -1,0 +2 @@",
    `+// ${directive} landmines/no-test-doubles -- hidden`,
  ].join("\n");
  assert.deepEqual(addedDisables(diff), [
    "workers/greeter/test.ts:2: a comment turns landmines/no-test-doubles off here and not at the merge base. Fix the finding instead of turning the rule off.",
  ]);
});

test("git runs with its diff settings pinned, so no local setting changes what is parsed", () => {
  const args = diffArgs("base");
  for (const setting of [
    "diff.interHunkContext=0",
    "diff.context=0",
    "diff.noprefix=false",
    "diff.mnemonicPrefix=false",
  ]) {
    assert.equal(args[args.indexOf(setting) - 1], "-c", setting);
  }
  for (const flag of [
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--unified=0",
  ]) {
    assert.ok(args.includes(flag), flag);
  }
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

// A repository whose local git settings join nearby edits into one hunk with context
// (`diff.interHunkContext`, `diff.context`): two edits one line apart in pinned code, and a disable
// of ours in the next file. The gate's own settings win, so the disable is still found.
const joined = mkdtempSync(path.join(tmpdir(), "lint-since-joined-"));
afterAll(() => {
  rmSync(joined, { force: true, recursive: true });
});
const inJoined = (...args: string[]) =>
  execFileSync("git", ["-C", joined, ...args], { encoding: "utf-8" });
const writeJoined = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(joined, file)), { recursive: true });
  writeFileSync(path.join(joined, file), text);
};
const pinnedFile = "packages/console-blocks/src/generated/x.tsx";
inJoined("init", "--quiet", "--initial-branch=main");
inJoined("config", "user.email", "test@example.com");
inJoined("config", "user.name", "test");
inJoined("config", "diff.interHunkContext", "1");
inJoined("config", "diff.context", "1");
writeJoined("oxlint.config.ts", base.config);
writeJoined(
  "lint-counts.json",
  counts({ "anti-slop/no-runtime-typeof": { "a.ts": 2 } })
);
writeJoined(pinnedFile, "one\ntwo\nthree\nfour\n");
writeJoined("workers/greeter/test.ts", "const a = 1;\n");
inJoined("add", ".");
inJoined("commit", "--quiet", "-m", "base");
inJoined("switch", "--quiet", "-c", "branch");
writeJoined(pinnedFile, "One\ntwo\nThree\nfour\n");
writeJoined(
  "workers/greeter/test.ts",
  `const a = 1;\n// ${["oxlint", "disable", "next", "line"].join("-")} landmines/no-test-doubles -- hidden\n`
);
inJoined("commit", "--quiet", "-am", "branch");

test("a local git setting that joins hunks does not hide a disable in the next file", () => {
  const { problems } = blessingsSince(joined, "main", (file) =>
    readFileSync(path.join(joined, file), "utf-8")
  );
  assert.deepEqual(problems, [
    "workers/greeter/test.ts:2: a comment turns landmines/no-test-doubles off here and not at the merge base. Fix the finding instead of turning the rule off.",
  ]);
});
