// The declarations tsc writes for the generated files (tsconfig.generated.json) into `folder`,
// for tests/types.test.ts to compare with types/.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const kit = fileURLToPath(new URL("..", import.meta.url));

/** Runs the package's own tsc on tsconfig.generated.json, writing into `folder`. */
export const writeDeclarations = async (folder: string) => {
  const tsc = path.join(kit, "node_modules", ".bin", "tsc");
  const child = spawn(
    tsc,
    ["-p", "tsconfig.generated.json", "--declarationDir", folder],
    { cwd: kit, stdio: ["ignore", "pipe", "pipe"] }
  );
  let output = "";
  const keep = (chunk: Buffer) => {
    output += chunk.toString();
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  await once(child, "exit");
  if (child.exitCode !== 0) {
    throw new Error(`tsc failed:\n${output}`);
  }
};

/** Every file under `folder`, by its path there, as text. */
export const filesIn = async (folder: string) => {
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  });
  const read = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry): Promise<[string, string]> => {
        const file = path.join(entry.parentPath, entry.name);
        return [path.relative(folder, file), await readFile(file, "utf-8")];
      })
  );
  return Object.fromEntries(read.toSorted(([a], [b]) => a.localeCompare(b)));
};
