// A file that is there is replaced only when its old bytes are in the vault's history. Here a file
// is put in the folder in thirteen ways, eleven of which keep it out of the history, and each of
// eight writes is tried on it, on a vault of its own. Settling a conflict is not among them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmod,
  cp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import nodePath from "node:path";

import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { beforeAll, test, vi } from "vitest";

import {
  append,
  appendDaily,
  BadPath,
  create,
  edit,
  hello,
  move,
  push,
  read,
  remove,
  restore,
} from "../src/contracts.ts";
import { gitIn, ok, repositoryAt, run, vault } from "./vault-run.ts";

const NAME = "2026-12-24.md";
const THEIRS = "theirs, nowhere else\n";
const at = (root: string, path: string) => nodePath.join(root, path);

interface Way {
  readonly path: string;
  /** Why a write that adds a note there is refused; undefined when nothing keeps the file out. */
  readonly why?: RegExp;
  readonly put: (root: string) => Promise<void>;
}
const theirs = async (root: string, path = NAME) => {
  await mkdir(nodePath.dirname(at(root, path)), { recursive: true });
  await writeFile(at(root, path), THEIRS);
};
const RULED = /an ignore rule keeps it out/u;
const ruled = (file: string, rule: string, path = NAME): Way => ({
  path,
  why: RULED,
  put: async (root) => {
    await theirs(root, path);
    await writeFile(at(root, file), rule);
  },
});

/** Thirteen ways to put the file there. */
const WAYS = {
  "nothing keeps it out": { path: NAME, put: theirs },
  "a .gitignore": ruled(".gitignore", `${NAME}\n`),
  "a .gitignore of its folder": ruled("Sub/.gitignore", "*\n", `Sub/${NAME}`),
  "info/exclude": ruled(".git/info/exclude", `.*\n${NAME}\n`),
  "an excludes file in the vault's config": {
    path: NAME,
    why: RULED,
    put: async (root) => {
      await theirs(root);
      await writeFile(at(root, ".rules"), `${NAME}\n`);
      gitIn(root, "config", "core.excludesFile", at(root, ".rules"));
    },
  },
  "the machine's own ignore file": {
    path: NAME,
    why: RULED,
    put: async (root) => {
      await theirs(root);
      vi.stubEnv("XDG_CONFIG_HOME", await vault({ "git/ignore": `${NAME}\n` }));
    },
  },
  "a .gitignore nobody can read": {
    path: NAME,
    why: /the rules in "\.gitignore" cannot be read|does not keep is there/u,
    put: async (root) => {
      await theirs(root);
      await writeFile(at(root, ".gitignore"), `${NAME}\n`);
      await chmod(at(root, ".gitignore"), 0o000);
    },
  },
  "another repository": {
    path: `Sub/${NAME}`,
    why: /it is inside another Git repository/u,
    put: async (root) => {
      await repositoryAt(at(root, "Sub"));
      await theirs(root, `Sub/${NAME}`);
    },
  },
  "a repository whose .git is a file": {
    path: `Sub/${NAME}`,
    why: /it is inside another Git repository/u,
    put: async (root) => {
      await theirs(root, `Sub/${NAME}`);
      await repositoryAt(at(root, ".away"));
      await writeFile(at(root, "Sub/.git"), "gitdir: ../.away/.git\n");
    },
  },
  "a symlink in its place": {
    path: NAME,
    why: /does not keep is there/u,
    put: async (root) => {
      await writeFile(at(root, ".target"), THEIRS);
      await symlink(".target", at(root, NAME));
    },
  },
  "a symlinked folder": {
    path: `Sub/${NAME}`,
    why: /it is inside a symlinked folder/u,
    put: async (root) => {
      await theirs(root, `.real/${NAME}`);
      await symlink(".real", at(root, "Sub"));
    },
  },
  "no right to read it": {
    path: NAME,
    why: /does not keep is there|cannot be read/u,
    put: async (root) => {
      await theirs(root);
      await chmod(at(root, NAME), 0o000);
    },
  },
  "added without its text (add -N)": {
    path: NAME,
    put: async (root) => {
      await theirs(root);
      gitIn(root, "add", "-N", NAME);
    },
  },
} satisfies Record<string, Way>;

type Write = (
  path: string,
  revision: string,
  head: string
) => Effect.Effect<unknown, unknown, IIIWorker>;

/**
 * Eight writes, aimed at the path. Two are not what they seem: `daily::append` writes to the top
 * folder, wherever the path is, and `edit` always ends as a conflict, since the note it edits was
 * deleted after `revision`.
 */
const WRITES = {
  append: (path: string) => call(append, { path, text: "more" }),
  create: (path: string) => call(create, { content: "new\n", path }),
  "daily::append": () =>
    call(appendDaily, { date: "2026-12-24", text: "more" }),
  delete: (path: string) => call(remove, { path }),
  edit: (path: string, revision: string) =>
    call(edit, { content: "new\n", path, revision }),
  move: (path: string) => call(move, { path: "Home", to: path }),
  push: (path: string, _revision: string, head: string) =>
    call(push, {
      base: head,
      device: "phone",
      edits: [{ content: "new\n", path }],
      operation: "op-95000001",
    }),
  restore: (path: string, revision: string) =>
    call(restore, { path, revision }),
} satisfies Record<string, Write>;

const blob = execFileSync("git", ["hash-object", "--stdin"], {
  encoding: "utf-8",
  input: THEIRS,
}).trim();
/** Whether main's history has the text, byte for byte. */
const holds = (root: string) =>
  gitIn(root, "rev-list", "--objects", "main").includes(blob);

/** Whether a write adds a note at the path, so the way that keeps the file out has to refuse it. */
const adds = (write: string, path: string) =>
  ["create", "move", "push", "restore"].includes(write) ||
  (write === "daily::append" && path === NAME);
/** A vault in which a note was at the path once, so there is a revision to restore and edit. */
interface Prepared {
  readonly head: string;
  readonly revision: string;
  readonly root: string;
}
const prepare = async (path: string): Promise<Prepared> => {
  const root = await vault({ "Home.md": "home\n", [path]: "ours\n" });
  const { revision } = await ok(root, call(read, { path: "Home" }));
  await ok(root, call(remove, { path }));
  const { head } = await ok(
    root,
    call(hello, { device: "phone", name: "Phone" })
  );
  assert.ok(head !== null);
  await rm(at(root, "Sub"), { force: true, recursive: true });
  return { head, revision, root };
};

// One per path, copied for each case.
const prepared = new Map<string, Prepared>();
beforeAll(async () => {
  const paths = [...new Set(Object.values(WAYS).map(({ path }) => path))];
  const vaults = await Promise.all(paths.map(prepare));
  for (const [index, made] of vaults.entries()) {
    prepared.set(paths[index] ?? "", made);
  }
});

for (const [name, way] of Object.entries<Way>(WAYS)) {
  for (const [write, make] of Object.entries<Write>(WRITES)) {
    test(`with ${name}, ${write} does not lose the text that is there`, async ({
      onTestFinished,
    }) => {
      const { path, put, why } = way;
      const made = prepared.get(path);
      assert.ok(made !== undefined);
      const { head, revision } = made;
      const root = await vault();
      await cp(made.root, root, { recursive: true });
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });
      await put(root);
      const { result } = await run(root, make(path, revision, head));
      await chmod(at(root, path), 0o644).catch(() => null);
      const now = await readFile(at(root, path), "utf-8").catch(() => null);
      const main = gitIn(root, "rev-parse", "main");
      if (why === undefined) {
        // The file came into the history first, so whatever the write did, its text is there.
        assert.ok(holds(root));
        assert.notEqual(main, head);
        return;
      }
      assert.equal(now, THEIRS);
      assert.ok(!holds(root));
      if (adds(write, path)) {
        assert.ok(
          result._tag === "Failure" && result.failure instanceof BadPath,
          JSON.stringify(result)
        );
        assert.match(result.failure.message, why);
      }
      // Main stays where it was, but for the daily note, which is another file for these paths.
      if (write === "daily::append" && path !== NAME) {
        assert.equal(result._tag, "Success");
      } else {
        assert.equal(main, head, "main has moved");
      }
    });
  }
}
