// While a .gitignore cannot be used, nothing new comes in below it: what it names would be in the
// history, and on every device, for good.
import assert from "node:assert/strict";
import {
  chmod,
  readFile,
  readlink,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";
import { call, eventText } from "iii-effect";
import { test } from "vitest";

import {
  append,
  BadPath,
  create,
  hello,
  list,
  move,
  pull,
  push,
  read,
  remove,
  restore,
} from "../src/contracts.ts";
import { gitIn, ok, refusals, run, vault } from "./vault-run.ts";

const at = (root: string, path: string) => nodePath.join(root, path);

/** Ways Git cannot use a .gitignore, each at its path, and how to make it usable again. */
const UNUSABLE: readonly (readonly [
  string,
  (file: string) => Promise<void>,
])[] = [
  [
    "cannot be read",
    async (file) => {
      await writeFile(file, "Private/\nsecret.md\n");
      await chmod(file, 0o000);
    },
  ],
  [
    "is a symlink",
    async (file) => {
      const rules = nodePath.join(nodePath.dirname(file), ".rules");
      await writeFile(rules, "Private/\nsecret.md\n");
      await symlink(".rules", file);
    },
  ],
];

const usable = async (file: string) => {
  await rm(file);
  await writeFile(file, "Private/\nsecret.md\n");
};

const tracked = (root: string) => gitIn(root, "ls-files").split("\n");

for (const [why, spoil] of UNUSABLE) {
  test(`while .gitignore ${why}, nothing new comes in, the refusal names it, and the notes go on`, async () => {
    const root = await vault({ "Home.md": "home\n", "Old.md": "old\n" });
    const { revision } = await ok(root, call(read, { path: "Old" }));
    await ok(root, call(remove, { path: "Old" }));
    const { head } = await ok(
      root,
      call(hello, { device: "phone", name: "Phone" })
    );
    assert.ok(head !== null);
    await spoil(at(root, ".gitignore"));
    await writeFile(at(root, "secret.md"), "mine\n");

    const failures = await refusals(root, [
      call(create, { content: "new\n", path: "New" }),
      call(create, { content: "new\n", path: "secret" }),
      call(create, { content: "new\n", path: "Private/p" }),
      call(move, { path: "Home", to: "Moved" }),
      call(push, {
        base: head,
        device: "phone",
        edits: [{ content: "new\n", path: "New.md" }],
        operation: "op-91000001",
      }),
    ]);
    for (const failure of failures) {
      assert.ok(failure instanceof BadPath, JSON.stringify(failure));
      assert.match(
        failure.message,
        /the rules in "\.gitignore" cannot be read/u
      );
    }
    // What the vault had may come back, and what it has goes on, by an agent and by hand.
    await ok(root, call(restore, { path: "Old", revision }));
    await ok(root, call(remove, { path: "Old" }));
    await ok(root, call(append, { path: "Home", text: "more" }));
    await writeFile(at(root, "Home.md"), "by hand\n");
    const { listed, onDevice } = await ok(
      root,
      Effect.all({
        listed: call(list, {}),
        onDevice: call(pull, { device: "phone", since: null }),
      })
    );
    assert.deepEqual(
      listed.notes.map(({ path }) => path),
      ["Home.md"]
    );
    assert.deepEqual(
      onDevice.changes.map(({ path }) => path),
      ["Home.md"]
    );
    assert.equal(await readFile(at(root, "secret.md"), "utf-8"), "mine\n");
    assert.ok(!gitIn(root, "log", "main", "--name-only").includes("secret"));

    await usable(at(root, ".gitignore"));
    await ok(root, call(create, { content: "new\n", path: "New" }));
    assert.deepEqual(tracked(root), ["Home.md", "New.md"]);
  });
}

/** The vault's paths after one more call, as every device gets them. */
const inTheVault = async (root: string) => {
  await ok(root, call(append, { path: "Home", text: "more" }));
  const { changes } = await ok(
    root,
    call(pull, { device: "phone", since: null })
  );
  return changes.map(({ path }) => path).toSorted();
};

test("while the rules cannot be read, a note renamed or deleted by hand keeps its place in the vault", async () => {
  const root = await vault({
    "Folder/a.md": "a\n",
    "Gone.md": "gone\n",
    "Home.md": "home\n",
    "Note.md": "note\n",
    "Sub/b.md": "b\n",
  });
  await ok(root, call(hello, { device: "phone", name: "Phone" }));
  const before = await inTheVault(root);
  // The rules of one folder are enough: the new name may be the one they keep out.
  await writeFile(at(root, "Sub/.gitignore"), "p.md\n");
  await chmod(at(root, "Sub/.gitignore"), 0o000);
  await rename(at(root, "Note.md"), at(root, "Sub/p.md"));
  await rm(at(root, "Gone.md"));
  await rm(at(root, "Folder"), { recursive: true });
  await writeFile(at(root, "Folder"), "a file in its place\n");
  // The next write takes the folder in and names the file to put right, once.
  const more = call(append, { path: "Home", text: "more" });
  const { events } = await run(root, more);
  assert.match(
    eventText(events),
    /Sub\/\.gitignore.*no note leaves the vault by hand/u
  );
  assert.deepEqual(await inTheVault(root), before);
  const later = await run(root, more);
  assert.doesNotMatch(eventText(later.events), /no note leaves the vault/u);
  const refused = await refusals(root, [
    call(push, {
      base: gitIn(root, "rev-parse", "main"),
      device: "phone",
      edits: [{ content: "edited\n", path: "Note.md" }],
      operation: "op-94000001",
    }),
  ]);
  assert.ok(refused[0] instanceof BadPath, JSON.stringify(refused));
  assert.match(refused[0].message, /gone from the folder/u);

  // Once they can be read, the folder is what counts again.
  await chmod(at(root, "Sub/.gitignore"), 0o644);
  assert.deepEqual(await inTheVault(root), ["Folder", "Home.md", "Sub/b.md"]);
  assert.equal(await readFile(at(root, "Sub/p.md"), "utf-8"), "note\n");
});

test("a call cut off after it took a note out of the index does not take it out of the vault", async () => {
  const root = await vault({
    "Gone.md": "gone\n",
    "Home.md": "home\n",
    "Sub/b.md": "b\n",
  });
  const before = await inTheVault(root);
  await writeFile(at(root, "Sub/.gitignore"), "p.md\n");
  await chmod(at(root, "Sub/.gitignore"), 0o000);
  await rename(at(root, "Gone.md"), at(root, "Sub/p.md"));
  // As far as the call came: the index has let go of the note, main has not.
  gitIn(root, "update-index", "--remove", "Gone.md");
  assert.deepEqual(await inTheVault(root), before);

  await chmod(at(root, "Sub/.gitignore"), 0o644);
  assert.deepEqual(await inTheVault(root), ["Home.md", "Sub/b.md"]);
});

test("a note removed by hand before the folder had a device's edit of it holds up no write", async () => {
  const root = await vault({
    "Home.md": "home\n",
    "Note.md": "note\n",
    "Sub/b.md": "b\n",
  });
  const { head } = await ok(
    root,
    call(hello, { device: "phone", name: "Phone" })
  );
  assert.ok(head !== null);
  await ok(
    root,
    call(push, {
      base: head,
      device: "phone",
      edits: [{ content: "edited\n", path: "Note.md" }],
      operation: "op-94000002",
    })
  );
  // The worker stopped before the folder followed, and the note went by hand meanwhile.
  gitIn(root, "update-ref", "refs/obsidian/folder", head);
  gitIn(root, "read-tree", head);
  await rm(at(root, "Note.md"));
  await writeFile(at(root, "Sub/.gitignore"), "p.md\n");
  await chmod(at(root, "Sub/.gitignore"), 0o000);
  assert.deepEqual(await inTheVault(root), ["Home.md", "Note.md", "Sub/b.md"]);
  assert.equal(await readFile(at(root, "Note.md"), "utf-8"), "edited\n");
});

test("the folder does not follow through a symlink that a person put in a folder's place", async () => {
  const root = await vault({
    "Folder/a.md": "a\n",
    "Home.md": "home\n",
    "Sub/b.md": "b\n",
  });
  const { head } = await ok(
    root,
    call(hello, { device: "phone", name: "Phone" })
  );
  assert.ok(head !== null);
  await ok(
    root,
    call(push, {
      base: head,
      device: "phone",
      edits: [{ content: "edited\n", path: "Folder/a.md" }],
      operation: "op-94000003",
    })
  );
  gitIn(root, "update-ref", "refs/obsidian/folder", head);
  gitIn(root, "read-tree", head);
  await rm(at(root, "Folder"), { recursive: true });
  await symlink("Sub", at(root, "Folder"));
  await writeFile(at(root, "Sub/.gitignore"), "p.md\n");
  await chmod(at(root, "Sub/.gitignore"), 0o000);
  const { result } = await run(
    root,
    call(append, { path: "Home", text: "more" })
  );
  assert.equal(await readlink(at(root, "Folder")), "Sub");
  assert.ok(result._tag === "Failure");
  assert.match(JSON.stringify(result.failure), /Folder/u);
});

test("rules for the whole vault that cannot be read keep new files out too", async () => {
  const root = await vault({ ".rules": "p.md\n", "Home.md": "home\n" });
  await ok(root, call(read, { path: "Home" }));
  gitIn(root, "config", "core.excludesFile", at(root, ".rules"));
  await writeFile(at(root, "p.md"), "mine\n");
  for (const file of [".rules", ".git/info/exclude"]) {
    // oxlint-disable-next-line no-await-in-loop -- one file after the other.
    await chmod(at(root, file), 0o000);
    // oxlint-disable-next-line no-await-in-loop -- the same.
    const [failure] = await refusals(root, [
      call(create, { content: "new\n", path: "New" }),
    ]);
    assert.ok(failure instanceof BadPath, JSON.stringify(failure));
    assert.ok(failure.message.includes(file), failure.message);
    // oxlint-disable-next-line no-await-in-loop -- the same.
    await chmod(at(root, file), 0o644);
  }
  assert.deepEqual(tracked(root), ["Home.md"]);
  await ok(root, call(create, { content: "new\n", path: "New" }));
  assert.deepEqual(tracked(root), ["Home.md", "New.md"]);
});

test("a folder's own .gitignore that cannot be read holds back that folder alone", async () => {
  const root = await vault({ "Home.md": "home\n", "Sub/a.md": "a\n" });
  await ok(root, call(read, { path: "Home" }));
  await writeFile(at(root, "Sub/.gitignore"), "p.md\n");
  await chmod(at(root, "Sub/.gitignore"), 0o000);
  await writeFile(at(root, "Sub/p.md"), "mine\n");
  await writeFile(at(root, "Beside.md"), "beside\n");
  await ok(root, call(append, { path: "Sub/a", text: "more" }));
  assert.deepEqual(tracked(root), ["Beside.md", "Home.md", "Sub/a.md"]);
  const [failure] = await refusals(root, [
    call(create, { content: "new\n", path: "Sub/New" }),
  ]);
  assert.ok(failure instanceof BadPath);
  assert.match(failure.message, /the rules in "Sub\/\.gitignore"/u);
  await ok(root, call(create, { content: "new\n", path: "New" }));
});
