// Raise every worker's own events with `raise` from iii-effect instead of `call`: `raise` always
// goes through the engine, while a `call` of a function the worker hosts runs it in-process and
// feeds its observers from a buffer lost if the worker stops right after the answer. Safe to run
// again: it only changes a `call(<event>, …)` that is still there.
// The workers in raise-pending.ts are left alone unless named.
//   node scripts/raise-events.ts            # rewrite, then format
//   node scripts/raise-events.ts patreon    # only these workers, listed or not
//   node scripts/raise-events.ts --check    # list what would change; exit 1 if anything would
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Option, Schema } from "effect";

import { tsFiles } from "./contract-imports.ts";
import { RAISE_PENDING } from "./raise-pending.ts";
import { isOwnId } from "./stock-workers.ts";
import { isEventId } from "./worker-docs.ts";
import { isRecord, text as trimmed } from "./worker-shape.ts";

const root = path.resolve(import.meta.dirname, "..");
const check = process.argv.includes("--check");
const named = new Set(
  process.argv.slice(2).filter((arg) => !arg.startsWith("--"))
);

// What the codemod reads of a contract: its id, and whether it is private.
const readSpec = Schema.decodeUnknownOption(
  Schema.Struct({
    id: Schema.String,
    private: Schema.optionalKey(Schema.Boolean),
  })
);

/** The names a worker's contracts export for its own private events. */
const ownEvents = async (dir: string, name: string) => {
  const file = path.join(dir, "src/contracts.ts");
  if (!existsSync(file)) {
    return [];
  }
  const contracts: unknown = await import(pathToFileURL(file).href);
  return Object.entries(isRecord(contracts) ? contracts : {}).flatMap(
    ([exported, value]) =>
      Option.match(readSpec(value), {
        onNone: () => [],
        onSome: (spec) =>
          spec.private === true && isEventId(spec.id) && isOwnId(name, spec.id)
            ? [exported]
            : [],
      })
  );
};

const IMPORT = /import\s*\{(?<names>[^}]*)\}\s*from\s*"iii-effect";/u;

/** `text` with each `call(<event>` as `raise(<event>`, and the import from iii-effect to match. */
const rewrite = (text: string, events: readonly string[]) => {
  // A file with its own `raise` (a wrapper of its own) imports iii-effect's under another name.
  const own = /\b(?:const|let|function)\s+raise\b/u.test(text);
  const verb = own ? "raiseEvent" : "raise";
  let changed = text;
  for (const event of events) {
    changed = changed.replaceAll(
      new RegExp(
        String.raw`\bcall\((?<rest>\s*(?:[\w$]+\.)?${event}\s*[,)])`,
        "gu"
      ),
      `${verb}($<rest>`
    );
  }
  if (changed === text) {
    return text;
  }
  const imported = IMPORT.exec(changed);
  const wanted = own ? "raise as raiseEvent" : "raise";
  if (imported === null) {
    return `import { ${wanted} } from "iii-effect";\n${changed}`;
  }
  const names = (imported.groups?.names ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  const stillCalls = /\bcall\(/u.test(changed.replace(IMPORT, ""));
  const kept = names.filter((part) => part !== "call" || stillCalls);
  if (!kept.includes(wanted)) {
    kept.push(wanted);
  }
  return changed.replace(
    IMPORT,
    `import { ${kept.join(", ")} } from "iii-effect";`
  );
};

const workers = readdirSync(path.join(root, "workers"), {
  withFileTypes: true,
}).filter(
  (entry) =>
    entry.isDirectory() &&
    (named.size === 0 ? !RAISE_PENDING.has(entry.name) : named.has(entry.name))
);
// Each worker's folder and its own events, read in parallel.
const found = await Promise.all(
  workers.flatMap((entry) => {
    const dir = path.join(root, "workers", entry.name);
    const pkgFile = path.join(dir, "package.json");
    if (!existsSync(pkgFile)) {
      return [];
    }
    const pkg: unknown = JSON.parse(readFileSync(pkgFile, "utf-8"));
    const name = (isRecord(pkg) ? trimmed(pkg.name) : "") || entry.name;
    return [ownEvents(dir, name).then((events) => ({ dir, events }))];
  })
);
const touched: string[] = [];
for (const { dir, events } of found) {
  if (events.length === 0) {
    continue;
  }
  for (const file of tsFiles(path.join(dir, "src"))) {
    const text = readFileSync(file, "utf-8");
    const next = rewrite(text, events);
    if (next !== text) {
      touched.push(path.relative(root, file));
      if (!check) {
        writeFileSync(file, next);
      }
    }
  }
}

if (check) {
  for (const file of touched) {
    console.log(`would raise through the engine: ${file}`);
  }
  process.exit(touched.length > 0 ? 1 : 0);
}
if (touched.length > 0) {
  execFileSync("pnpm", ["exec", "ultracite", "fix", ...touched], {
    cwd: root,
    stdio: "inherit",
  });
}
console.log(
  touched.length === 0
    ? "Every worker raises its events through the engine."
    : `Raised through the engine: ${touched.join(", ")}`
);
