// Erased for good means that the text is in no object of the repository any more, loose or packed,
// under none of the note's names, and that no one brings it back. The rest of the vault goes on:
// its history, the other notes, and devices that were away.
import assert from "node:assert/strict";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  append,
  bin,
  changes,
  conflicts,
  create,
  edit,
  eraseNote,
  forgetVersions,
  history,
  list,
  move,
  push,
  read,
  remove,
  resolve,
  restore,
} from "../src/contracts.ts";
import { emptyBin, eraseAgain } from "../src/erase.ts";
import {
  erased,
  erasingOf,
  forgettingOf,
  forgotten,
  main,
  pushed,
  pushOf,
} from "./erase-run.ts";
import { gitIn, holding, no, ok, vault } from "./vault-run.ts";

/** A time that many days from now. */
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);

/** A vault whose note Secret.md had three texts and two names, and is deleted. */
const withSecret = async (packed: boolean) => {
  const root = await vault({ "Other.md": "other\n", "Secret.md": "hunter1\n" });
  await ok(
    root,
    Effect.gen(function* secretLife() {
      yield* call(append, { path: "Secret", text: "hunter2" });
      yield* call(move, { path: "Secret", to: "Box/Secret" });
      yield* call(append, { path: "Box/Secret", text: "hunter3" });
      yield* call(append, { path: "Other", text: "more" });
      yield* call(remove, { path: "Box/Secret" });
    })
  );
  if (packed) {
    gitIn(root, "repack", "-adq");
  }
  assert.equal(holding(root, "hunter1"), 3);
  return root;
};

for (const packed of [false, true]) {
  test(`an erased note is in no object any more, ${packed ? "packed" : "loose"}, and the rest goes on`, async () => {
    const root = await withSecret(packed);
    const before = gitIn(root, "log", "--format=%H", "main");
    const went = await erased(root, "Box/Secret");
    assert.deepEqual(went, { erased: 3, kept: 0, path: "Box/Secret.md" });
    assert.equal(holding(root, "hunter"), 0);
    assert.equal(gitIn(root, "log", "--format=%H", "main"), before);
    const [binned, past, differ, other] = await ok(
      root,
      Effect.all([
        call(bin, {}),
        call(history, { path: "Box/Secret" }),
        call(changes, {}),
        call(read, { path: "Other" }),
      ])
    );
    assert.deepEqual(binned.notes, []);
    assert.ok(past.entries.length >= 2);
    assert.deepEqual(differ.changes, [{ change: "added", path: "Other.md" }]);
    assert.equal(other.content, "other\nmore\n");
    const start = before.split("\n").at(-1) ?? "";
    const failure = await no(
      root,
      call(restore, { path: "Secret", revision: start })
    );
    assert.equal(failure._tag, "NoteNotFound");
    // The vault takes changes as before, also a note of the same name.
    await ok(root, call(create, { content: "new\n", path: "Box/Secret" }));
  });
}

test("nothing is erased without the person's yes to exactly that call", async () => {
  const root = await withSecret(false);
  const failure = await no(
    root,
    call(eraseNote, await erasingOf(root, "Box/Secret"))
  );
  assert.equal(failure._tag, "NeedsPersonApproval");
  const forgets = await no(
    root,
    call(forgetVersions, await forgettingOf(root, "Other"))
  );
  assert.equal(forgets._tag, "NeedsPersonApproval");
  assert.equal(holding(root, "hunter"), 3);
});

test("forgetting the older versions keeps the note as it is", async () => {
  const root = await vault({ "Plan.md": "hunter1\nplan\n" });
  const { revision } = await ok(root, call(read, { path: "Plan" }));
  await ok(
    root,
    Effect.gen(function* cleaned() {
      yield* call(edit, { content: "plan\n", path: "Plan", revision });
      yield* call(move, { path: "Plan", to: "Projects/Plan" });
    })
  );
  assert.deepEqual(await forgotten(root, "Projects/Plan"), {
    erased: 1,
    kept: 0,
    path: "Projects/Plan.md",
  });
  assert.equal(holding(root, "hunter"), 0);
  const { content } = await ok(root, call(read, { path: "Projects/Plan" }));
  assert.equal(content, "plan\n");
});

test("a text another note has, or had, stays and is counted", async () => {
  const root = await vault({
    "A.md": "same\n",
    "B.md": "same\n",
    "C.md": "c\n",
  });
  await ok(
    root,
    Effect.gen(function* apart() {
      yield* call(append, { path: "A", text: "only a" });
      yield* call(remove, { path: "A" });
    })
  );
  assert.deepEqual(await erased(root, "A"), {
    erased: 1,
    kept: 1,
    path: "A.md",
  });
  const { content } = await ok(root, call(read, { path: "B" }));
  assert.equal(content, "same\n");
});

test("only what the person deleted on a device goes by itself, and only when it is due", async () => {
  const root = await vault({
    "By agent.md": "from an agent\n",
    "By device.md": "from a device\n",
    "By hand.md": "in the folder\n",
  });
  await ok(root, call(list, {}));
  await pushed(root, main(root), { "By device.md": null });
  await ok(root, call(remove, { path: "By agent" }));
  await rm(nodePath.join(root, "By hand.md"));
  const { notes } = await ok(root, call(bin, {}));
  const due = notes.map(
    ({ by, goes }) => `${by} ${goes === null ? "stays" : "goes"}`
  );
  assert.deepEqual(due.toSorted(), [
    "agent stays",
    "device goes",
    "folder stays",
  ]);
  assert.equal(await Effect.runPromise(emptyBin(root, 30, inDays(29))), 0);
  assert.equal(await Effect.runPromise(emptyBin(root, 30, inDays(31))), 1);
  assert.equal(await Effect.runPromise(emptyBin(root, 30, inDays(9999))), 0);
  assert.deepEqual(
    ["from an agent", "from a device", "in the folder"].map((text) =>
      holding(root, text)
    ),
    [1, 0, 1]
  );
});

test("a device that was away cannot send an erased text again, and its other changes land", async () => {
  const root = await withSecret(false);
  const old = gitIn(root, "rev-list", "--max-parents=0", "main");
  await erased(root, "Box/Secret");
  const failure = await no(
    root,
    call(push, pushOf(null, { "Secret.md": "hunter1\n" }))
  );
  assert.equal(failure._tag, "BadPath");
  // An edit of another note, and a rename-like change, on a revision that had the erased text.
  const landed = await pushed(root, old, { "New.md": "hunter1 or so\n" });
  assert.equal(landed.status, "landed");
  assert.equal(
    await readFile(nodePath.join(root, "New.md"), "utf-8"),
    "hunter1 or so\n"
  );
  assert.equal(holding(root, "hunter2"), 0);
});

test("a change made on a version that was erased waits for the person, and settles", async () => {
  const root = await vault({ "Plan.md": "hunter1\nplan\n", "Side.md": "s\n" });
  const { revision } = await ok(root, call(read, { path: "Plan" }));
  await ok(root, call(edit, { content: "plan\n", path: "Plan", revision }));
  await forgotten(root, "Plan");
  const waits = await pushed(root, revision, {
    "Plan.md": "plan\nfrom the laptop\n",
    "Side.md": "side\n",
  });
  assert.equal(waits.status, "conflict");
  const { conflicts: listed } = await ok(root, call(conflicts, {}));
  assert.deepEqual(
    listed.map(({ paths }) => paths),
    [["Plan.md"]]
  );
  await ok(
    root,
    call(resolve, {
      choices: [{ keep: "write", path: "Plan.md" }],
      conflict: listed[0]?.conflict ?? "",
    })
  );
  const { content } = await ok(root, call(read, { path: "Plan" }));
  assert.equal(content, "plan\nfrom the laptop\n");
});

test("an older copy of the vault put back loses the erased texts again, beside the newer list", async () => {
  const root = await withSecret(false);
  const copy = await vault({});
  await cp(root, copy, { recursive: true });
  await erased(root, "Box/Secret");
  const names = [".git", "obsidian-erased"] as const;
  await writeFile(
    nodePath.join(copy, ...names),
    await readFile(nodePath.join(root, ...names))
  );
  assert.equal(holding(copy, "hunter"), 3);
  assert.equal(await Effect.runPromise(eraseAgain(copy)), 3);
  assert.equal(holding(copy, "hunter"), 0);
});

test("a text that is missing without having been erased stays an error", async () => {
  const root = await vault({ "Gone.md": "gone\n", "Plan.md": "plan\n" });
  await ok(root, call(list, {}));
  const old = main(root);
  const lost = gitIn(root, "rev-parse", "main:Gone.md");
  await ok(root, call(remove, { path: "Gone" }));
  await rm(
    nodePath.join(root, ".git/objects", lost.slice(0, 2), lost.slice(2))
  );
  const failure = await no(
    root,
    call(push, pushOf(old, { "New.md": "from an old revision\n" }))
  );
  assert.equal(failure._tag, "FolderUnavailable");
});

test("what a waiting conflict needs stays until the person has chosen", async () => {
  const root = await vault({ "Plan.md": "hunter1\n" });
  await ok(root, call(list, {}));
  const old = main(root);
  const { revision } = await ok(root, call(read, { path: "Plan" }));
  await ok(root, call(edit, { content: "plan\n", path: "Plan", revision }));
  const waits = await pushed(root, old, { "Plan.md": "hunter1 laptop\n" });
  assert.equal(waits.status, "conflict");
  const { versions: many } = await forgettingOf(root, "Plan");
  assert.equal(many, 0);
  // The older text, the laptop's, and the file with both sides' lines that the clash left.
  assert.equal(holding(root, "hunter"), 3);
  const { conflicts: listed } = await ok(root, call(conflicts, {}));
  await ok(
    root,
    call(resolve, {
      choices: [{ keep: "vault", path: "Plan.md" }],
      conflict: listed[0]?.conflict ?? "",
    })
  );
  await forgotten(root, "Plan");
  assert.equal(holding(root, "hunter"), 0);
});
