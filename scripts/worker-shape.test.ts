import assert from "node:assert/strict";
import { test } from "node:test";

import {
  directiveProblems,
  effectSuppressionProblems,
} from "./lint-directives.ts";
import {
  readmeProblems as readmeFixes,
  skillProblems as skillFixes,
  unknownIds as unknownIdFixes,
} from "./worker-docs.ts";
import {
  engineRange,
  functionProblems as functionFixes,
  manifestProblems as manifestFixes,
  permissionProblems as permissionFixes,
  tsconfigChain,
  tsconfigProblems as tsconfigFixes,
  unnamedProjects as unnamedProjectFixes,
  TYPECHECK,
} from "./worker-shape.ts";
import type { LoadedTsconfig, Registered } from "./worker-shape.ts";

/** Every problem says its fix; the tests compare what comes before it. */
const problemsOf =
  <A extends unknown[]>(rule: (...args: A) => string[]) =>
  (...args: A): string[] =>
    rule(...args).map((line) => {
      assert.match(line, /\. Fix: \S/u, `no fix in: ${line}`);
      return line.slice(0, line.indexOf(". Fix: "));
    });
const functionProblems = problemsOf(functionFixes);
const manifestProblems = problemsOf(manifestFixes);
const permissionProblems = problemsOf(permissionFixes);
const skillProblems = problemsOf(skillFixes);
const unknownIds = problemsOf(unknownIdFixes);
const readmeProblems = problemsOf(readmeFixes);
const tsconfigProblems = problemsOf(tsconfigFixes);
const unnamedProjects = problemsOf(unnamedProjectFixes);

const fn = (id: string, extra: Partial<Registered> = {}): Registered => ({
  description: "Does one thing.",
  hidden: false,
  id,
  private: false,
  requestFormat: { type: "object" },
  responseFormat: { type: "object" },
  ...extra,
});

const pkg = {
  exports: { "./contracts": "./src/contracts.ts" },
  license: "Apache-2.0",
  name: "notes",
  scripts: { typecheck: TYPECHECK },
  version: "0.1.0",
};
const manifest = `iii: v1
name: notes
language: javascript
description: Keeps notes.
deploy: bundle
manifest: package.json
license: Apache-2.0
repo: https://example.org/notes
tags:
  - notes
scripts:
  start: node dist/index.js
iii_engine_version: ">=0.27.0 <0.28.0"
`;

await test("the engine range is the pinned SDK's minor", () => {
  assert.equal(engineRange("0.27.1"), ">=0.27.0 <0.28.0");
});

await test("a manifest in iii's shape passes", () => {
  assert.deepEqual(manifestProblems(manifest, pkg, engineRange("0.27.1")), []);
});

await test("a manifest fails on what the registry refuses or iii does not know", () => {
  const broken = manifest
    .replace("  start: node dist/index.js", "  setup: make")
    .replace("tags:\n  - notes\n", "tags: []\nflavour: mint\n");
  const problems = manifestProblems(broken, pkg, engineRange("0.27.1"));
  assert.ok(problems.some((line) => line.includes("no scripts.start")));
  assert.ok(problems.some((line) => line.includes("scripts.setup")));
  assert.ok(problems.some((line) => line.includes("tags")));
  assert.ok(problems.some((line) => line.includes("key flavour")));
});

await test("the typecheck script is tsc on the worker's projects, as every branch has it", () => {
  const engine = engineRange("0.27.1");
  const withScript = (typecheck: string) =>
    manifestProblems(manifest, { ...pkg, scripts: { typecheck } }, engine);
  assert.deepEqual(withScript("tsc --noEmit -p tsconfig.json"), []);
  assert.deepEqual(
    withScript(`${TYPECHECK} && tsc --noEmit -p ui/tsconfig.json`),
    []
  );
  for (const script of [
    "effect-tsgo tsrs --noEmit -p tsconfig.json",
    `${TYPECHECK} && tsc --noEmit -p ../other/tsconfig.json`,
    "tsc --noEmit -p ui/tsconfig.json",
    "",
  ]) {
    assert.deepEqual(withScript(script), [
      "package.json typecheck is not `tsc --noEmit -p <tsconfig>`, so pnpm typecheck finds no project of it to check with tsc and tsrs",
    ]);
  }
});

await test("every project of a worker takes Effect's plugins, through any chain of extends", () => {
  const files = { base: "tsconfig.base.json", effect: "tsconfig.effect.json" };
  const configs = new Map<string, LoadedTsconfig>([
    [
      "tsconfig.effect.json",
      { extends: [], setsPlugins: true, unresolved: [] },
    ],
    [
      "tsconfig.base.json",
      {
        extends: ["tsconfig.effect.json"],
        setsPlugins: false,
        unresolved: [],
      },
    ],
    ["console.json", { extends: [], setsPlugins: false, unresolved: [] }],
    ["plugged.json", { extends: [], setsPlugins: true, unresolved: [] }],
    // A package's page config that adds Effect's, as a branch's iii-effect-ui/tsconfig.page.json may.
    [
      "page.json",
      {
        extends: ["console.json", "tsconfig.effect.json"],
        setsPlugins: false,
        unresolved: [],
      },
    ],
    [
      "w/tsconfig.json",
      {
        extends: ["tsconfig.base.json"],
        setsPlugins: false,
        unresolved: [],
      },
    ],
    [
      "w/ui/tsconfig.json",
      {
        extends: ["console.json", "tsconfig.effect.json"],
        setsPlugins: false,
        unresolved: [],
      },
    ],
    [
      "w/ui/through-package.json",
      {
        extends: ["page.json"],
        setsPlugins: false,
        unresolved: [],
      },
    ],
    [
      "w/ui/console-only.json",
      {
        extends: ["console.json"],
        setsPlugins: false,
        unresolved: [],
      },
    ],
    [
      "w/ui/later-plugins.json",
      {
        extends: ["console.json", "tsconfig.effect.json", "plugged.json"],
        setsPlugins: false,
        unresolved: [],
      },
    ],
    [
      "w/own-plugins.json",
      {
        extends: ["tsconfig.base.json"],
        setsPlugins: true,
        unresolved: [],
      },
    ],
    [
      "w/effect-only.json",
      {
        extends: ["tsconfig.effect.json"],
        setsPlugins: false,
        unresolved: [],
      },
    ],
    [
      "w/ui/broken.json",
      {
        extends: ["console.json"],
        setsPlugins: false,
        unresolved: [
          "iii-effect-ui/tsconfig.page.json (from w/ui/broken.json)",
        ],
      },
    ],
  ]);
  const check = (project: string, file: string) =>
    tsconfigProblems(
      project,
      tsconfigChain(file, (name) => configs.get(name)),
      files
    );
  assert.deepEqual(check("tsconfig.json", "w/tsconfig.json"), []);
  assert.deepEqual(check("ui/tsconfig.json", "w/ui/tsconfig.json"), []);
  assert.deepEqual(check("ui/tsconfig.json", "w/ui/through-package.json"), []);
  assert.deepEqual(check("ui/tsconfig.json", "w/ui/console-only.json"), [
    "ui/tsconfig.json does not reach tsconfig.effect.json, so Effect's diagnostics do not run on it",
  ]);
  assert.deepEqual(check("ui/tsconfig.json", "w/ui/later-plugins.json"), [
    "ui/tsconfig.json takes compilerOptions.plugins from plugged.json, which replace Effect's and turn its diagnostics off",
  ]);
  assert.deepEqual(check("tsconfig.json", "w/own-plugins.json"), [
    "tsconfig.json takes compilerOptions.plugins from w/own-plugins.json, which replace Effect's and turn its diagnostics off",
  ]);
  // The worker's own needs the base's options, not only Effect's plugins.
  assert.deepEqual(check("tsconfig.json", "w/effect-only.json"), [
    "tsconfig.json does not extend the repository's, so the type check runs without its options and Effect's diagnostics",
  ]);
  assert.deepEqual(check("ui/tsconfig.json", "w/ui/broken.json"), [
    "ui/tsconfig.json extends iii-effect-ui/tsconfig.page.json (from w/ui/broken.json), which names no file, so its chain cannot be read",
  ]);
  assert.deepEqual(check("tsconfig.json", "missing.json"), [
    "tsconfig.json cannot be read (missing, or not JSON with comments)",
  ]);
});

await test("a page's project is named in the worker's typecheck", () => {
  assert.deepEqual(
    unnamedProjects(
      ["ui/tsconfig.json"],
      ["tsconfig.json", "ui/tsconfig.json"]
    ),
    []
  );
  assert.deepEqual(unnamedProjects(["ui/tsconfig.json"], ["tsconfig.json"]), [
    "ui/tsconfig.json is a project its typecheck script does not name, so pnpm typecheck never checks it",
  ]);
});

await test("a function needs the worker's prefix, a description and typed schemas", () => {
  const problems = functionProblems(
    [
      fn("other::read"),
      fn("notes::write", { description: " " }),
      fn("notes::list", { requestFormat: { not: { type: "null" } } }),
    ],
    ["notes"]
  );
  assert.deepEqual(problems, [
    "other::read does not start with notes::",
    "notes::write has no description",
    'notes::list has no typed request schema; the registry would show "unknown"',
  ]);
});

await test("a function may not take a namespace a stock worker owns", () => {
  assert.deepEqual(functionProblems([fn("email::send")], ["email"]), [
    "email::send is in email::, which a stock iii worker owns",
  ]);
});

await test("permissions name only the worker's functions and deny its hook and events", () => {
  const registered = [
    fn("notes::list"),
    fn("notes::on-written", { private: true }),
    fn("notes::on-config-change", { hidden: true }),
  ];
  assert.deepEqual(
    permissionProblems(
      "version: 1\nrules:\n  - notes::list\n  - notes::gone\n",
      registered,
      "notes::on-config-change"
    ),
    [
      "iii-permissions.yaml names notes::gone, which the worker does not register",
      "iii-permissions.yaml does not deny notes::on-config-change, which iii requires of every worker with settings",
      "iii-permissions.yaml does not deny the event function notes::on-written",
    ]
  );
});

await test("permissions read globs anywhere, iii's object rules, and the first match", () => {
  const registered = [
    fn("notes::list"),
    fn("notes::on-written", { private: true }),
    fn("notes::on-config-change", { hidden: true }),
  ];
  assert.deepEqual(
    permissionProblems(
      "version: 1\nrules:\n  - '!*::on-*'\n  - function: notes::list\n    action: allow\n  - 7\n",
      registered,
      "notes::on-config-change"
    ),
    [
      "iii-permissions.yaml rule 3 is neither an id, '!id', nor { function, action }",
    ]
  );
  // An allow that matches first wins over a later deny.
  assert.deepEqual(
    permissionProblems(
      "version: 1\nrules:\n  - notes::*\n  - '!notes::on-written'\n  - '!notes::on-config-change'\n",
      registered,
      "notes::on-config-change"
    ),
    [
      "iii-permissions.yaml does not deny notes::on-config-change, which iii requires of every worker with settings",
      "iii-permissions.yaml does not deny the event function notes::on-written",
    ]
  );
});

const skill = (functions: string, extra = "") => `---
name: notes
description: Keeps notes; use it to write one down.
---

# notes

Keeps notes.

## When to Use

- Writing something down.

## Boundaries

- Not a wiki.

## Functions

${functions}
${extra}`;

await test("a skill in iii's layout that lists every function passes", () => {
  assert.deepEqual(
    skillProblems(skill("- `notes::list` — the notes."), "notes", [
      fn("notes::list"),
      fn("notes::on-config-change", { hidden: true }),
    ]),
    []
  );
});

await test("a skill fails on a missing function, a missing observing section and a schema", () => {
  const problems = skillProblems(
    skill("- `notes::list` — the notes.", "```json\n{}\n```\n"),
    "notes",
    [fn("notes::list"), fn("notes::on-written", { private: true })]
  );
  assert.deepEqual(problems, [
    "skills/SKILL.md sections are When to Use, Boundaries, Functions",
    "skills/SKILL.md Functions does not list notes::on-written",
    "skills/SKILL.md has a JSON block",
  ]);
});

await test("docs may not name a function of the worker it does not register", () => {
  assert.deepEqual(
    unknownIds(
      "README.md",
      "`notes::list`, `notes::gone`, `state::get`",
      ["notes"],
      [fn("notes::list")]
    ),
    ["README.md names notes::gone, which the worker does not register"]
  );
});

await test("a README is a registry page: Install, Quickstart, Configuration first, absolute links", () => {
  const page = `# notes

Keeps notes.

## Install

\`\`\`sh
iii call compose::add worker=notes
\`\`\`

## Quickstart

Call it.

## Configuration

None.

## Functions

See [the door](https://example.org/door).
`;
  assert.deepEqual(readmeProblems(page, "notes"), []);
  assert.deepEqual(
    readmeProblems(
      page
        .replace("## Quickstart", "## Usage")
        .replace("https://example.org/door", "../mcp-apps"),
      "notes"
    ),
    [
      "README.md links to ../mcp-apps, outside the worker's folder, which 404s on the registry",
    ]
  );
});

await test("a README may name its quickstart, link inside its folder and show code", () => {
  const page = `# notes

Keeps notes.

## Table of contents

## Install

\`\`\`sh
iii call compose::add worker=notes worker=state
\`\`\`

## Write a note

See [the source](src/index.ts) and \`handlers[id](input)\`.

\`\`\`ts
fns[0](../x);
\`\`\`

## Configuration

None.
`;
  assert.deepEqual(readmeProblems(page, "notes"), []);
  assert.deepEqual(
    readmeProblems(page.replace("worker=notes ", "worker=notes-old "), "notes"),
    ["README.md Install does not say iii call compose::add worker=notes"]
  );
});

await test("a file-level oxlint-disable belongs on line 1", () => {
  const directive = "/* oxlint-disable max-classes-per-file -- two classes. */";
  assert.deepEqual(
    directiveProblems("a.ts", `${directive}\nimport { x } from "./x.ts";\n`),
    []
  );
  const late = directiveProblems(
    "a.ts",
    `import { x } from "./x.ts";\n${directive}\n`
  );
  assert.equal(late.length, 1);
  assert.match(late[0] ?? "", /^a\.ts:2: .*Fix: move it to line 1/u);
  assert.deepEqual(
    directiveProblems(
      "a.ts",
      "const a = 1;\n// oxlint-disable-next-line no-shadow\n"
    ),
    []
  );
});

await test("@effect-diagnostics directives say why, and are counted exactly", () => {
  // Split, so the type check does not read the fixture as a directive of this file.
  const directive = ["@effect", "diagnostics"].join("-");
  const off = `// ${directive}-next-line schemaNumber:off -- what the test refuses\nconst a = 1;\n`;
  assert.deepEqual(effectSuppressionProblems("a.ts", off, 1), []);
  assert.deepEqual(effectSuppressionProblems("a.ts", "const a = 1;\n"), []);
  const unknown = effectSuppressionProblems("a.ts", off);
  assert.equal(unknown.length, 1);
  assert.match(unknown[0] ?? "", /1 Effect rule turned off, 0 counted.*raise/u);
  const fewer = effectSuppressionProblems("a.ts", off, 2);
  assert.match(fewer[0] ?? "", /lower the count/u);
  // A directive for the whole file is refused, and one without a reason.
  const whole = effectSuppressionProblems(
    "a.ts",
    `/* ${directive} floatingEffect:off */\n`,
    1
  );
  assert.equal(whole.length, 2);
  assert.match(whole[0] ?? "", /^a\.ts:1: .*for the whole file/u);
  assert.match(whole[1] ?? "", /^a\.ts:1: .*without a reason/u);
  // tsrs honours a directive after code, inside a doc comment, two on a line, several rules in
  // one: each rule counts.
  const hidden = [
    `const a = 1; // ${directive}-next-line floatingEffect:off -- why`,
    `/**\n * ${directive}-next-line floatingEffect:off -- why\n */`,
    `/* ${directive}-next-line a:off -- why */ /* ${directive}-next-line b:off c:off -- why */`,
  ].join("\n");
  assert.deepEqual(effectSuppressionProblems("a.ts", hidden, 5), []);
  // Only :off, at one site: skip-file turns a rule off for the whole file.
  const skip = effectSuppressionProblems(
    "a.ts",
    `// ${directive}-next-line schemaNumber:skip-file -- why\n`,
    1
  );
  assert.equal(skip.length, 1);
  assert.match(
    skip[0] ?? "",
    /schemaNumber:skip-file is not one named rule :off/u
  );
  const every = effectSuppressionProblems(
    "a.ts",
    `// ${directive}-next-line *:off -- why\n`,
    1
  );
  assert.equal(every.length, 1);
  assert.match(every[0] ?? "", /\*:off is not one named rule/u);
  // tsrs reads a rule anywhere after the name: after words, and after the reason.
  const sneaky = effectSuppressionProblems(
    "a.ts",
    [
      `// ${directive}-next-line schemaNumber:off -- needed floatingEffect:off`,
      `// ${directive}-next-line because schemaNumber:off -- why`,
    ].join("\n"),
    3
  );
  assert.equal(sneaky.length, 1);
  assert.match(
    sneaky[0] ?? "",
    /^a\.ts:1: .*without a reason after its last rule/u
  );
  // A colon in the reason is not a rule; tsrs honours :OFF; a severity hides as :off does.
  assert.deepEqual(
    effectSuppressionProblems(
      "a.ts",
      [
        `// ${directive}-next-line schemaNumber:off -- ratio 1:2, node:test`,
        `// ${directive}-next-line floatingEffect:OFF -- why`,
      ].join("\n"),
      2
    ),
    []
  );
  assert.match(
    effectSuppressionProblems(
      "a.ts",
      `// ${directive}-next-line schemaNumber:suggestion -- why\n`,
      1
    )[0] ?? "",
    /schemaNumber:suggestion is not one named rule :off/u
  );
  // Words about directives are not directives.
  assert.deepEqual(
    effectSuppressionProblems(
      "a.ts",
      `// an ${directive} directive, counted\n`
    ),
    []
  );
});
