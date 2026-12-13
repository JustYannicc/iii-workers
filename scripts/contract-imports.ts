// Moves imports of `iii-effect` onto `iii-effect/contract` wherever every name they take is there,
// so a worker's contracts reach a browser page without Node. Rerunnable: a file already moved, or
// one that needs a name only `iii-effect` has, is left as it is.
//   node scripts/contract-imports.ts           (rewrites)
//   node scripts/contract-imports.ts --check   (lists what is left, exits 1 if anything is)
// `--check` also fails any package or worker but person-approval (and iii-effect itself) that
// imports `iii-effect/refusing-mark`, tests included (refusing-rule.ts).
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { REFUSING_MARK, refusingMarkImports } from "./refusing-rule.ts";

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

/** The packages that may load `iii-effect/refusing-mark`: the one that marks, and the one it marks for. */
const MARKERS = new Set(["packages/iii-effect", "packages/person-approval"]);

/** Folders no source of a package lives in. */
const NOT_SOURCE = new Set(["node_modules", "dist", ".iii", ".turbo"]);

/** Every .ts and .tsx file under `dir`, skipping NOT_SOURCE without reading into it. */
const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return NOT_SOURCE.has(entry.name) ? [] : sourceFiles(at);
    }
    return entry.isFile() && /\.tsx?$/u.test(entry.name) ? [at] : [];
  });

/** Every package's and worker's files that import `iii-effect/refusing-mark` without being one of MARKERS. */
const markImports = () =>
  refusingMarkImports(
    ["workers", "packages"]
      .flatMap((top) =>
        readdirSync(path.join(root, top), { withFileTypes: true })
          .filter(
            (entry) =>
              entry.isDirectory() && !MARKERS.has(`${top}/${entry.name}`)
          )
          .flatMap((entry) => sourceFiles(path.join(root, top, entry.name)))
      )
      .flatMap((file) => {
        const text = readFileSync(file, "utf-8");
        // Only a file that names the entry can import it; the rest are not parsed.
        return text.includes(REFUSING_MARK)
          ? [{ path: path.relative(root, file), text }]
          : [];
      })
  );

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
    }
    const marking = markImports();
    for (const problem of marking) {
      console.error(problem);
    }
    if (left.length > 0 || marking.length > 0) {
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
