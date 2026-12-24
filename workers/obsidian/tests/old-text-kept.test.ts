// The rule behind every write: a file that is there is replaced only when its old bytes are in the
// vault's history. Whatever keeps a file out of it, each write leaves the file or has its text.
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

import { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test, vi } from "vitest";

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

/** Every way a file can be on disk and not in the history, or its last edit not be seen. */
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

/** The writes, each aimed at the path; `revision` is one that had a note there. */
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

/** The writes that add a note where the vault has none, which `why` has to refuse. */
const ADDS: ReadonlySet<string> = new Set([
  "create",
  "move",
  "push",
  "restore",
]);
/** Two rounds, each on a copy of its own, so none is long. */
const ROUNDS = [
  ["append", "create", "daily::append", "delete"],
  ["edit", "move", "push", "restore"],
] as const;

/** One vault per path, in which a note was there once, so there is a revision to restore and edit. */
const prepared = new Map<string, Promise<Prepared>>();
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
const copyOf = async (path: string): Promise<Prepared> => {
  const made = prepared.get(path) ?? prepare(path);
  prepared.set(path, made);
  const { head, revision, root } = await made;
  const copy = await vault();
  await cp(root, copy, { recursive: true });
  return { head, revision, root: copy };
};

for (const [name, way] of Object.entries<Way>(WAYS)) {
  for (const round of ROUNDS) {
    test(`with ${name}, no write loses the text that is there (${round.join(", ")})`, async ({
      onTestFinished,
    }) => {
      const { path, put, why } = way;
      const { head, revision, root } = await copyOf(path);
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });
      await put(root);
      const { result } = await run(
        root,
        Effect.all(
          round.map((write) => {
            const made: Write = WRITES[write];
            return Effect.result(made(path, revision, head)).pipe(
              Effect.map((done) => ({ done, write }))
            );
          })
        )
      );
      assert.ok(result._tag === "Success");
      for (const { done, write } of result.success) {
        if (why !== undefined && ADDS.has(write)) {
          assert.ok(
            done._tag === "Failure" && done.failure instanceof BadPath,
            `${write}: ${JSON.stringify(done)}`
          );
          assert.match(done.failure.message, why, write);
        }
      }
      await chmod(at(root, path), 0o644).catch(() => null);
      const now = await readFile(at(root, path), "utf-8").catch(() => null);
      const said = JSON.stringify(result.success);
      assert.ok(now === THEIRS || holds(root), said);
      // Only what the vault may take in is ever replaced.
      assert.equal(holds(root), why === undefined, said);
    });
  }
}
