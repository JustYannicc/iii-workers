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
  allowsOf,
  blessings,
  blessingsSince,
  countsOf,
  disablesIn,
  offsOf,
  raisedDisables,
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

// Built, so this file holds no such comment for the check to find.
const directive = ["oxlint", "disable", "next", "line"].join("-");
const off = (rule: string, why = "a reason") =>
  `// ${directive} ${rule} -- ${why}`;
const raisedMessage = (
  file: string,
  lines: string,
  rule: string,
  now: number,
  was: number
) =>
  `${file}:${lines}: comments turn ${rule} off ${now} time(s) here and ${was} at the merge base. Fix the finding instead of turning the rule off.`;

test("a comment that turns a landmines or a counted preset rule off more often than at the base fails; another rule's passes", () => {
  const head = [
    off("landmines/no-test-doubles"),
    'Reflect.set(globalThis, "x", 1);',
    off("no-await-in-loop"),
    `const y = 2; // ${["oxlint", "disable", "line"].join("-")} anti-slop/no-runtime-typeof, eslint/no-console`,
  ].join("\n");
  assert.deepEqual(
    raisedDisables([{ base: undefined, file: "x.test.ts", head }]),
    [
      raisedMessage("x.test.ts", "1", "landmines/no-test-doubles", 1, 0),
      raisedMessage("x.test.ts", "4", "anti-slop/no-runtime-typeof", 1, 0),
    ]
  );
});

test("the same disables as at the base pass, moved or not; one more fails", () => {
  const once = `${off("landmines/no-test-doubles")}\nx();`;
  assert.deepEqual(
    raisedDisables([{ base: once, file: "a.ts", head: `y();\n${once}` }]),
    []
  );
  assert.deepEqual(
    raisedDisables([{ base: once, file: "a.ts", head: `${once}\n${once}` }]),
    [raisedMessage("a.ts", "1,3", "landmines/no-test-doubles", 2, 1)]
  );
});

test("lines are split on any line ending, and a NUL in a line hides nothing", () => {
  const head = `\0${off("landmines/no-test-doubles")}\r${off("landmines/no-fixed-sleep")}`;
  assert.equal(
    raisedDisables([{ base: undefined, file: "bin.ts", head }]).length,
    2
  );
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

// A repository whose branch adds disables every way a diff could hide one: in a file with a NUL
// (a binary diff), in a copy of a pinned file (a copy with no hunk, under `diff.renames=copies`),
// in a renamed file, at a path git quotes, and after two edits one line apart under settings that
// join them into one hunk with context. It also adds the pinned file itself, unchanged, whose
// disables are its authors'.
const branchy = mkdtempSync(path.join(tmpdir(), "lint-since-branchy-"));
afterAll(() => {
  rmSync(branchy, { force: true, recursive: true });
});
const inBranchy = (...args: string[]) =>
  execFileSync("git", ["-C", branchy, ...args], { encoding: "utf-8" });
const writeBranchy = (file: string, text: string | Buffer) => {
  mkdirSync(path.dirname(path.join(branchy, file)), { recursive: true });
  writeFileSync(path.join(branchy, file), text);
};
const pinnedPath =
  "packages/console-blocks/src/generated/dashboardblocks/table.tsx";
const pinnedBytes = readFileSync(pinnedPath);
const quoted = 'workers/gr\u00EBeter/a "b"\tc.ts';
inBranchy("init", "--quiet", "--initial-branch=main");
inBranchy("config", "user.email", "test@example.com");
inBranchy("config", "user.name", "test");
inBranchy("config", "diff.interHunkContext", "1");
inBranchy("config", "diff.context", "1");
inBranchy("config", "diff.renames", "copies");
writeBranchy("oxlint.config.ts", base.config);
writeBranchy(
  "lint-counts.json",
  counts({ "anti-slop/no-runtime-typeof": { "a.ts": 2 } })
);
writeBranchy("workers/x.tsx", "one\ntwo\nthree\nfour\n");
writeBranchy("workers/old.ts", "const a = 1;\nconst b = 2;\nconst c = 3;\n");
inBranchy("add", ".");
inBranchy("commit", "--quiet", "-m", "base");
inBranchy("switch", "--quiet", "-c", "branch");
writeBranchy("workers/x.tsx", "One\ntwo\nThree\nfour\n");
writeBranchy(
  "workers/greeter/test.ts",
  `${off("landmines/no-test-doubles", "next file")}\n`
);
writeBranchy(
  "workers/bin.ts",
  Buffer.from(`\0\n${off("landmines/no-test-doubles", "binary")}\n`)
);
writeBranchy(pinnedPath, pinnedBytes);
writeBranchy("workers-copy.ts", pinnedBytes);
inBranchy("mv", "workers/old.ts", "workers/new.ts");
writeBranchy(
  "workers/new.ts",
  `const a = 1;\nconst b = 2;\nconst c = 3;\n${off("landmines/no-test-doubles", "renamed")}\n`
);
writeBranchy(quoted, `${off("landmines/no-test-doubles", "quoted")}\n`);
inBranchy("add", ".");
inBranchy("commit", "--quiet", "-m", "branch");

test("disables are counted in whole files: binary, copied, renamed and quoted alike, under any git setting", () => {
  const { problems } = blessingsSince(branchy, "main", (file) =>
    readFileSync(path.join(branchy, file), "utf-8")
  );
  const copied = [...disablesIn(pinnedBytes.toString("utf-8"))];
  assert.ok(copied.length > 0, "the pinned file holds a disable");
  assert.deepEqual(
    problems.toSorted(),
    [
      raisedMessage("workers/bin.ts", "2", "landmines/no-test-doubles", 1, 0),
      raisedMessage(
        "workers/greeter/test.ts",
        "1",
        "landmines/no-test-doubles",
        1,
        0
      ),
      raisedMessage("workers/new.ts", "4", "landmines/no-test-doubles", 1, 0),
      raisedMessage(
        Buffer.from(quoted).toString("latin1"),
        "1",
        "landmines/no-test-doubles",
        1,
        0
      ),
      ...copied.map(([rule, lines]) =>
        raisedMessage("workers-copy.ts", lines.join(","), rule, lines.length, 0)
      ),
    ].toSorted()
  );
});
