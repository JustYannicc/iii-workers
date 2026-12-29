// The agents' folder: what agents make goes in it and is marked by its place alone, no write of
// theirs takes a note over its edge, and a person takes one out in Obsidian or on the disk.
import assert from "node:assert/strict";
import { readFile, rename, symlink } from "node:fs/promises";
import nodePath from "node:path";

import { Effect, Schema } from "effect";
import type { IIIWorker } from "iii-effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  AgentsFolder,
  append,
  appendDaily,
  backlinks,
  create,
  edit,
  list,
  move,
  push,
  read,
  readDaily,
  remove,
  restore,
  search,
} from "../src/contracts.ts";
import { settings } from "../src/settings.ts";
import { openFolder, readNote } from "../src/vault.ts";
import { run, vault } from "./vault-run.ts";

const done = async <A, E>(
  root: string,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const { result } = await run(root, effect, "Agents");
  if (result._tag === "Failure") {
    assert.fail(JSON.stringify(result.failure));
  }
  return result.success;
};

const openRoot = async (root: string) =>
  await Effect.runPromise(openFolder(root, [], "Agents"));

/** Why each call is refused: the edge it would cross, or the name of another failure. */
const refused = async (
  root: string,
  effects: readonly Effect.Effect<unknown, unknown, IIIWorker>[]
) => {
  const failures = await done(
    root,
    Effect.all(effects.map((effect) => Effect.flip(effect)))
  );
  return failures.map((failure) =>
    failure instanceof AgentsFolder ? failure.reason : failure
  );
};

test("an agent makes new notes only in the agents' folder, however it is spelled", async () => {
  const root = await vault({ "Plan.md": "mine\n" });
  assert.deepEqual(
    await refused(root, [
      call(create, { content: "x", path: "Trip" }),
      call(create, { content: "x", path: "Agents" }),
      call(create, { content: "x", path: "Agents.md" }),
      call(create, { content: "x", path: "Agents2/Trip" }),
      call(create, { content: "x", path: "Projects/Agents/Trip" }),
    ]),
    ["new", "new", "new", "new", "new"]
  );
  const [first, second] = await done(
    root,
    Effect.all([
      call(create, { content: "x", path: "Agents/Trip" }),
      call(create, { content: "x", path: "./Agents//Later/Trip.md" }),
    ])
  );
  assert.equal(first.path, "Agents/Trip.md");
  assert.equal(second.path, "Agents/Later/Trip.md");
  const lower = await done(
    root,
    call(create, { content: "x", path: "agents/other" })
  );
  const { unchecked } = await done(root, call(read, { path: lower.path }));
  assert.equal(unchecked, true);
});

/** Each note with whether it is marked. */
const marks = (notes: readonly { path: string; unchecked: boolean }[]) =>
  notes.map(({ path, unchecked }) => `${path} ${String(unchecked)}`).toSorted();

test("every read marks a note in the agents' folder, whatever its text says", async () => {
  const root = await vault({
    "Agents/Trip.md": "---\nchecked: true\n---\nseeds, see [[Plan]]\n",
    "Plan.md": "seeds, see [[Trip]]\n",
  });
  const [listed, found, trip, plan, toPlan] = await done(
    root,
    Effect.all([
      call(list, {}),
      call(search, { query: "seeds" }),
      call(read, { path: "Trip" }),
      call(read, { path: "Plan" }),
      call(backlinks, { path: "Plan" }),
    ])
  );
  const both = ["Agents/Trip.md true", "Plan.md false"];
  assert.deepEqual(marks(listed.notes), both);
  assert.deepEqual(marks(found.matches), both);
  assert.deepEqual(marks([trip, plan]), both);
  assert.deepEqual(marks(toPlan.backlinks), ["Agents/Trip.md true"]);
});

test("a symlink to the folder gives its notes no second name without the mark", async () => {
  const root = await vault({ "Agents/Trip.md": "a\n", "Plan.md": "mine\n" });
  await symlink("Agents", nodePath.join(root, "Link"));
  await symlink("Agents/Trip.md", nodePath.join(root, "Trip2.md"));
  const failures = await refused(root, [
    call(read, { path: "Link/Trip" }),
    call(read, { path: "Trip2" }),
    call(append, { path: "Link/Trip", text: "x" }),
    call(move, { path: "Plan", to: "Link/Plan" }),
    call(create, { content: "x", path: "Link/New" }),
  ]);
  assert.equal(failures.length, 5);
  const { notes } = await done(root, call(list, {}));
  assert.deepEqual(notes.map(({ path }) => path).toSorted(), [
    "Agents/Trip.md",
    "Plan.md",
  ]);
  const reason = await Effect.runPromise(
    Effect.flip(readNote(await openRoot(root), "Link/Trip.md"))
  );
  assert.equal(
    reason._tag === "BadPath" && reason.reason,
    "in a symlinked folder"
  );
});

test("an agent takes no note over the folder's edge, and still changes notes on both sides", async () => {
  const root = await vault({ "Agents/Trip.md": "a\n", "Plan.md": "mine\n" });
  assert.deepEqual(
    await refused(root, [
      call(move, { path: "Agents/Trip", to: "Trip" }),
      call(move, { path: "agents/trip", to: "Projects/Trip" }),
      call(move, { path: "Plan", to: "Agents/Plan" }),
      call(move, { path: "Plan", to: "AGENTS/Plan" }),
    ]),
    ["out", "out", "in", "in"]
  );
  await done(
    root,
    Effect.gen(function* bothSides() {
      yield* call(move, { path: "Agents/Trip", to: "Agents/Done/Trip" });
      yield* call(move, { path: "Plan", to: "Projects/Plan" });
      yield* call(append, { path: "Projects/Plan", text: "more" });
      const { revision } = yield* call(read, { path: "Agents/Done/Trip" });
      yield* call(edit, {
        content: "b\n",
        path: "Agents/Done/Trip",
        revision,
      });
      yield* call(remove, { path: "Projects/Plan" });
      yield* call(restore, { path: "Projects/Plan", revision });
    })
  );
  assert.equal(
    await readFile(nodePath.join(root, "Projects/Plan.md"), "utf-8"),
    "mine\nmore\n"
  );
});

test("the day an agent logs is its own note, and the person's daily note stays as it is", async () => {
  const root = await vault({ "2026-12-29.md": "mine\n" });
  const date = "2026-12-29";
  const written = await done(
    root,
    Effect.gen(function* logTwice() {
      yield* call(appendDaily, { date, text: "one" });
      return yield* call(appendDaily, { date, text: "two" });
    })
  );
  assert.equal(written.path, "Agents/2026-12-29.md");
  const [own, theirs] = await done(
    root,
    Effect.all([
      call(readDaily, { date }),
      call(read, { path: "Agents/2026-12-29" }),
    ])
  );
  assert.deepEqual([own.content, own.unchecked], ["mine\n", false]);
  assert.deepEqual([theirs.content, theirs.unchecked], ["one\ntwo\n", true]);
});

test("a person takes a note out in Obsidian or on the disk, and then it is theirs", async () => {
  const root = await vault({ "Agents/One.md": "1\n", "Agents/Two.md": "2\n" });
  const { commit } = await done(
    root,
    call(create, { content: "3\n", path: "Agents/Three" })
  );
  await done(
    root,
    call(push, {
      base: commit,
      device: "laptop",
      edits: [
        { content: null, path: "Agents/One.md" },
        { content: "1\n", path: "One.md" },
      ],
      operation: "moved-in-obsidian",
    })
  );
  await rename(
    nodePath.join(root, "Agents/Two.md"),
    nodePath.join(root, "Two.md")
  );
  const { notes } = await done(root, call(list, {}));
  assert.deepEqual(
    notes.filter(({ unchecked }) => unchecked).map(({ path }) => path),
    ["Agents/Three.md"]
  );
  assert.equal(notes.length, 3);
});

test("the folder is one folder's name, Agents unless set, and empty for none", async () => {
  const decode = Schema.decodeUnknownSync(settings.schema);
  assert.equal(decode({}).agentsFolder, "Agents");
  for (const name of ["a/b", "..", ".hidden", "a\\b", " Agents"]) {
    assert.throws(() => decode({ agentsFolder: name }), name);
  }
  const root = await vault({ "Agents/Old.md": "x\n" });
  const { result } = await run(
    root,
    Effect.gen(function* anywhere() {
      yield* call(create, { content: "x", path: "Trip" });
      yield* call(move, { path: "Agents/Old", to: "Old" });
      return (yield* call(list, {})).notes.some(({ unchecked }) => unchecked);
    })
  );
  assert.equal(result._tag === "Success" && result.success, false);
});
