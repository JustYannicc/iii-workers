import assert from "node:assert/strict";
import { test } from "node:test";

import { directiveProblems } from "./lint-directives.ts";
import {
  readmeProblems as readmeFixes,
  skillProblems as skillFixes,
  unknownIds as unknownIdFixes,
} from "./worker-docs.ts";
import {
  engineRange,
  functionProblems as functionFixes,
  backendProblems as backendFixes,
  isLayer,
  layerProblems as layerFixes,
  manifestProblems as manifestFixes,
  permissionProblems as permissionFixes,
} from "./worker-shape.ts";
import type { Registered } from "./worker-shape.ts";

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
const layerProblems = problemsOf(layerFixes);
const backendProblems = problemsOf(backendFixes);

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

await test("a function marked for views says who may call it", () => {
  assert.deepEqual(
    functionProblems(
      [
        fn("notes::shout", { appOnly: true }),
        fn("notes::confirm", { appOnly: true, callers: "app" }),
        fn("notes::peek", { appOnly: true, callers: "any" }),
        fn("notes::on-shout", { appOnly: true, private: true }),
        fn("notes::list"),
      ],
      ["notes"]
    ),
    [
      'notes::shout is marked visibility: ["app"], which hides it from the model and refuses nobody: any worker, an agent\'s session and iii call still reach it',
    ]
  );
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

await test("only a manifest tagged layer is a layer", () => {
  assert.equal(isLayer("name: messages\ntags:\n  - layer\n  - chat\n"), true);
  assert.equal(isLayer("name: messages\ntags:\n  - chat\n"), false);
  assert.equal(isLayer("name: messages\n"), false);
  assert.equal(isLayer("- not a mapping\n"), false);
});

await test("a layer exports its backend contracts", () => {
  const layered = "name: messages\ntags:\n  - layer\n";
  assert.deepEqual(
    layerProblems(layered, { exportsBackend: true, name: "messages" }),
    []
  );
  assert.equal(
    layerProblems(layered, { exportsBackend: false, name: "messages" }).length,
    1
  );
  assert.deepEqual(
    layerProblems("name: reader\ntags:\n  - reader\n", {
      exportsBackend: false,
      name: "reader",
    }),
    []
  );
});

await test("a backend serves every id its layer calls on it", () => {
  const required = ["messages-beeper::send", "messages-beeper::list"];
  assert.deepEqual(
    backendProblems("messages-beeper", "messages", required, [
      "messages-beeper::send",
      "messages-beeper::list",
      "messages-beeper::reminders::set",
    ]),
    []
  );
  assert.equal(
    backendProblems("messages-beeper", "messages", required, [
      "messages-beeper::send",
    ]).length,
    1
  );
  assert.equal(
    backendProblems("messages-beeper", "messages", undefined, []).length,
    1
  );
});
