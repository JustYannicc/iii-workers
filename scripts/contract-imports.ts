// Moves imports of `iii-effect` onto `iii-effect/contract` wherever every name they take is there,
// so a worker's contracts reach a browser page without Node. Rerunnable: a file already moved, or
// one that needs a name only `iii-effect` has, is left as it is.
//   node scripts/contract-imports.ts           (rewrites)
//   node scripts/contract-imports.ts --check   (lists what is left, exits 1 if anything is)
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

const names = (list: string) =>
  list
    .split(",")
    .map((name) => name.trim().replace(/^type /u, ""))
    .filter((name) => name !== "");

/** What `iii-effect/contract` exports, read from its entry so the two cannot disagree. */
export const CONTRACT_NAMES = new Set(
  [
    ...readFileSync(
      path.join(root, "packages/iii-effect/src/contract-entry.ts"),
      "utf-8"
    ).matchAll(/export (?:type )?\{(?<list>[^}]*)\}/gu),
  ].flatMap((match) => names(match.groups?.list ?? ""))
);

const IMPORT = /import (?:type )?\{(?<list>[^}]*)\} from "iii-effect";/gu;

/** The source with every movable import moved, and how many were. */
export const moveImports = (source: string) => {
  let moved = 0;
  const text = source.replaceAll(IMPORT, (whole: string, list: string) => {
    if (!names(list).every((name) => CONTRACT_NAMES.has(name))) {
      return whole;
    }
    moved += 1;
    return whole.replace('"iii-effect"', '"iii-effect/contract"');
  });
  return { moved, text };
};

/** Every .ts file under `dir`, none when it does not exist. */
export const tsFiles = (dir: string): string[] => {
  try {
    return readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter(
        (entry) =>
          entry.isFile() &&
          entry.name.endsWith(".ts") &&
          !entry.parentPath.includes("node_modules")
      )
      .map((entry) => path.join(entry.parentPath, entry.name));
  } catch {
    return [];
  }
};

/** The files among `files` with an import still to move. */
export const pendingFiles = (files: readonly string[]) =>
  files.filter((file) => moveImports(readFileSync(file, "utf-8")).moved > 0);

const main = () => {
  const files = ["workers", "packages"].flatMap((top) =>
    readdirSync(path.join(root, top), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) => tsFiles(path.join(root, top, entry.name, "src")))
  );
  if (process.argv.includes("--check")) {
    const left = pendingFiles(files);
    if (left.length > 0) {
      console.error(
        `These import from "iii-effect" what "iii-effect/contract" has; run node scripts/contract-imports.ts:\n${left.map((file) => path.relative(root, file)).join("\n")}`
      );
      process.exit(1);
    }
    return;
  }
  for (const file of files) {
    const { moved, text } = moveImports(readFileSync(file, "utf-8"));
    if (moved > 0) {
      writeFileSync(file, text);
      console.log(`moved ${moved} in ${path.relative(root, file)}`);
    }
  }
};

if (import.meta.main) {
  main();
}
