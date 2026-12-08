// A file-level `oxlint-disable` covers only what comes after it, and rules about the whole file
// (max-classes-per-file and the like) report at line 1, so a directive anywhere but line 1 lets
// them through. A formatter that sorts imports moves imports above it without a word; this says
// so before lint does.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

/** A file-level directive: not `oxlint-disable-next-line` or `-line`. */
const FILE_LEVEL = /^\s*(?:\/\*|\/\/)\s*oxlint-disable(?![\w-])/u;

/** The problems in one file's text: each file-level directive that is not its first line. */
export const directiveProblems = (file: string, text: string): string[] =>
  text
    .split("\n")
    .flatMap((line, index) =>
      index > 0 && FILE_LEVEL.test(line)
        ? [
            `${file}:${index + 1}: a file-level oxlint-disable below line 1 misses what rules about the whole file report at line 1, and everything above it. Fix: move it to line 1, above the comments and imports (an import sort may have pushed it down)`,
          ]
        : []
    );

/** Every tracked TypeScript file in the repository. */
export const lintDirectiveProblems = (root: string): string[] =>
  execFileSync("git", ["ls-files", "*.ts"], { cwd: root, encoding: "utf-8" })
    .split("\n")
    .filter((file) => file !== "")
    .flatMap((file) => {
      try {
        return directiveProblems(
          file,
          readFileSync(path.join(root, file), "utf-8")
        );
      } catch {
        // Listed but deleted in the working tree.
        return [];
      }
    });
