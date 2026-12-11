// Moves imports of Effect's barrels (`effect`, `effect/reactivity`) onto the modules themselves,
// in code a page in a browser reaches. esbuild keeps every module a barrel re-exports as a
// namespace whole (evanw/esbuild#1420), so `import { Schema } from "effect"` carries all of Schema
// and what it imports into a page; `import * as Schema from "effect/Schema"` carries what is used.
// The greeter's page went from 168 KB to 64 KB gzipped. Rerunnable; a file already moved is left.
// It moves `import { … } from` either barrel; other forms (`export … from`, `import * as`) are left
// for a person, and `pnpm check:worker` names every file of a page that still reaches a barrel.
//   node scripts/effect-imports.ts <file>...
import { readFileSync, writeFileSync } from "node:fs";

const BARREL =
  /import (?<type>type )?\{(?<list>[^}]*)\} from "(?<from>effect|effect\/reactivity)";/gu;

/** `effect` re-exports a few functions of effect/Function by name; everything else is a module. */
const moduleOf = (from: string, name: string) => {
  if (from === "effect/reactivity") {
    return `effect/reactivity/${name}`;
  }
  return /^[A-Z]/u.test(name) ? `effect/${name}` : undefined;
};

/** The source with every barrel import moved, and how many were. */
export const moveEffectImports = (source: string) => {
  let moved = 0;
  const text = source.replaceAll(
    BARREL,
    (whole, type: string | undefined, list: string, from: string) => {
      const names = list
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name !== "");
      const lines: string[] = [];
      const functions: string[] = [];
      for (const raw of names) {
        const parsed =
          /^(?<typed>type\s+)?(?<name>\w+)(?:\s+as\s+(?<alias>\w+))?$/u.exec(
            raw
          )?.groups;
        const name = parsed?.name ?? raw;
        const module = parsed === undefined ? undefined : moduleOf(from, name);
        if (module === undefined) {
          functions.push(raw);
        } else {
          const typeOnly = type !== undefined || parsed?.typed !== undefined;
          lines.push(
            `import ${typeOnly ? "type " : ""}* as ${parsed?.alias ?? name} from "${module}";`
          );
        }
      }
      if (lines.length === 0) {
        return whole;
      }
      moved += 1;
      if (functions.length > 0) {
        lines.push(
          `import ${type ?? ""}{ ${functions.join(", ")} } from "effect/Function";`
        );
      }
      return lines.join("\n");
    }
  );
  return { moved, text };
};

const main = () => {
  for (const file of process.argv.slice(2)) {
    const { moved, text } = moveEffectImports(readFileSync(file, "utf-8"));
    if (moved > 0) {
      writeFileSync(file, text);
      console.log(`moved ${moved} in ${file}`);
    }
  }
};

if (import.meta.main) {
  main();
}
