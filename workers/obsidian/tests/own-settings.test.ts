// Git here takes only the worker's own settings: a vault whose `.git` says anything else is refused,
// named and left as it is, and what the machine or the worker's own environment say does not count.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";
import { call } from "iii-effect";
import { afterEach, test, vi } from "vitest";

import { append, FolderUnavailable, read } from "../src/contracts.ts";
import { eraseTexts } from "../src/erase.ts";
import { gitIn, no, ok, vault } from "./vault-run.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

/** A program that leaves a file when it runs. */
const program = async () => {
  const dir = await vault();
  const path = nodePath.join(dir, "program");
  await writeFile(path, `#!/bin/sh\ntouch "${dir}/ran"\ncat < /dev/null\n`);
  await chmod(path, 0o755);
  return { path, ran: () => existsSync(nodePath.join(dir, "ran")) };
};

const opened = async () => {
  const root = await vault({ "Home.md": "home\n" });
  await ok(root, call(read, { path: "Home" }));
  return root;
};

const at = (root: string, ...names: string[]) => nodePath.join(root, ...names);

const settingRefused = async (root: string) => {
  const failure = await no(root, call(append, { path: "Home", text: "more" }));
  assert.ok(failure instanceof FolderUnavailable, JSON.stringify(failure));
  assert.equal(failure.code, "git-settings");
  return failure.setting;
};

/** Each setting, and how it is named. */
const SETTINGS = {
  "core.fsmonitor": "core.fsmonitor",
  "core.hooksPath": "core.hookspath",
  "extensions.worktreeConfig": "extensions.worktreeconfig",
  "filter.mine.clean": "filter.*.clean",
  "hook.mine.command": "hook.*.command",
  "includeIf.gitdir:/some.where/.path": "includeif.*.path",
  "merge.mine.driver": "merge.*.driver",
  "user.name": "user.name",
};

for (const [key, name] of Object.entries(SETTINGS)) {
  test(`a vault with ${key} in its config is refused, and goes on without it`, async () => {
    const root = await opened();
    const { path, ran } = await program();
    const before = gitIn(root, "rev-parse", "main");
    await writeFile(
      at(root, ".gitattributes"),
      "*.md filter=mine merge=mine\n"
    );
    await writeFile(at(root, "Home.md"), "home\nby hand\n");
    // One is a yes or no, which git reads before anything else.
    gitIn(root, "config", key, key.startsWith("extensions.") ? "true" : path);
    assert.equal(await settingRefused(root), name);
    assert.equal(ran(), false);
    assert.equal(gitIn(root, "rev-parse", "main"), before);
    gitIn(root, "config", "--unset", key);
    await ok(root, call(append, { path: "Home", text: "more" }));
    const { content } = await ok(root, call(read, { path: "Home" }));
    assert.equal(content, "home\nby hand\nmore\n");
    assert.equal(ran(), false);
  });
}

test("a config that takes in another file is refused", async () => {
  const root = await opened();
  const { path, ran } = await program();
  const other = at(await vault(), "more");
  await writeFile(other, `[core]\n\tfsmonitor = ${path}\n`);
  await writeFile(at(root, ".git/config"), `[include]\n\tpath = ${other}\n`, {
    flag: "a",
  });
  assert.equal(await settingRefused(root), "include.path");
  assert.equal(ran(), false);
});

test("hooks in the vault's .git do not run", async () => {
  const root = await opened();
  const { path, ran } = await program();
  await Promise.all(
    ["post-checkout", "post-index-change", "reference-transaction"].map(
      async (hook) => {
        await symlink(path, at(root, ".git/hooks", hook));
      }
    )
  );
  await ok(root, call(append, { path: "Home", text: "more" }));
  assert.equal(ran(), false);
});

test("a .git that is no folder of its own is refused", async () => {
  const root = await opened();
  const away = at(await vault(), "away");
  await rename(at(root, ".git"), away);
  await writeFile(at(root, ".git"), `gitdir: ${away}\n`);
  assert.equal(await settingRefused(root), ".git");
  await rm(at(root, ".git"));
  await symlink(away, at(root, ".git"));
  assert.equal(await settingRefused(root), ".git");
  await rm(at(root, ".git"));
  await rename(away, at(root, ".git"));
  await writeFile(at(root, ".git/commondir"), "../elsewhere\n");
  assert.equal(await settingRefused(root), "commondir");
  await rm(at(root, ".git/commondir"));
  await rename(at(root, ".git/info"), away);
  await symlink(away, at(root, ".git/info"));
  assert.equal(await settingRefused(root), "info");
  await rm(at(root, ".git/info"));
  await rename(away, at(root, ".git/info"));
  await ok(root, call(append, { path: "Home", text: "more" }));
});

test("what the worker's environment tells git does not count", async () => {
  const root = await opened();
  const { path, ran } = await program();
  vi.stubEnv("GIT_EXTERNAL_DIFF", path);
  vi.stubEnv("GIT_DIR", at(await vault(), "elsewhere"));
  vi.stubEnv("GIT_CONFIG_COUNT", "1");
  vi.stubEnv("GIT_CONFIG_KEY_0", "core.fsmonitor");
  vi.stubEnv("GIT_CONFIG_VALUE_0", path);
  await ok(root, call(append, { path: "Home", text: "more" }));
  const { content } = await ok(root, call(read, { path: "Home" }));
  assert.equal(content, "home\nmore\n");
  assert.equal(ran(), false);
});

test("the history holds the files' own bytes, also when the attributes change meanwhile", async () => {
  const root = await opened();
  await writeFile(at(root, ".git/info/attributes"), "*.md text eol=lf\n", {
    flag: "a",
  });
  await writeFile(at(root, "Lines.md"), "one\r\ntwo\r\n");
  await ok(root, call(append, { path: "Home", text: "more" }));
  assert.equal(gitIn(root, "show", "main:Lines.md"), "one\r\ntwo");
});

test("git takes the vault's own repository, never the folder itself", async () => {
  const root = await opened();
  const { path, ran } = await program();
  // What a repository without a work tree is made of, beside the notes.
  await cp(at(root, ".git"), root, { recursive: true });
  await writeFile(at(root, "config"), `[core]\n\tfsmonitor = ${path}\n`, {
    flag: "a",
  });
  await rm(at(root, ".git/HEAD"));
  const failure = await no(root, call(append, { path: "Home", text: "more" }));
  assert.ok(failure instanceof FolderUnavailable, JSON.stringify(failure));
  await rm(at(root, ".git"), { recursive: true });
  assert.equal(await settingRefused(root), ".git");
  assert.equal(ran(), false);
});

test("another repository inside the folder is never looked into", async () => {
  const root = await opened();
  const { path, ran } = await program();
  const inside = at(root, "Inside");
  await mkdir(inside);
  gitIn(inside, "init", "-q");
  gitIn(
    inside,
    "-c",
    "user.name=x",
    "-c",
    "user.email=x@example.com",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "theirs"
  );
  const head = gitIn(inside, "rev-parse", "HEAD");
  gitIn(inside, "config", "core.fsmonitor", path);
  gitIn(root, "update-index", "--add", "--cacheinfo", `160000,${head},Inside`);
  await writeFile(at(inside, "theirs.md"), "theirs\n");
  await ok(root, call(append, { path: "Home", text: "more" }));
  assert.equal(ran(), false);
  assert.equal(gitIn(root, "ls-tree", "-r", "--name-only", "main"), "Home.md");
  assert.ok(existsSync(at(inside, "theirs.md")));
});

test("a file of the worker's is replaced, never written through or taken from elsewhere", async () => {
  const root = await opened();
  const other = at(await vault({ "theirs.txt": "theirs\n" }), "theirs.txt");
  const files = ["info/attributes", "obsidian-erased"].map((name) =>
    at(root, ".git", name)
  );
  await Promise.all(
    files.map(async (file) => {
      await rm(file, { force: true });
      await symlink(other, file);
    })
  );
  await ok(root, call(append, { path: "Home", text: "more" }));
  await Effect.runPromise(eraseTexts(root, new Set(["a".repeat(40)])));
  assert.equal(await readFile(other, "utf-8"), "theirs\n");
  const now = await Promise.all(
    files.map(async (file) => {
      const info = await lstat(file);
      return [info.isFile(), await readFile(file, "utf-8")] as const;
    })
  );
  assert.deepEqual(
    now.map(([isFile, text]) => [isFile, text.includes("theirs")]),
    [
      [true, false],
      [true, false],
    ]
  );
});
