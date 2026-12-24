// The first call after an update, in a vault the worker made before its history held the files' own
// bytes: whatever was done to the folder by hand meanwhile, every function still works.
import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  append,
  appendDaily,
  BadPath,
  backlinks,
  changes,
  conflicts,
  create,
  devices,
  edit,
  fetch,
  graph,
  hello,
  history,
  list,
  move,
  NoteNotFound,
  pull,
  push,
  read,
  readDaily,
  remove,
  resolve,
  restore,
  search,
  status,
  tags,
} from "../src/contracts.ts";
import { gitIn, no, ok, olderVault, vault } from "./vault-run.ts";

const at = (root: string, path: string) => nodePath.join(root, path);

/** Every function once, on notes nobody touched; each must answer. */
const everyFunction = Effect.gen(function* everyFunctionEffect() {
  const { revision } = yield* call(read, { path: "Home" });
  const device = "phone";
  yield* call(list, {});
  yield* call(search, { query: "home" });
  yield* call(backlinks, { path: "Home" });
  yield* call(graph, {});
  yield* call(tags, {});
  yield* call(hello, { device, name: "Phone" });
  yield* call(pull, { device, since: null });
  yield* call(fetch, { path: "Home.md", revision });
  yield* call(append, { path: "Home", text: "more" });
  yield* call(appendDaily, { date: "2026-12-24", text: "today" });
  yield* call(readDaily, { date: "2026-12-24" });
  const made = yield* call(create, { content: "new\n", path: "New" });
  yield* call(edit, {
    content: "edited\n",
    path: "New",
    revision: made.commit,
  });
  yield* call(move, { path: "New", to: "Moved" });
  yield* call(remove, { path: "Moved" });
  yield* call(restore, { path: "New", revision: made.commit });
  const operation = "op-90000001";
  const pushed = yield* call(push, {
    base: revision,
    device,
    edits: [{ content: "theirs\n", path: "Home.md" }],
    operation,
  });
  assert.equal(pushed.status, "conflict");
  yield* call(status, { operation });
  const [waiting] = (yield* call(conflicts, {})).conflicts;
  assert.ok(waiting !== undefined);
  yield* call(resolve, {
    choices: [{ keep: "write", path: "Home.md" }],
    conflict: waiting.conflict,
  });
  yield* call(history, {});
  yield* call(changes, { from: revision });
  yield* call(devices, {});
});

/** What was done by hand, and what the vault then has of the notes it was done to. */
const BY_HAND: readonly (readonly [
  string,
  (root: string) => Promise<void>,
  readonly string[],
])[] = [
  [
    "a note was deleted",
    async (root) => {
      await rm(at(root, "Gone.md"));
    },
    ["Closed.md", "Folder/a.md", "Home.md"],
  ],
  [
    "a note was renamed",
    async (root) => {
      await rename(at(root, "Gone.md"), at(root, "Renamed.md"));
    },
    ["Closed.md", "Folder/a.md", "Home.md", "Renamed.md"],
  ],
  [
    "a note was made unreadable",
    async (root) => {
      await writeFile(at(root, "Closed.md"), "changed\n");
      await chmod(at(root, "Closed.md"), 0o000);
    },
    ["Closed.md", "Folder/a.md", "Gone.md", "Home.md"],
  ],
  [
    "a folder was deleted",
    async (root) => {
      await rm(at(root, "Folder"), { recursive: true });
    },
    ["Closed.md", "Gone.md", "Home.md"],
  ],
  [
    "a file took a folder's place",
    async (root) => {
      await rm(at(root, "Folder"), { recursive: true });
      await writeFile(at(root, "Folder"), "a file\n");
    },
    ["Closed.md", "Folder", "Gone.md", "Home.md"],
  ],
  [
    "a folder was made unreadable",
    async (root) => {
      await chmod(at(root, "Folder"), 0o000);
    },
    ["Closed.md", "Folder/a.md", "Gone.md", "Home.md"],
  ],
];

for (const [what, change, expected] of BY_HAND) {
  test(`an older vault opens after ${what}, and every function works`, async ({
    onTestFinished,
  }) => {
    const root = await vault({
      "Closed.md": "closed\r\n",
      "Folder/a.md": "a\n",
      "Gone.md": "gone\n",
      "Home.md": "home\r\n",
    });
    const commit = await olderVault(root);
    await writeFile(at(root, ".gitattributes"), "* text=auto\n");
    const before = commit();
    await change(root);
    onTestFinished(async () => {
      await mkdir(at(root, "Folder"), { recursive: true }).catch(() => null);
      await chmod(at(root, "Folder"), 0o755).catch(() => null);
    });

    const first = await ok(root, call(read, { path: "Home" }));
    assert.deepEqual(
      gitIn(root, "ls-tree", "-r", "--name-only", first.revision).split("\n"),
      expected
    );
    // The history has the file's own line ends now, and still what it had.
    assert.equal(
      await ok(
        root,
        Effect.map(
          call(fetch, { path: "Home.md", revision: first.revision }),
          ({ data }) => data
        )
      ),
      "home\r\n"
    );
    assert.equal(gitIn(root, "merge-base", before, first.revision), before);
    await ok(root, everyFunction);
    assert.equal(await readFile(at(root, "Home.md"), "utf-8"), "theirs\n");
  });
}

test("a note kept out of the folder on purpose, its tracking off, is not deleted by the update", async () => {
  const root = await vault({ "Away.md": "away\n", "Home.md": "home\n" });
  const commit = await olderVault(root);
  commit();
  gitIn(root, "update-index", "--skip-worktree", "Away.md");
  await rm(at(root, "Away.md"));
  const { revision } = await ok(root, call(read, { path: "Home" }));
  assert.equal(gitIn(root, "show", `${revision}:Away.md`), "away");
  const failure = await no(root, call(read, { path: "Away" }));
  assert.ok(failure instanceof NoteNotFound);
  const refused = await no(root, call(append, { path: "Away", text: "more" }));
  assert.ok(refused instanceof BadPath);
  assert.match(refused.message, /its tracking was switched off by hand/u);
});
