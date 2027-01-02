// A note is followed through its names: moved in one step or in two, brought back, or written anew
// under an old name.
import assert from "node:assert/strict";
import { rename, rm, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  append,
  bin,
  create,
  edit,
  move,
  push,
  remove,
  restore,
} from "../src/contracts.ts";
import { lineageOf } from "../src/lineage.ts";
import { gitIn, ok, vault } from "./vault-run.ts";

/** Each note: its paths, how many texts it had, and who took it away. */
const told = async (root: string) => {
  const notes = await Effect.runPromise(lineageOf(root));
  return notes
    .map(({ blobs, deleted, path, paths }) =>
      [
        path,
        paths.size > 1
          ? `was ${[...paths]
              .filter((each) => each !== path)
              .toSorted()
              .join(",")}`
          : "",
        `${blobs.size} texts`,
        deleted === undefined ? "" : `gone by ${deleted.by} ${deleted.name}`,
      ]
        .filter((part) => part !== "")
        .join(" | ")
    )
    .toSorted();
};

const pushed = async (root: string, edits: Record<string, string | null>) =>
  await ok(
    root,
    call(push, {
      base: gitIn(root, "rev-parse", "main"),
      device: "laptop",
      edits: Object.entries(edits).map(([path, content]) => ({
        content,
        path,
      })),
      operation: `operation-${Object.keys(edits)
        .join("-")
        .replaceAll(/[^A-Za-z0-9-]/gu, ".")}`,
    })
  );

test("a moved note is one note with all its texts, a deleted one says who took it away", async () => {
  const root = await vault({
    "Empty.md": "",
    "Plan.md": "one\n",
    "Void.md": "",
  });
  await ok(
    root,
    Effect.gen(function* changesByAgents() {
      yield* call(append, { path: "Plan", text: "two" });
      yield* call(move, { path: "Plan", to: "Projects/Plan" });
      yield* call(append, { path: "Projects/Plan", text: "three" });
      yield* call(create, { content: "short\n", path: "Short" });
      yield* call(remove, { path: "Short" });
      yield* call(remove, { path: "Void" });
    })
  );
  assert.deepEqual(await told(root), [
    "Empty.md | 1 texts",
    "Projects/Plan.md | was Plan.md | 3 texts",
    "Short.md | 1 texts | gone by agent Agent",
    "Void.md | 1 texts | gone by agent Agent",
  ]);
});

test("a move in two steps, either one first, is a move", async () => {
  const [a, b] = [
    "a line of its own\n".repeat(12),
    "b line of its own\n".repeat(12),
  ];
  const root = await vault({ "A.md": a, "B.md": b, "C.md": "c\n" });
  const at = (name: string) => nodePath.join(root, name);
  // Each look takes in what was done in the folder since the last one.
  const look = async () => await ok(root, call(bin, {}));
  await look();
  await writeFile(at("A2.md"), a);
  await look();
  await rm(at("A.md"));
  await look();
  await rm(at("B.md"));
  await look();
  await writeFile(at("B2.md"), b);
  await look();
  await pushed(root, { "C.md": null });
  assert.deepEqual(await told(root), [
    "A2.md | was A.md | 1 texts",
    "B2.md | was B.md | 1 texts",
    "C.md | 1 texts | gone by device laptop",
  ]);
});

test("a note written anew under an old name is another one, and one brought back is the same", async () => {
  const root = await vault({ "Plan.md": "old\n", "Seeds.md": "tomatoes\n" });
  await ok(root, call(bin, {}));
  const before = gitIn(root, "rev-parse", "main");
  await rm(nodePath.join(root, "Plan.md"));
  await rename(
    nodePath.join(root, "Seeds.md"),
    nodePath.join(root, "Garden.md")
  );
  await ok(root, call(bin, {}));
  await writeFile(nodePath.join(root, "Plan.md"), "new\n");
  await ok(root, call(bin, {}));
  await ok(
    root,
    Effect.gen(function* backAgain() {
      yield* call(remove, { path: "Garden" });
      yield* call(restore, { path: "Seeds", revision: before });
    })
  );
  assert.deepEqual(await told(root), [
    "Plan.md | 1 texts",
    "Plan.md | 1 texts | gone by folder Notes folder",
    "Seeds.md | was Garden.md | 1 texts",
  ]);
});

test("a deleted note brought back with an older text is that note, one written anew with it is not", async () => {
  const root = await vault({});
  await ok(
    root,
    Effect.gen(function* writtenAnew() {
      yield* call(create, { content: "one\n", path: "Plan" });
      yield* call(append, { path: "Plan", text: "two" });
      yield* call(remove, { path: "Plan" });
      yield* call(create, { content: "one\n", path: "Plan" });
    })
  );
  assert.deepEqual(await told(root), [
    "Plan.md | 1 texts",
    "Plan.md | 2 texts | gone by agent Agent",
  ]);
  await ok(
    root,
    Effect.gen(function* olderTextBack() {
      yield* call(create, { content: "a\n", path: "Bees" });
      const { commit } = yield* call(append, { path: "Bees", text: "b" });
      yield* call(append, { path: "Bees", text: "c" });
      yield* call(remove, { path: "Bees" });
      yield* call(restore, { path: "Bees", revision: commit });
    })
  );
  assert.deepEqual(await told(root), [
    "Bees.md | 3 texts",
    "Plan.md | 1 texts",
    "Plan.md | 2 texts | gone by agent Agent",
  ]);
  const { notes } = await ok(root, call(bin, {}));
  assert.deepEqual(
    notes.map(({ path, versions }) => [path, versions]),
    [["Plan.md", 1]]
  );
});

test("a note brought back before the worker had its name now is that note too", async () => {
  const root = await vault({});
  await ok(
    root,
    Effect.gen(function* olderTextBack() {
      const { commit } = yield* call(create, { content: "a\n", path: "Bees" });
      yield* call(append, { path: "Bees", text: "b" });
      yield* call(remove, { path: "Bees" });
      yield* call(restore, { path: "Bees", revision: commit });
    })
  );
  const again = (message: string) => {
    const commit = gitIn(
      root,
      "-c",
      "user.name=Agent",
      "-c",
      "user.email=",
      "commit-tree",
      "main^{tree}",
      "-p",
      "main^",
      "-m",
      message
    );
    gitIn(root, "update-ref", "refs/heads/main", commit);
  };
  again("obsidian::restore Bees.md");
  assert.deepEqual(await told(root), ["Bees.md | 2 texts"]);
  again("obsidian::page::bring-back Bees.md");
  assert.deepEqual(await told(root), ["Bees.md | 2 texts"]);
  again("obsidian::create Bees.md");
  assert.deepEqual(await told(root), [
    "Bees.md | 1 texts",
    "Bees.md | 2 texts | gone by agent Agent",
  ]);
});

test("of two notes deleted at one place, the one whose text is brought back comes back", async () => {
  const root = await vault({});
  const { first, second } = await ok(
    root,
    Effect.gen(function* twoFromOneTemplate() {
      const one = yield* call(create, { content: "day\n", path: "Day" });
      yield* call(append, { path: "Day", text: "met Ann" });
      yield* call(remove, { path: "Day" });
      const two = yield* call(create, { content: "day\n", path: "Day" });
      yield* call(append, { path: "Day", text: "met Bo" });
      yield* call(append, { path: "Day", text: "met Cy" });
      yield* call(remove, { path: "Day" });
      return { first: one.commit, second: two.commit };
    })
  );
  await ok(root, call(restore, { path: "Day", revision: first }));
  assert.deepEqual(await told(root), [
    "Day.md | 2 texts",
    "Day.md | 3 texts | gone by agent Agent",
  ]);
  await ok(
    root,
    Effect.gen(function* theOther() {
      yield* call(remove, { path: "Day" });
      yield* call(restore, { path: "Day", revision: second });
    })
  );
  assert.deepEqual(await told(root), [
    "Day.md | 2 texts | gone by agent Agent",
    "Day.md | 3 texts",
  ]);
});

test("two notes made from one template stay two, whichever goes first", async () => {
  const template = "# Day\n\n- [ ] \n";
  const root = await vault({ "Mon.md": template });
  const written = await ok(
    root,
    call(append, { path: "Mon", text: "met Ann" })
  );
  await ok(
    root,
    Effect.gen(function* backToTheTemplate() {
      yield* call(edit, {
        content: template,
        path: "Mon",
        revision: written.commit,
      });
      yield* call(remove, { path: "Mon" });
      yield* call(create, { content: template, path: "Tue" });
      yield* call(create, { content: template, path: "Wed" });
      yield* call(remove, { path: "Tue" });
      // Back at a place of its own it is the same note, however short.
      yield* call(create, { content: template, path: "Mon" });
    })
  );
  assert.deepEqual(await told(root), [
    "Mon.md | 2 texts",
    "Tue.md | 1 texts | gone by agent Agent",
    "Wed.md | 1 texts",
  ]);
});
