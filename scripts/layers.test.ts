import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  backendContractsOf,
  backendExport,
  backendProblems as backendFixes,
  exportTarget,
  isLayer,
  layerProblems as layerFixes,
  runtimeImports,
  servesLayer,
} from "./layers.ts";

/** Every problem says its fix; the tests compare what comes before it. */
const problemsOf =
  <A extends unknown[]>(rule: (...args: A) => string[]) =>
  (...args: A): string[] =>
    rule(...args).map((line) => {
      assert.match(line, /\. Fix: \S/u, `no fix in: ${line}`);
      return line.slice(0, line.indexOf(". Fix: "));
    });
const layerProblems = problemsOf(layerFixes);
const backendProblems = problemsOf(backendFixes);

const root = path.resolve(import.meta.dirname, "..");

/** A folder holding `files` (path to text), as a worker or a layer would on disk. */
const folder = (files: Readonly<Record<string, string>>): string => {
  const at = mkdtempSync(path.join(tmpdir(), "layers-"));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(at, file)), { recursive: true });
    writeFileSync(path.join(at, file), content);
  }
  return at;
};

/** A layer whose package.json sends ./backend to src/backend.ts, holding `source`. */
const layerWith = (source: string) =>
  folder({
    "package.json": JSON.stringify({
      exports: { "./backend": "./src/backend.ts" },
    }),
    "src/backend.ts": source,
  });

/** A contract's shape as `defineFunction` returns it, its id the expression `id`. */
const contract = (id: string) =>
  `{ id: ${id}, description: "Does one thing.", input: {}, output: {}, json: {} }`;

await test("only a manifest tagged layer is a layer", () => {
  assert.equal(isLayer("name: messages\ntags:\n  - layer\n  - chat\n"), true);
  assert.equal(isLayer("name: messages\ntags:\n  - chat\n"), false);
  assert.equal(isLayer("name: messages\n"), false);
  assert.equal(isLayer("- not a mapping\n"), false);
});

await test("a layer exports its backend contracts to a file and has a backend behind it", () => {
  const there = {
    exists: true,
    file: "/x/src/backend.ts",
    target: "./src/backend.ts",
  };
  assert.deepEqual(layerProblems("messages", there, ["messages-beeper"]), []);
  assert.deepEqual(layerProblems("messages", undefined, ["messages-beeper"]), [
    "messages is tagged layer but exports no backend contracts",
  ]);
  assert.deepEqual(
    layerProblems("messages", { ...there, exists: false }, ["messages-beeper"]),
    ["messages exports ./backend as ./src/backend.ts, which is not there"]
  );
  assert.deepEqual(layerProblems("messages", there, ["acme"]), []);
  assert.deepEqual(layerProblems("messages", there, []), [
    "messages is tagged layer but no worker sits behind it",
  ]);
});

await test("a backend serves every id its layer calls on it", () => {
  const contracts = {
    ids: ["messages-beeper::send", "messages-beeper::list"],
    kind: "ids",
  } as const;
  assert.deepEqual(
    backendProblems("messages-beeper", "messages", contracts, [
      "messages-beeper::send",
      "messages-beeper::list",
      "messages-beeper::reminders::set",
    ]),
    []
  );
  assert.deepEqual(
    backendProblems("messages-beeper", "messages", contracts, [
      "messages-beeper::send",
    ]),
    [
      "messages-beeper does not serve messages-beeper::list, which the layer messages calls on every backend",
    ]
  );
});

await test("a layer that names nothing for its backend fails the backend, saying why", () => {
  for (const kind of [
    "no-export",
    "no-file",
    "no-function",
    "no-contracts",
  ] as const) {
    assert.equal(
      backendProblems("messages-beeper", "messages", { kind }, []).length,
      1,
      kind
    );
  }
});

await test("a comment or a string naming <layer>/backend is no import; an import is", async () => {
  const worker = folder({
    "src/index.ts": [
      '// import { backendContracts } from "chat/backend";',
      "const said = 'from \"talk/backend\"';",
      'import type { Account } from "notes/backend";',
      'import { backendContracts } from "messages/backend";',
      "export const run = (account: Account) => [backendContracts, said, account];",
    ].join("\n"),
    "src/nested/more.ts": 'export { Refused } from "mail/backend";\n',
  });
  const imports = await runtimeImports(path.join(worker, "src"));
  assert.equal(servesLayer(imports, "messages"), true);
  assert.equal(servesLayer(imports, "mail"), true);
  assert.equal(servesLayer(imports, "chat"), false);
  assert.equal(servesLayer(imports, "talk"), false);
  // A type is erased before the code runs: it serves nothing.
  assert.equal(servesLayer(imports, "notes"), false);
  assert.equal(servesLayer(imports, "messages/backend"), false);
  const none = await runtimeImports(path.join(worker, "none"));
  assert.equal(none.size, 0);
});

await test("./backend resolves from package.json exports under Node's conditions", () => {
  assert.equal(
    exportTarget({ "./backend": "./src/backend.ts" }, "./backend"),
    "./src/backend.ts"
  );
  assert.equal(
    exportTarget(
      { "./backend": { types: "./b.d.ts", import: "./src/b.ts" } },
      "./backend"
    ),
    "./src/b.ts"
  );
  assert.equal(
    exportTarget(
      { "./backend": [{ browser: "./w.ts" }, { default: "./d.ts" }] },
      "./backend"
    ),
    "./d.ts"
  );
  assert.equal(exportTarget({ "./backend": null }, "./backend"), undefined);
  // A matching condition set to null blocks the ones after it, as Node does.
  assert.equal(
    exportTarget(
      { "./backend": { node: null, default: "./x.ts" } },
      "./backend"
    ),
    undefined
  );
  assert.equal(
    exportTarget({ "./backend": [null, "./y.ts"] }, "./backend"),
    "./y.ts"
  );
  assert.equal(
    exportTarget({ "./contracts": "./src/contracts.ts" }, "./backend"),
    undefined
  );
  assert.equal(exportTarget("./index.ts", "./backend"), undefined);
  assert.equal(exportTarget({ import: "./index.ts" }, "./backend"), undefined);

  const moved = folder({
    "lib/backend.ts": "",
    "package.json": JSON.stringify({
      exports: { "./backend": { import: "./lib/backend.ts" } },
    }),
  });
  assert.deepEqual(backendExport(moved), {
    exists: true,
    file: path.join(moved, "lib/backend.ts"),
    target: "./lib/backend.ts",
  });
  const gone = folder({
    "package.json": JSON.stringify({
      exports: { "./backend": "./src/backend.ts" },
    }),
  });
  assert.equal(backendExport(gone)?.exists, false);
  assert.equal(
    backendExport(folder({ "package.json": JSON.stringify({ name: "x" }) })),
    undefined
  );
});

await test("a layer's backendContracts names the ids, or the backend fails", async () => {
  assert.deepEqual(
    await backendContractsOf(
      layerWith(
        `export const backendContracts = (b: string) => ({ send: ${contract('"messages-" + b + "::send"')}, other: 1 });\n`
      ),
      "acme"
    ),
    { ids: ["messages-acme::send"], kind: "ids" }
  );
  assert.deepEqual(
    await backendContractsOf(layerWith("export const other = 1;\n"), "acme"),
    { kind: "no-function" }
  );
  assert.deepEqual(
    await backendContractsOf(
      layerWith("export const backendContracts = { send: 1 };\n"),
      "acme"
    ),
    { kind: "no-function" }
  );
  assert.deepEqual(
    await backendContractsOf(
      layerWith("export const backendContracts = (_b: string) => ({});\n"),
      "acme"
    ),
    { kind: "no-contracts" }
  );
  assert.deepEqual(
    await backendContractsOf(
      folder({ "package.json": JSON.stringify({ exports: {} }) }),
      "acme"
    ),
    { kind: "no-export" }
  );
  assert.deepEqual(
    await backendContractsOf(
      folder({
        "package.json": JSON.stringify({
          exports: { "./backend": "./src/gone.ts" },
        }),
      }),
      "acme"
    ),
    { kind: "no-file" }
  );
});

await test("the messages layer names what messages-beeper serves, and beeper imports it", async () => {
  const named = await backendContractsOf(
    path.join(root, "workers/messages"),
    "beeper"
  );
  assert.ok(named.kind === "ids", named.kind);
  const { ids } = named;
  assert.ok(ids.includes("messages-beeper::accounts::list"), ids.join(", "));
  assert.ok(ids.every((id) => id.startsWith("messages-beeper::")));
  assert.equal(
    servesLayer(
      await runtimeImports(path.join(root, "workers/messages-beeper/src")),
      "messages"
    ),
    true
  );
});
