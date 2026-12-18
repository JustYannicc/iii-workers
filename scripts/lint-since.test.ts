import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, test } from "vitest";

import { Link, repo } from "./gate-fixtures.ts";
import type { Change, Repo } from "./gate-fixtures.ts";
import {
  addedDirectives,
  blessings,
  blessingsSince,
  countsOf,
  directiveIsBlessable,
} from "./lint-since.ts";
import {
  CONFIG_BY_HAND,
  allowsIn,
  configTextProblems,
  resolveConfig,
} from "./oxlint-config.ts";
import type { Resolved } from "./oxlint-config.ts";
import { blessableRuleNames, directivesIn } from "./oxlint-directives.ts";
import { PINS_FILE, PIN_BY_HAND, sha256 } from "./pins.ts";

const counts = (entries: Record<string, Record<string, number>>) =>
  `${JSON.stringify(entries, null, 2)}\n`;

// The config of each repository below, loadable as oxlint loads one: landmines by its own path,
// since a throwaway repository has no node_modules.
const LANDMINES = createRequire(import.meta.url).resolve(
  "@interfere/landmines"
);
const config = (allow: Record<string, number>, offFor: readonly string[]) => `
const landmines = {
  "landmines/no-fixed-sleep": [
    "error",
    { allow: ${JSON.stringify(allow)} },
  ],
};
export default {
  jsPlugins: [{ name: "landmines", specifier: ${JSON.stringify(LANDMINES)} }],
  plugins: ["jsx-a11y"],
  overrides: [
    {
      files: ${JSON.stringify(offFor)},
      rules: { "landmines/no-test-doubles": "off" },
    },
  ],
  rules: {
    ...landmines,
    "jsx-a11y/no-autofocus": "error",
    "landmines/no-test-doubles": "error",
  },
};
`;

const base = {
  config: config({ "a.test.ts": 1 }, ["page.test.ts"]),
  counts: counts({ "anti-slop/no-runtime-typeof": { "a.ts": 2, "b.ts": 1 } }),
};

const configs = mkdtempSync(path.join(tmpdir(), "lint-since-configs-"));
afterAll(() => {
  rmSync(configs, { force: true, recursive: true });
});
/** `text` as oxlint resolves it. */
const resolved = (text: string): Resolved => {
  const loaded = resolveConfig(configs, text);
  if ("unreadable" in loaded) {
    throw new Error(loaded.unreadable);
  }
  return loaded.config;
};
const baseResolved = { config: resolved(base.config), counts: base.counts };

test("reads counts, and landmines' allow lists from the config as oxlint resolves it", () => {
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
    [...allowsIn(baseResolved.config).counts].map(([entry, count]) => [
      entry.split("\u0000"),
      count,
    ]),
    [[["landmines/no-fixed-sleep", "a.test.ts"], 1]]
  );
});

test("nothing raised, a count lowered, or a count moved to the file its code went to: passes", () => {
  assert.deepEqual(blessings(baseResolved, baseResolved), []);
  assert.deepEqual(
    blessings(baseResolved, {
      ...baseResolved,
      counts: counts({ "anti-slop/no-runtime-typeof": { "a.ts": 1 } }),
    }),
    []
  );
  assert.deepEqual(
    blessings(baseResolved, {
      ...baseResolved,
      counts: counts({
        "anti-slop/no-runtime-typeof": { "a.ts": 1, "b.ts": 1, "c.ts": 1 },
      }),
    }),
    []
  );
});

test("a count raised in lint-counts.json, or one for a new file, fails with its fix", () => {
  const raised = blessings(baseResolved, {
    ...baseResolved,
    counts: counts({ "anti-slop/no-runtime-typeof": { "a.ts": 3, "b.ts": 1 } }),
  });
  assert.equal(raised.length, 1);
  assert.match(
    raised[0] ?? "",
    /^a\.ts: anti-slop\/no-runtime-typeof is counted 3 in lint-counts\.json here and 2 at the merge base\. Fix the finding/u
  );
  const added = blessings(baseResolved, {
    ...baseResolved,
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
  const problems = blessings(baseResolved, {
    ...baseResolved,
    config: resolved(
      config({ "a.test.ts": 2, "b.test.ts": 1 }, [
        "page.test.ts",
        "other.test.ts",
      ])
    ),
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
    /^oxlint\.config\.ts: an override makes landmines\/no-test-doubles off for \*\*\/page\.test\.ts, \*\*\/other\.test\.ts here and not at the merge base/u
  );
});

const BLESSABLE_NAMES = new Set([
  "jsx-a11y/no-autofocus",
  "landmines/no-test-doubles",
]);
const enabledForDirectiveTests = new Set([
  "jsx_a11y/no-autofocus",
  "landmines/no-test-doubles",
  "no-console",
]);
const configuredForDirectiveTests = new Set([
  "jsx-a11y",
  "landmines",
  "typescript",
]);
const blessableId = (rule: string) => BLESSABLE_NAMES.has(rule);
const blessable = (rule: string) =>
  directiveIsBlessable(
    rule,
    enabledForDirectiveTests,
    configuredForDirectiveTests,
    blessableId
  );

test("an added comment that turns a landmines or a counted preset rule off fails; one for another rule passes", () => {
  const head = directivesIn(
    "x.test.ts",
    [
      "// oxlint-disable-next-line landmines/no-test-doubles -- swaps a global",
      'Reflect.set(globalThis, "x", 1);',
      "// oxlint-disable-next-line no-await-in-loop -- one message at a time",
      "const y = 2; // oxlint-disable-line jsx-a11y/no-autofocus, eslint/no-console",
    ].join("\n")
  );
  assert.deepEqual(addedDirectives("x.test.ts", [], head, blessable), [
    "x.test.ts:1: a comment turns no-test-doubles off on the next line here and not at the merge base. Fix the finding instead of turning the rule off.",
    "x.test.ts:4: a comment turns no-autofocus off on its line here and not at the merge base. Fix the finding instead of turning the rule off.",
  ]);
});

test("a bare rule resolves only to configured plugins, a known prefix stays exact, and an unknown prefix falls back by name", () => {
  for (const comment of [
    "// oxlint-disable-next-line no-test-doubles",
    "// oxlint-disable-next-line whatever/no-test-doubles",
    "// eslint-disable-next-line landmines/no-test-doubles",
    "/* ESLINT-DISABLE-LINE @landmines/no-test-doubles */",
    "// oxlint-disable-next-line no-console,no-test-doubles--why",
    "// oxlint-disable",
  ]) {
    assert.equal(
      addedDirectives("x.ts", [], directivesIn("x.ts", comment), blessable)
        .length,
      1,
      comment
    );
  }
});

test("as many of the same disable as at the merge base pass, one more fails, and an enable taken from a range fails", () => {
  const one = directivesIn(
    "x.ts",
    "// oxlint-disable-next-line landmines/no-test-doubles -- a\nf();\n"
  );
  const two = directivesIn(
    "x.ts",
    "f();\n// oxlint-disable-next-line landmines/no-test-doubles -- a\nf();\n// oxlint-disable-next-line landmines/no-test-doubles -- b\nf();\n"
  );
  assert.deepEqual(addedDirectives("x.ts", one, one, blessable), []);
  assert.match(
    addedDirectives("x.ts", one, two, blessable)[0] ?? "",
    /^x\.ts:2,4: .*, 1 more than at the merge base/u
  );
  const range = directivesIn(
    "x.ts",
    "/* oxlint-disable no-test-doubles */\nf();\n/* oxlint-enable no-test-doubles */\nf();\n"
  );
  const open = directivesIn(
    "x.ts",
    "/* oxlint-disable no-test-doubles */\nf();\nf();\n"
  );
  // The range now covers more, and the enable that ended it is gone: both are said.
  assert.match(
    addedDirectives("x.ts", range, open, blessable).join("\n"),
    /over code it did not cover at the merge base[\s\S]*back on is gone/u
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
  const { problems } = blessingsSince(repository, "main", {
    blessable: blessableId,
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /^b\.ts: /u);
});

// The cases a diff got wrong: each repository has a merge base on main with counts, a config and
// a vendored file pinned for its own disable comment, and a branch on top.
const VENDORED = "vendor/table.tsx";
const VENDORED_TEXT = [
  "export const a = 1;",
  "export const b = 2;",
  "// oxlint-disable-next-line jsx-a11y/no-autofocus -- theirs",
  "export const field = <input autoFocus />;",
  "export const c = 3;",
  "export const d = 4;",
  "",
].join("\n");
const pinsFor = (text: string) =>
  `${JSON.stringify({
    [VENDORED]: {
      sha256: sha256(Buffer.from(text)),
      skips: ["lint directives"],
    },
  })}\n`;
const MAIN = {
  [PINS_FILE]: pinsFor(VENDORED_TEXT),
  [VENDORED]: VENDORED_TEXT,
  "lint-counts.json": base.counts,
  "oxlint.config.ts": base.config,
} satisfies Record<string, Change>;
const DISABLE = "// oxlint-disable-next-line landmines/no-test-doubles -- x";

const repos: Repo[] = [];
afterAll(() => {
  for (const each of repos) {
    each.remove();
  }
});

/** What `pnpm lint:counts --since main` finds on a branch that makes `change` to MAIN. */
const since = (
  change: Record<string, Change>,
  {
    gitConfig = {},
    folder,
    onMain = {},
  }: {
    readonly gitConfig?: Record<string, string>;
    readonly folder?: string;
    readonly onMain?: Record<string, Change>;
  } = {}
): string[] => {
  const made = repo(folder);
  repos.push(made);
  for (const [key, value] of Object.entries(gitConfig)) {
    made.git("config", key, value);
  }
  made.commit({ ...MAIN, ...onMain });
  made.git("switch", "--quiet", "-c", "branch");
  const head = made.commit(change);
  return blessingsSince(made.root, "main", {
    blessable: blessableId,
    head,
  }).problems;
};

const isReactOnlyRule = (rule: string): boolean =>
  rule === "react/no-namespace";

const lintManifest = (override: string, other: string) =>
  `${JSON.stringify({
    pnpm: { overrides: { ultracite: override, unrelated: other } },
  })}\n`;

const lintLock = (ultracite: string, integrity: string, unrelated: string) =>
  `---
lockfileVersion: '9.0'
importers:
  .:
    packageManagerDependencies:
      pnpm:
        specifier: 12.26.0
        version: 12.26.0
packages: {}
snapshots: {}
---
lockfileVersion: '9.0'
importers:
  .:
    devDependencies:
      ultracite:
        specifier: ${ultracite}
        version: ${ultracite}
packages:
  ultracite@${ultracite}:
    resolution:
      integrity: ${integrity}
  unrelated@${unrelated}:
    resolution:
      integrity: sha512-unrelated
snapshots:
  ultracite@${ultracite}: {}
  unrelated@${unrelated}: {}
`;

test("lint package lock changes require a hand read, while unrelated lock changes pass", () => {
  const baseLock = lintLock("8.3.2", "sha512-old", "1.0.0");
  const unrelated = since(
    { "pnpm-lock.yaml": lintLock("8.3.2", "sha512-old", "2.0.0") },
    { onMain: { "pnpm-lock.yaml": baseLock } }
  );
  assert.deepEqual(unrelated, []);

  const version = since(
    { "pnpm-lock.yaml": lintLock("8.3.3", "sha512-new", "1.0.0") },
    { onMain: { "pnpm-lock.yaml": baseLock } }
  );
  assert.ok(
    version.some((line) => line.includes(CONFIG_BY_HAND)),
    version.join("\n")
  );

  const integrity = since(
    { "pnpm-lock.yaml": lintLock("8.3.2", "sha512-new", "1.0.0") },
    { onMain: { "pnpm-lock.yaml": baseLock } }
  );
  assert.ok(
    integrity.some((line) => line.includes(CONFIG_BY_HAND)),
    integrity.join("\n")
  );

  const override = since(
    { "package.json": lintManifest("8.3.3", "2.0.0") },
    { onMain: { "package.json": lintManifest("8.3.2", "1.0.0") } }
  );
  assert.ok(
    override.some((line) => line.includes(CONFIG_BY_HAND)),
    override.join("\n")
  );

  const patchManifest = `${JSON.stringify({
    pnpm: {
      patchedDependencies: {
        "ultracite@8.3.2": "patches/ultracite.patch",
      },
    },
  })}\n`;
  const patch = since(
    { "patches/ultracite.patch": "changed\n" },
    {
      onMain: {
        "package.json": patchManifest,
        "patches/ultracite.patch": "original\n",
      },
    }
  );
  assert.ok(
    patch.some((line) => line.includes(CONFIG_BY_HAND)),
    patch.join("\n")
  );
});

const only = (found: readonly string[], file: string) =>
  found.filter(
    (line) => line.startsWith(`${file}:`) || line.startsWith(`${file}: `)
  );

const interHunk = since(
  {
    [PINS_FILE]: pinsFor(
      VENDORED_TEXT.replace("a = 1", "a = 10").replace("c = 3", "c = 30")
    ),
    [VENDORED]: VENDORED_TEXT.replace("a = 1", "a = 10").replace(
      "c = 3",
      "c = 30"
    ),
    "vendor/zz.test.ts": `${DISABLE}\nf();\n`,
  },
  { gitConfig: { "diff.interHunkContext": "1" } }
);

test("case 9: a vendored file's edits, however a diff would join them, hide nothing in the next file", () => {
  // The vendored file's own comment covers the code it covered, so only its changed pin (an
  // pull request merged by hand) and the next file's comment are findings.
  assert.deepEqual(interHunk, [
    `scripts/pinned-files.json gained or changed an entry for vendor/table.tsx, which lets nothing through until main has it. Fix: take the entry out; or, for vetted third-party bytes, ${PIN_BY_HAND}.`,
    "vendor/zz.test.ts:1: a comment turns no-test-doubles off on the next line here and not at the merge base. Fix the finding instead of turning the rule off.",
  ]);
});

const withNul = since(
  { "src/nul.ts": `const a = "\0";\n${DISABLE}\nf();\n` },
  { onMain: { "src/nul.ts": "const a = 1;\n" } }
);

test("case 10: a file of ours with a NUL byte in it is read, not passed over as binary", () => {
  assert.match(
    withNul[0] ?? "",
    /^src\/nul\.ts:2: a comment turns no-test-doubles off/u
  );
});

const copied = since(
  { "src/table.tsx": VENDORED_TEXT },
  { gitConfig: { "diff.renames": "copies" } }
);
const OURS = `${DISABLE}\nf();\n${"g();\n".repeat(20)}`;
const copiedOurs = since(
  { "src/a.ts": `${OURS}h();\n`, "src/b.ts": OURS },
  { gitConfig: { "diff.renames": "copies" }, onMain: { "src/a.ts": OURS } }
);

test("case 11: an exact copy, of a pinned file or of ours, is a file of ours whose comments are all new", () => {
  assert.deepEqual(copied, [
    "src/table.tsx:3: a comment turns no-autofocus off on the next line here and not at the merge base. Fix the finding instead of turning the rule off.",
  ]);
  // A diff that finds copies shows this one as copied whole, with no line added.
  assert.deepEqual(copiedOurs, [
    "src/b.ts:1: a comment turns no-test-doubles off on the next line here and not at the merge base. Fix the finding instead of turning the rule off.",
  ]);
});

const OLD = `${DISABLE}\nf();\n${"g();\n".repeat(20)}`;
const renamed = since(
  { "src/new.ts": `${OLD}${DISABLE}\nh();\n`, "src/old.ts": null },
  { onMain: { "src/old.ts": OLD } }
);

test("case 12: a renamed file is not followed: every comment in it is new", () => {
  assert.match(
    renamed[0] ?? "",
    /^src\/new\.ts:1,23: a comment turns no-test-doubles off on the next line here and not at the merge base/u
  );
  assert.equal(renamed.length, 1);
});

const QUOTED = ["src/dé.test.ts", 'src/a"b.test.ts', "src/a\tb.test.ts"];
const quoted = since(
  Object.fromEntries(QUOTED.map((file) => [file, `${DISABLE}\nf();\n`]))
);

test("case 13: a path git would quote is named exactly as it is", () => {
  for (const file of QUOTED) {
    assert.equal(only(quoted, file).length, 1, `${file}\n${quoted.join("\n")}`);
  }
});

const inDemo = since(
  { "src/e.test.ts": `${DISABLE}\nf();\n` },
  { folder: "démo" }
);

test("case 14: a checkout in a folder named beyond ASCII reads the same", () => {
  assert.equal(only(inDemo, "src/e.test.ts").length, 1, inDemo.join("\n"));
});

const nameOnly = since({
  "src/b.test.ts":
    "// oxlint-disable-next-line no-test-doubles\nf();\n// oxlint-disable\ng();\n",
});

test("a rule named without its plugin, or no rule at all, is read as oxlint reads it", () => {
  assert.deepEqual(nameOnly, [
    "src/b.test.ts:1: a comment turns no-test-doubles off on the next line here and not at the merge base. Fix the finding instead of turning the rule off.",
    "src/b.test.ts:3: a comment turns every rule off from there on here and not at the merge base. Fix the finding instead of turning the rule off.",
  ]);
});

const carriage = since({
  "src/cr.tsx":
    "/* oxlint-disable\r jsx-a11y/no-autofocus */\nexport const x = <input autoFocus />;\n",
});

test("case 15: a disable whose rules come after a carriage return is read", () => {
  assert.deepEqual(carriage, [
    "src/cr.tsx:1: a comment turns no-autofocus off from there on here and not at the merge base. Fix the finding instead of turning the rule off.",
  ]);
});

const widened = since(
  { "src/n.ts": "/* oxlint-disable landmines/no-test-doubles */\nf();\n" },
  { onMain: { "src/n.ts": `${DISABLE}\nf();\n` } }
);

test("case 16: a next-line disable made file-wide is a new disable", () => {
  assert.deepEqual(widened, [
    "src/n.ts:1: a comment turns no-test-doubles off from there on here and not at the merge base. Fix the finding instead of turning the rule off.",
  ]);
});

const unquoted = since(
  { "src/s.ts": `\n${DISABLE}\nf();\n\n` },
  { onMain: { "src/s.ts": `const s = \`\n${DISABLE}\nf();\n\`;\n` } }
);

test("case 17: example text in a string is no comment, and becomes one when the string goes", () => {
  assert.deepEqual(unquoted, [
    "src/s.ts:2: a comment turns no-test-doubles off on the next line here and not at the merge base. Fix the finding instead of turning the rule off.",
  ]);
});

const linkToCode = since({ "src/alias.tsx": new Link(`../${VENDORED}`) });
const MORE = VENDORED_TEXT.replace(
  "export const d",
  `${DISABLE}\nexport const d`
);
const vendorChanged = since({ [VENDORED]: MORE });
const vendorRepinned = since({ [PINS_FILE]: pinsFor(MORE), [VENDORED]: MORE });

test("case 7, in lint: a new link to code is a finding; a pinned file counts only with its pinned bytes", () => {
  assert.match(linkToCode[0] ?? "", /^src\/alias\.tsx: a link to code/u);
  assert.equal(linkToCode.length, 1);
  assert.deepEqual(
    since({ [VENDORED]: VENDORED_TEXT, "README.md": "x\n" }),
    []
  );
  // A comment added to a vendored file counts unless its pin is for exactly the new bytes.
  assert.match(
    vendorChanged[0] ?? "",
    /^vendor\/table\.tsx:6: a comment turns no-test-doubles off/u
  );
  // A pin the branch changes is not trusted on it (finding 2): the comment counts, and the changed
  // pin is a finding of its own, saying the pull request is merged by hand.
  assert.match(
    vendorRepinned.join("\n"),
    /vendor\/table\.tsx:6: a comment turns no-test-doubles off/u
  );
  assert.match(
    vendorRepinned.join("\n"),
    /scripts\/pinned-files\.json gained or changed an entry for vendor\/table\.tsx, which lets nothing through/u
  );
});

// Finding 2, its other half: a pin the branch adds is not trusted either.
const NEW_VENDORED = "vendor/new.tsx";
const addsLintPin = since({
  [NEW_VENDORED]: VENDORED_TEXT,
  [PINS_FILE]: `${JSON.stringify({
    [NEW_VENDORED]: {
      sha256: sha256(Buffer.from(VENDORED_TEXT)),
      skips: ["lint directives"],
    },
    [VENDORED]: {
      sha256: sha256(Buffer.from(VENDORED_TEXT)),
      skips: ["lint directives"],
    },
  })}\n`,
});

test("finding 2: a pin the branch adds lets nothing through, and says the pull request is merged by hand", () => {
  assert.deepEqual(addsLintPin, [
    `scripts/pinned-files.json gained or changed an entry for vendor/new.tsx, which lets nothing through until main has it. Fix: take the entry out; or, for vetted third-party bytes, ${PIN_BY_HAND}.`,
    "vendor/new.tsx:3: a comment turns no-autofocus off on the next line here and not at the merge base. Fix the finding instead of turning the rule off.",
  ]);
});

// Finding 3: a config oxlint would find in a folder turns rules off there.
const nestedJson = since({ "src/.oxlintrc.json": "{}\n" });
const nestedJsonc = since({ "src/deep/.oxlintrc.jsonc": "{}\n" });
const nestedTs = since({ "src/oxlint.config.mts": "export default {};\n" });
const nestedKept = since(
  { "src/x.ts": "f();\n" },
  { onMain: { "src/.oxlintrc.json": "{}\n" } }
);
const nestedChanged = since(
  { "src/.oxlintrc.json": '{ "rules": {} }\n' },
  { onMain: { "src/.oxlintrc.json": "{}\n" } }
);

test("finding 3: a nested oxlint config fails unless the merge base has it unchanged", () => {
  for (const [found, file] of [
    [nestedJson, "src/.oxlintrc.json"],
    [nestedJsonc, "src/deep/.oxlintrc.jsonc"],
    [nestedTs, "src/oxlint.config.mts"],
    [nestedChanged, "src/.oxlintrc.json"],
  ] as const) {
    assert.deepEqual(
      found,
      [
        `${file}: an oxlint config besides the root's oxlint.config.ts, new or changed since the merge base. oxlint reads it for its folder, where it can turn any rule off. Fix: put what it says in oxlint.config.ts.`,
      ],
      file
    );
  }
  assert.deepEqual(nestedKept, []);
});

// Finding 4: a disable is keyed by the code it covers, so moving one onto new code fails.
const SLEEP = "// oxlint-disable-next-line landmines/no-test-doubles -- x";
const movedNextLine = since(
  { "src/m.ts": `f();\n${SLEEP}\ng();\n` },
  { onMain: { "src/m.ts": `${SLEEP}\nf();\ng();\n` } }
);
const RANGE = "/* oxlint-disable no-test-doubles */";
const END = "/* oxlint-enable no-test-doubles */";
const movedEnable = since(
  { "src/r.ts": `${RANGE}\nf();\ng();\n${END}\nh();\n` },
  { onMain: { "src/r.ts": `${RANGE}\nf();\n${END}\ng();\nh();\n` } }
);
const reformatted = since(
  { "src/w.ts": `${SLEEP}\n  f(a, b);\n${RANGE}\n\tg( c );\n${END}\n` },
  { onMain: { "src/w.ts": `${SLEEP}\nf( a,b );\n${RANGE}\ng(c);\n${END}\n` } }
);
const fileWide = since(
  { "src/f.ts": `${RANGE}\nf();\ng();\n` },
  { onMain: { "src/f.ts": `${RANGE}\nf();\n` } }
);
const aboveFileWide = since(
  { "src/f.ts": `h();\n${RANGE}\nf();\n` },
  { onMain: { "src/f.ts": `${RANGE}\nf();\n` } }
);

test("finding 4: a next-line disable moved onto other code fails", () => {
  assert.equal(movedNextLine.length, 1, movedNextLine.join("\n"));
  assert.match(
    movedNextLine[0] ?? "",
    /^src\/m\.ts:2: a comment turns no-test-doubles off on the next line here, over code it did not cover at the merge base/u
  );
});

test("finding 4: an enable moved so the range covers more code fails", () => {
  assert.equal(movedEnable.length, 1, movedEnable.join("\n"));
  assert.match(
    movedEnable[0] ?? "",
    /^src\/r\.ts:1: a comment turns no-test-doubles off from there on here, over code it did not cover at the merge base/u
  );
});

test("finding 4: whitespace reformatted under a disable passes", () => {
  assert.deepEqual(reformatted, []);
});

test("finding 4: a range with no enable covers the rest of the file, so new code under it fails", () => {
  assert.equal(fileWide.length, 1, fileWide.join("\n"));
  assert.match(fileWide[0] ?? "", /^src\/f\.ts:1: /u);
  // Code above it is not under it.
  assert.deepEqual(aboveFileWide, []);
});

// Finding 5: a tracked file a .gitignore names is one oxlint never lints.
const hidden = since(
  { "src/.gitignore": "hidden.ts\n" },
  { onMain: { "src/hidden.ts": "f();\n" } }
);

test("finding 5: a tracked file oxlint would lint that a .gitignore hides fails", () => {
  assert.deepEqual(hidden, [
    "src/hidden.ts: tracked, and ignored by a .gitignore, so oxlint never lints it. Fix: take it out of the .gitignore.",
  ]);
});

// Nit: the rules a disable may not name are those of the merge base's config and the head's, so a
// change that drops a plugin from the config cannot also bless its rules.
const plugins = mkdtempSync(path.join(tmpdir(), "lint-plugin-"));
afterAll(() => {
  rmSync(plugins, { force: true, recursive: true });
});
const plugin = path.join(plugins, "plugin.mjs");
writeFileSync(
  plugin,
  'export default { meta: { name: "landmines" }, rules: { "made-up-rule": { create: () => ({}) } } };\n'
);
const unionNames = await blessableRuleNames(
  path.resolve(import.meta.dirname, ".."),
  `export default { jsPlugins: [{ name: "landmines", specifier: ${JSON.stringify(plugin)} }] };\n`
);

test("nit: the blessable rule names are the union of the merge base's config and the head's", () => {
  assert.ok(unionNames.has("landmines/made-up-rule"));
  assert.ok(unionNames.has("landmines/no-test-doubles"));
});

test("a TypeScript rule with the same bare name as React does not inherit React's bypass", () => {
  const rules = new Set(["react/no-namespace", "typescript/no-namespace"]);
  const enabledPlugins = new Set(["react", "typescript"]);
  assert.equal(
    directiveIsBlessable(
      "typescript/no-namespace",
      rules,
      enabledPlugins,
      isReactOnlyRule
    ),
    false
  );
  assert.equal(
    directiveIsBlessable(
      "no-namespace",
      rules,
      enabledPlugins,
      isReactOnlyRule
    ),
    true
  );
  assert.equal(
    directiveIsBlessable(
      "no-namespace",
      new Set(["typescript/no-namespace"]),
      enabledPlugins,
      isReactOnlyRule
    ),
    false
  );
});

// Blocker 1: oxlint.config.ts is compared as oxlint resolves it, so what its TypeScript builds
// counts as much as what it spells out. Each branch also adds a fixed sleep the change would hide.
const SLEEPER = {
  "scripts/zz-sleep.test.ts": "await sleep(1000);\n",
};
const withConfig = (text: string) =>
  since({ ...SLEEPER, "oxlint.config.ts": text });
const baseRules =
  '  rules: {\n    ...landmines,\n    "jsx-a11y/no-autofocus": "error",\n    "landmines/no-test-doubles": "error",\n  },';
const configWith = (from: string, to: string) => {
  assert.ok(base.config.includes(from), from);
  return base.config.replace(from, to);
};
const configFindings = (found: readonly string[]) =>
  found.filter((line) => line.startsWith("oxlint.config.ts: "));
const semanticConfigFindings = (found: readonly string[]) =>
  configFindings(found).filter((line) => !line.includes(CONFIG_BY_HAND));

const ignored = withConfig(
  configWith(
    "export default {",
    'export default {\n  ignorePatterns: ["scripts/zz-*.ts"],'
  )
);
const spreadOff = withConfig(
  configWith(
    "export default {",
    'const quiet = { "landmines/no-fixed-sleep": "off" } as const;\nexport default {'
  ).replace(
    baseRules,
    baseRules.replace("    ...landmines,", "    ...landmines,\n    ...quiet,")
  )
);
const variableFiles = withConfig(
  configWith(
    "export default {",
    'const SCRATCH = ["scripts/zz-*.ts"];\nexport default {'
  ).replace(
    "  ],\n  rules:",
    '    { files: SCRATCH, rules: { "landmines/no-fixed-sleep": "off" } },\n  ],\n  rules:'
  )
);
const warned = withConfig(
  configWith(
    '"landmines/no-test-doubles": "error"',
    '"landmines/no-test-doubles": "warn"'
  )
);
const summed = withConfig(
  configWith(
    '{ allow: {"a.test.ts":1} }',
    '{ allow: { "a.test.ts": 1 + 5, ...{ "scripts/zz-sleep.test.ts": 1 } } }'
  )
);

test("blocker 1: a glob added to ignorePatterns fails", () => {
  assert.ok(
    configFindings(ignored).some((line) => line.includes(CONFIG_BY_HAND))
  );
  assert.deepEqual(semanticConfigFindings(ignored), [
    "oxlint.config.ts: ignorePatterns has scripts/zz-*.ts here and not at the merge base, so oxlint lints no file it matches. Fix: lint those files.",
  ]);
});

test("blocker 1: a rule turned off in a const spread into rules fails", () => {
  assert.ok(
    configFindings(spreadOff).some((line) => line.includes(CONFIG_BY_HAND))
  );
  assert.deepEqual(semanticConfigFindings(spreadOff), [
    "oxlint.config.ts: landmines/no-fixed-sleep is off for every file here and an error at the merge base. Fix the finding instead of turning the rule off.",
  ]);
});

test("blocker 1: an override whose files are a variable fails", () => {
  assert.ok(
    configFindings(variableFiles).some((line) => line.includes(CONFIG_BY_HAND))
  );
  assert.deepEqual(semanticConfigFindings(variableFiles), [
    "oxlint.config.ts: an override makes landmines/no-fixed-sleep off for scripts/zz-*.ts here and not at the merge base. Fix the finding instead of turning the rule off.",
  ]);
});

test("blocker 1: a rule made a warning, which ultracite check passes, fails", () => {
  assert.ok(
    configFindings(warned).some((line) => line.includes(CONFIG_BY_HAND))
  );
  assert.deepEqual(semanticConfigFindings(warned), [
    "oxlint.config.ts: landmines/no-test-doubles is a warning (which `pnpm check` passes) for every file here and an error at the merge base. Fix the finding instead of turning the rule off.",
  ]);
});

test("blocker 1: an allow count raised through a sum or a spread fails", () => {
  const raised = summed.filter((line) => line.includes("a landmines allow"));
  assert.equal(raised.length, 2, summed.join("\n"));
  assert.match(
    raised.join("\n"),
    /^a\.test\.ts: landmines\/no-fixed-sleep is counted 6 in a landmines allow here and 1/mu
  );
  assert.match(
    raised.join("\n"),
    /^scripts\/zz-sleep\.test\.ts: landmines\/no-fixed-sleep is counted \(1\)/mu
  );
});

// Without the plugin its rules cannot be named either, or oxlint refuses the config.
const dropped = withConfig("export default { rules: {} };\n");
const strengthened = since({
  "oxlint.config.ts": base.config.replace(
    "  ],\n  rules:",
    '    { files: ["page.test.ts"], rules: { "landmines/no-test-doubles": "error" } },\n  ],\n  rules:'
  ),
});
const lowered = since({
  "oxlint.config.ts": configWith(
    '{ allow: {"a.test.ts":1} }',
    '{ allow: {"a.test.ts":0} }'
  ),
});
const removedAllow = withConfig(
  configWith('{ allow: {"a.test.ts":1} }', "{ allow: {} }")
);
const urlProbe = withConfig(
  configWith(
    baseRules,
    `rules: {
      ...landmines,
      ...(import.meta.url.includes(".oxlint-config-") ? {} : { "landmines/no-fixed-sleep": "off" }),
      "landmines/no-test-doubles": "error",
    },`
  )
);
const unresolvable = since({
  "oxlint.config.ts": 'import "./not-here.ts";\nexport default {};\n',
});

test("blocker 1: a plugin dropped, or a config oxlint cannot resolve, fails; a numeric allow count lowered passes", () => {
  assert.ok(
    configFindings(dropped).some(
      (line) =>
        /^oxlint\.config\.ts: the JavaScript plugin .*landmines.* is loaded at the merge base and not here/u.test(
          line
        ) && line.endsWith(`Fix: keep it; or, to drop it, ${CONFIG_BY_HAND}.`)
    ),
    dropped.join("\n")
  );
  assert.deepEqual(lowered, []);
  assert.deepEqual(
    configTextProblems(
      base.config,
      base.config.replace('"a.test.ts":1', '"a.test.ts":0')
    ),
    []
  );
  assert.ok(
    configTextProblems(base.config, `${base.config}\n// changed text\n`).some(
      (line) => line.includes(CONFIG_BY_HAND)
    )
  );
  assert.ok(
    configFindings(removedAllow).some((line) => line.includes(CONFIG_BY_HAND)),
    removedAllow.join("\n")
  );
  assert.ok(
    configFindings(unresolvable).some((line) =>
      line.includes("could not resolve")
    ),
    unresolvable.join("\n")
  );
  assert.match(
    configFindings(unresolvable).find((line) =>
      line.includes("could not resolve")
    ) ?? "",
    /^oxlint\.config\.ts: oxlint could not resolve it at the head/u
  );
  assert.equal(
    configFindings(strengthened).filter((line) => line.includes(CONFIG_BY_HAND))
      .length,
    1
  );
  assert.deepEqual(semanticConfigFindings(strengthened), []);
  assert.ok(
    configFindings(urlProbe).some((line) => line.includes(CONFIG_BY_HAND)),
    urlProbe.join("\n")
  );
  assert.ok(
    configFindings(urlProbe).some((line) =>
      line.includes("no-fixed-sleep is off")
    ),
    urlProbe.join("\n")
  );
});

test("blocker 1: lowering the real satisfies-wrapped allow count passes and its other edits fail", () => {
  const head = readFileSync(
    new URL("../oxlint.config.ts", import.meta.url),
    "utf-8"
  );
  const current = '"scripts/check-public.test.ts": 6';
  assert.equal(head.split(current).length, 2);
  const baseText = head.replace(current, '"scripts/check-public.test.ts": 7');
  const raised = baseText.replace(
    '"scripts/check-public.test.ts": 7',
    '"scripts/check-public.test.ts": 8'
  );
  const added = baseText.replace(
    '"scripts/check-public.test.ts": 7,',
    '"scripts/check-public.test.ts": 7,\n        "scripts/another.test.ts": 1,'
  );

  assert.deepEqual(configTextProblems(baseText, head), []);
  assert.ok(
    configTextProblems(baseText, raised).some((line) =>
      line.includes(CONFIG_BY_HAND)
    )
  );
  assert.ok(
    configTextProblems(baseText, added).some((line) =>
      line.includes(CONFIG_BY_HAND)
    )
  );
  assert.ok(
    configTextProblems(baseText, `${baseText}\n// changed text\n`).some(
      (line) => line.includes(CONFIG_BY_HAND)
    )
  );
});

// A change this check cannot judge (a rule's options, env, globals, settings) is no weakening it can
// name, so the finding says how such a pull request is merged: by hand, after an independent read.
const optioned = withConfig(
  configWith(
    '{ allow: {"a.test.ts":1} }',
    '{ allow: {"a.test.ts":1}, extra: true }'
  )
);
const withEnv = withConfig(
  configWith("export default {", "export default {\n  env: { browser: true },")
);

test("a lint configuration change it cannot judge says the pull request is merged by hand", () => {
  const optionLines = configFindings(optioned).filter((line) =>
    line.includes("options differ")
  );
  assert.equal(optionLines.length, 1, optioned.join("\n"));
  assert.ok(
    (optionLines[0] ?? "").endsWith(
      `Fix: leave them as they were; or, to change them, ${CONFIG_BY_HAND}.`
    ),
    optionLines[0]
  );
  const envLines = configFindings(withEnv).filter((line) =>
    line.startsWith("oxlint.config.ts: its env differ")
  );
  assert.equal(envLines.length, 1, withEnv.join("\n"));
  assert.ok((envLines[0] ?? "").includes(CONFIG_BY_HAND), envLines[0]);
  assert.equal(
    CONFIG_BY_HAND,
    "this pull request changes lint configuration: send its number and head for an independent read; it is merged by hand (AGENTS.md)"
  );
});

// Should-fix 2: oxlint's default ignore file hides what it names from a lint run without the flags.
const eslintIgnored = since({
  ".eslintignore": "scripts/zz-*.ts\n",
  ...SLEEPER,
});

test("should-fix 2: a new .eslintignore fails", () => {
  assert.deepEqual(only(eslintIgnored, ".eslintignore"), [
    ".eslintignore: an .eslintignore, new or changed since the merge base. oxlint skips every file it names when it runs without --ignore-path. Fix: lint those files, and take it out.",
  ]);
});
