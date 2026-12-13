import assert from "node:assert/strict";
import { test } from "node:test";

import { directiveProblems } from "./lint-directives.ts";
import {
  eventProblems as eventFixes,
  raiseProblems as raiseFixes,
  readmeProblems as readmeFixes,
  skillProblems as skillFixes,
  unknownIds as unknownIdFixes,
} from "./worker-docs.ts";
import {
  engineRange,
  functionProblems as functionFixes,
  guardedDev,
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
const eventProblems = problemsOf(eventFixes);
const raiseProblems = problemsOf(raiseFixes);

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

await test("a dev script loads the scratch-engine check before the worker", () => {
  const dev = "node --env-file-if-exists=../../.env --watch src/index.ts";
  const engine = engineRange("0.27.1");
  assert.deepEqual(
    manifestProblems(manifest, { ...pkg, scripts: { dev } }, engine),
    [
      "package.json scripts.dev starts the worker without checking that III_URL is this worktree's scratch engine",
    ]
  );
  assert.equal(
    guardedDev(dev),
    "node --import ../../scripts/engine-check.ts --env-file-if-exists=../../.env --watch src/index.ts"
  );
  assert.deepEqual(
    manifestProblems(
      manifest,
      { ...pkg, scripts: { dev: guardedDev(dev) } },
      engine
    ),
    []
  );
  assert.equal(guardedDev(guardedDev(dev)), guardedDev(dev));
});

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

await test("a stock layer's slot is served under the layer's own id, by the one worker it is for", () => {
  assert.deepEqual(functionProblems([fn("auth::get_token")], ["connect"]), []);
  assert.deepEqual(functionProblems([fn("auth::get_token")], ["notes"]), [
    "auth::get_token is not lowercase kebab-case segments joined by ::",
    "auth::get_token does not start with notes::",
  ]);
  // The slot excuses only its id: a description and typed schemas are still asked for.
  assert.deepEqual(
    functionProblems(
      [fn("auth::get_token", { description: " " })],
      ["connect"]
    ),
    ["auth::get_token has no description"]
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

const typed = {
  properties: { note_id: { type: "string" } },
  type: "object",
};
const events = (body: string) =>
  `# notes\n\nKeeps notes.\n\n## Events\n\n${body}\n\n## Files\n`;

await test("an event a README lists is private and typed; unregistered ids are left to unknownIds, other functions are not judged", () => {
  const registered = [
    fn("notes::get"),
    fn("notes::on-written", {
      private: true,
      requestFormat: typed,
      responseFormat: typed,
    }),
  ];
  assert.deepEqual(
    eventProblems(
      events(
        "- `notes::on-written` — a note written; read it with `notes::get`. `notes::on-written::poll` looks now."
      ),
      "notes",
      registered,
      true
    ),
    []
  );
  assert.deepEqual(
    eventProblems(
      events("- `notes::on-gone`, `notes::on-read`, `notes::on-moved`"),
      "notes",
      [fn("notes::on-read"), fn("notes::on-moved", { private: true })],
      false
    ),
    [
      "README.md Events names notes::on-read, which is not private: anyone could call it and fake the event",
      "README.md Events names notes::on-moved, whose payload has no typed fields",
    ]
  );
});

await test("a worker that offers events with changes() lists them under ## Events", () => {
  const readme = "# notes\n\nKeeps notes.\n\n## Functions\n";
  assert.deepEqual(eventProblems(readme, "notes", [], false), []);
  assert.deepEqual(eventProblems(readme, "notes", [], true), [
    "README.md has no ## Events, and the worker offers events with changes()",
  ]);
});

await test("a worker raises its own events with raise(), never call()", () => {
  const own = [{ exported: "itemChanged", id: "shop::on-item-changed" }];
  assert.deepEqual(
    raiseProblems(own, [
      { file: "src/a.ts", text: "yield* call(itemChanged, change);" },
      { file: "src/b.ts", text: "call(contracts.itemChanged, change)" },
      { file: "src/c.ts", text: "yield* raise(itemChanged, change);" },
      { file: "src/d.ts", text: "call(itemChangedLater, change)" },
      { file: "src/e.ts", text: "yield* call(listItems, {});" },
      {
        file: "src/h.ts",
        text: 'yield* call("shop::on-item-changed", change);',
      },
      {
        file: "src/f.ts",
        text: "const tell = <A>(spec: FunctionSpec<A, A, never>, event: A) => call(spec, event);",
      },
      {
        file: "src/g.ts",
        text: "const tell = <A>(spec: FunctionSpec<A, A, never>, event: A) => raise(spec, event);",
      },
    ]),
    [
      "src/a.ts raises shop::on-item-changed with call(), which runs it in this process",
      "src/b.ts raises shop::on-item-changed with call(), which runs it in this process",
      "src/h.ts raises shop::on-item-changed with call(), which runs it in this process",
      "src/f.ts raises the event it is given (spec) with call(), which runs it in this process",
    ]
  );
});
