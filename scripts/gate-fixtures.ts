// Throwaway git repositories for the tests of the gates that read git's objects (check:public and
// lint:counts --since): files by exact name, as bytes, links and deletions, committed one change at
// a time. Each repository is made under the system's temporary folder, in a folder of the name the
// test asks for, and removed by the test that made it.
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** A symbolic link to `target`, as a file of a commit. */
export class Link {
  readonly target: string;
  constructor(target: string) {
    this.target = target;
  }
}

/** What a file becomes: text, bytes, a link, or gone (`null`). */
export type Change = string | Buffer | Link | null;

export interface Repo {
  readonly root: string;
  readonly git: (...args: string[]) => string;
  /** Writes these files (by exact path from the root) and commits them; the new commit's id. */
  readonly commit: (files: Readonly<Record<string, Change>>) => string;
  readonly remove: () => void;
}

/** An empty repository on `main`, in a folder named `folder` (any name the file system takes). */
export const repo = (folder = "repo"): Repo => {
  const parent = mkdtempSync(path.join(tmpdir(), "gate-"));
  const root = path.join(parent, folder);
  mkdirSync(root);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf-8" });
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  git("config", "core.autocrlf", "false");
  git("config", "core.symlinks", "true");
  git("config", "commit.gpgsign", "false");
  const commit = (files: Readonly<Record<string, Change>>) => {
    for (const [file, change] of Object.entries(files)) {
      const at = path.join(root, file);
      rmSync(at, { force: true });
      if (change !== null) {
        mkdirSync(path.dirname(at), { recursive: true });
        if (change instanceof Link) {
          symlinkSync(change.target, at);
        } else {
          writeFileSync(at, change);
        }
      }
    }
    git("add", "--all");
    git("commit", "--quiet", "--allow-empty", "-m", "change");
    return git("rev-parse", "HEAD").trim();
  };
  return {
    commit,
    git,
    remove: () => {
      rmSync(parent, { force: true, recursive: true });
    },
    root,
  };
};
