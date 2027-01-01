// Agents change notes without asking, so the history is what the person has instead of a question:
// every way a note can change leaves a version, whoever did it and however, and each one comes back
// as it was, from the page.
import assert from "node:assert/strict";
import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";
import { call, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  append,
  appendDaily,
  bringBack,
  conflicts,
  create,
  edit,
  hello,
  history,
  list,
  move,
  pageNotes,
  pageText,
  pageVersions,
  read,
  remove,
  restore,
} from "../src/contracts.ts";
import { settings } from "../src/settings.ts";
import { lookAtFolder } from "../src/watching.ts";
import { erased, forgotten, main, pushed } from "./erase-run.ts";
import {
  gitIn,
  hinted,
  no,
  ok,
  onPage,
  valuesFor,
  vault,
} from "./vault-run.ts";

/** What the page is answered. */
const page = async <A, E>(
  root: string,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const result = await onPage(root, effect);
  if (result._tag === "Failure") {
    assert.fail(JSON.stringify(result.failure));
  }
  return result.success;
};

/** What the page is refused with. */
const refusedPage = async <A, E>(
  root: string,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const result = await onPage(root, effect);
  assert.ok(result._tag === "Failure");
  return result.failure;
};

/** The worker's own look at the folder, once. */
const look = async (root: string) =>
  await ok(
    root,
    lookAtFolder.pipe(Effect.provide(settings.of(valuesFor(root))))
  );

const noteAt = async (root: string, path: string) => {
  const { notes } = await page(root, call(pageNotes, {}));
  const note = notes.find((each) => each.path === path);
  assert.ok(note !== undefined, `${path} is on the page`);
  return note;
};

/** What each version of a note said, the oldest first. */
const said = async (root: string, path: string) => {
  const { id } = await noteAt(root, path);
  const { versions } = await page(root, call(pageVersions, { id }));
  const texts = await Promise.all(
    versions.map(
      async ({ commit }) => await page(root, call(pageText, { commit, id }))
    )
  );
  return texts.map(({ text }) => text).toReversed();
};

const versionsOf = async (root: string, path: string) => {
  const { id } = await noteAt(root, path);
  const { versions } = await page(root, call(pageVersions, { id }));
  return { id, versions: versions.toReversed() };
};

const inFolder = async (root: string, path: string) =>
  await readFile(nodePath.join(root, path), "utf-8");

test("every way an agent changes a note through the worker leaves the text before", async () => {
  const root = await vault({ "Plan.md": "one\n" });
  const { revision } = await ok(root, call(read, { path: "Plan" }));
  await ok(
    root,
    Effect.gen(function* everyWay() {
      yield* call(append, { path: "Plan", text: "two" });
      yield* call(edit, { content: "three\n", path: "Plan", revision }).pipe(
        Effect.ignore
      );
      yield* call(move, { path: "Plan", to: "Box/Plan" });
      yield* call(append, { path: "Box/Plan", text: "four" });
      yield* call(restore, { path: "Plan", revision }).pipe(Effect.ignore);
      yield* call(remove, { path: "Box/Plan" });
      yield* call(create, { content: "new\n", path: "New" });
      yield* call(appendDaily, { date: "2026-12-08", text: "met Ann" });
      yield* call(appendDaily, { date: "2026-12-08", text: "met Bo" });
    })
  );
  const plan = await said(root, "Box/Plan.md");
  assert.equal(plan[0], "one\n");
  assert.ok(plan.includes("one\ntwo\n"));
  assert.ok(plan.some((text) => text !== null && text.endsWith("four\n")));
  assert.deepEqual(await said(root, "New.md"), ["new\n"]);
  assert.deepEqual(await said(root, "2026-12-08.md"), [
    "met Ann\n",
    "met Ann\nmet Bo\n",
  ]);
});

test("changes made in the folder past the worker are versions too, each of them", async () => {
  const root = await vault({ "A.md": "a1\n", "B.md": "b1\n", "C.md": "c1\n" });
  const at = (path: string) => nodePath.join(root, path);
  await look(root);
  await writeFile(at("A.md"), "a2\n");
  await look(root);
  await writeFile(at("A.md"), "a3\n");
  await mkdir(at("Box"));
  await rename(at("B.md"), at("Box/B.md"));
  await look(root);
  await writeFile(at("Box/B.md"), "b2\n");
  await look(root);
  // Everything at once, as a script would.
  await Promise.all([rm(at("A.md")), rm(at("Box/B.md")), rm(at("C.md"))]);
  await look(root);
  assert.deepEqual(await said(root, "A.md"), ["a1\n", "a2\n", "a3\n"]);
  assert.deepEqual(await said(root, "Box/B.md"), ["b1\n", "b1\n", "b2\n"]);
  assert.deepEqual(await said(root, "C.md"), ["c1\n"]);
  const { notes } = await page(root, call(pageNotes, {}));
  assert.deepEqual(
    notes.map(({ by, deleted }) => `${by} ${deleted}`),
    ["folder true", "folder true", "folder true"]
  );
});

test("a worker stopped halfway goes on, and what changed meanwhile is a version too, no clash", async () => {
  const root = await vault({ "A.md": "a1\n" });
  await look(root);
  const first = main(root);
  await writeFile(nodePath.join(root, "A.md"), "a2\n");
  await look(root);
  // As it is when the worker stops before the change it has recorded lands.
  gitIn(root, "update-ref", "refs/heads/main", first);
  await writeFile(nodePath.join(root, "A.md"), "a3\n");
  await look(root);
  assert.deepEqual(await said(root, "A.md"), ["a1\n", "a2\n", "a3\n"]);
  assert.equal(await inFolder(root, "A.md"), "a3\n");
  // And when nothing changed since, the look only lands it.
  gitIn(root, "update-ref", "refs/heads/main", first);
  await ok(root, call(append, { path: "A", text: "a4" }));
  assert.equal(await inFolder(root, "A.md"), "a3\na4\n");
  const { conflicts: waiting } = await ok(root, call(conflicts, {}));
  assert.deepEqual(waiting, []);
});

test("a change recorded and not landed stays a version when the folder is back at what it was", async () => {
  const root = await vault({ "A.md": "a1\n" });
  await look(root);
  const first = main(root);
  await writeFile(nodePath.join(root, "A.md"), "a2\n");
  await look(root);
  gitIn(root, "update-ref", "refs/heads/main", first);
  await writeFile(nodePath.join(root, "A.md"), "a1\n");
  await look(root);
  assert.deepEqual(await said(root, "A.md"), ["a1\n", "a2\n", "a1\n"]);
  assert.equal(await inFolder(root, "A.md"), "a1\n");
});

test("a worker that starts tells the devices where the vault is, whatever changed while none ran", async () => {
  const before = await vault({ "A.md": "a1\n" });
  await ok(before, call(hello, { device: "laptop", name: "Laptop" }));
  // The same vault, which no worker of this process has opened, with a change made meanwhile.
  const root = await vault();
  await cp(before, root, { recursive: true });
  await writeFile(nodePath.join(root, "A.md"), "a2\n");
  await ok(
    root,
    lookAtFolder.pipe(
      Effect.provide(settings.of(valuesFor(root))),
      Effect.andThen(
        waitFor("the laptop to be told", () => hinted.length > 0, {
          within: "5 seconds",
        })
      )
    )
  );
  assert.deepEqual(hinted, [{ device: "laptop", head: main(root) }]);
  assert.deepEqual(await said(root, "A.md"), ["a1\n", "a2\n"]);
});

test("a look at a folder nobody touched makes no version, and the worker's own writes make one each", async () => {
  const root = await vault({ "A.md": "a1\n" });
  await look(root);
  await ok(root, call(append, { path: "A", text: "a2" }));
  const head = main(root);
  await look(root);
  await look(root);
  assert.equal(main(root), head);
});

test("a version comes back in one call, under the note's name now, as the person's change", async () => {
  const root = await vault({ "Plan.md": "one\n" });
  await ok(
    root,
    Effect.gen(function* changed() {
      yield* call(append, { path: "Plan", text: "two" });
      yield* call(move, { path: "Plan", to: "Box/Plan" });
      yield* call(append, { path: "Box/Plan", text: "three" });
    })
  );
  const { id, versions } = await versionsOf(root, "Box/Plan.md");
  const written = await page(
    root,
    call(bringBack, { commit: versions[0]?.commit ?? "", id })
  );
  assert.deepEqual([written.path, written.created], ["Box/Plan.md", false]);
  assert.equal(await inFolder(root, "Box/Plan.md"), "one\n");
  const after = await versionsOf(root, "Box/Plan.md");
  assert.equal(after.id, id);
  assert.equal(after.versions.length, versions.length + 1);
  const last = after.versions.at(-1);
  assert.deepEqual([last?.by, last?.name, last?.now], ["device", "iii", true]);
  // The first one says the same, but it is not the one the note is at.
  assert.deepEqual(
    after.versions.filter(({ now }) => now).map(({ commit }) => commit),
    [last?.commit]
  );
  assert.equal(after.versions[0]?.same, true);
  assert.equal(after.versions[1]?.same, false);
  // And forward again: what was replaced is a version like any other.
  await page(
    root,
    call(bringBack, { commit: versions.at(-1)?.commit ?? "", id })
  );
  assert.equal(await inFolder(root, "Box/Plan.md"), "one\ntwo\nthree\n");
});

test("a deleted note comes back where it was, unless its place is taken", async () => {
  const root = await vault({ "Plan.md": "one\n", "Side.md": "side\n" });
  await ok(
    root,
    Effect.gen(function* gone() {
      yield* call(append, { path: "Plan", text: "two" });
      yield* call(remove, { path: "Plan" });
      yield* call(remove, { path: "Side" });
      yield* call(create, { content: "another\n", path: "Side" });
    })
  );
  const plan = await versionsOf(root, "Plan.md");
  const written = await page(
    root,
    call(bringBack, { commit: plan.versions[0]?.commit ?? "", id: plan.id })
  );
  assert.equal(written.created, true);
  assert.equal(await inFolder(root, "Plan.md"), "one\n");
  const { notes } = await page(root, call(pageNotes, {}));
  // It is that note again, not another one beside the deleted one.
  assert.deepEqual(
    notes
      .filter(({ path }) => path === "Plan.md")
      .map(({ deleted, id, versions }) => [deleted, id, versions]),
    [[false, plan.id, 3]]
  );
  const side = notes.find(({ deleted, path }) => deleted && path === "Side.md");
  const { versions } = await page(
    root,
    call(pageVersions, { id: side?.id ?? "" })
  );
  const failure = await refusedPage(
    root,
    call(bringBack, {
      commit: versions[0]?.commit ?? "",
      id: side?.id ?? "",
    })
  );
  assert.equal(failure._tag, "NoteExists");
  assert.equal(await inFolder(root, "Side.md"), "another\n");
});

test("the page brings back the deleted note it was asked for, not another of that name", async () => {
  const root = await vault({});
  await ok(
    root,
    Effect.gen(function* twoFromOneTemplate() {
      yield* call(create, { content: "day\n", path: "Day" });
      yield* call(append, { path: "Day", text: "met Ann" });
      yield* call(remove, { path: "Day" });
    })
  );
  const { id, versions } = await versionsOf(root, "Day.md");
  await ok(
    root,
    Effect.gen(function* another() {
      yield* call(create, { content: "day\n", path: "Day" });
      yield* call(append, { path: "Day", text: "met Bo" });
      yield* call(remove, { path: "Day" });
    })
  );
  await page(root, call(bringBack, { commit: versions[0]?.commit ?? "", id }));
  const { notes } = await page(root, call(pageNotes, {}));
  assert.deepEqual(
    notes.map((note) => [note.id === id, note.deleted]),
    [
      [true, false],
      [false, true],
    ]
  );
  assert.deepEqual(await said(root, "Day.md"), [
    "day\n",
    "day\nmet Ann\n",
    "day\n",
  ]);
});

test("an erased version is shown as erased, and does not come back", async () => {
  const root = await vault({ "Plan.md": "hunter1\n", "Gone.md": "hunter2\n" });
  await ok(
    root,
    Effect.gen(function* cleaned() {
      const { revision } = yield* call(read, { path: "Plan" });
      yield* call(edit, { content: "plan\n", path: "Plan", revision });
      yield* call(remove, { path: "Gone" });
    })
  );
  await forgotten(root, "Plan");
  await erased(root, "Gone");
  const { id, versions } = await versionsOf(root, "Plan.md");
  assert.deepEqual(
    versions.map((version) => version.erased),
    [true, false]
  );
  const commit = versions[0]?.commit ?? "";
  assert.deepEqual(await page(root, call(pageText, { commit, id })), {
    text: null,
  });
  const failure = await refusedPage(root, call(bringBack, { commit, id }));
  assert.equal(failure._tag, "RevisionNotFound");
});

test("a device's changes are versions with its name", async () => {
  const root = await vault({ "Plan.md": "one\n" });
  await ok(root, call(list, {}));
  await pushed(root, main(root), { "Plan.md": "two\n" });
  const { versions } = await versionsOf(root, "Plan.md");
  assert.deepEqual(
    versions.map(({ by, name }) => `${by} ${name}`),
    ["folder Notes folder", "device laptop"]
  );
  const { entries } = await ok(root, call(history, { path: "Plan" }));
  assert.equal(entries.length, 2);
});

test("an agent cannot call what the page calls", async () => {
  const root = await vault({ "Plan.md": "one\n" });
  const failure = await no(root, call(pageNotes, {}));
  assert.equal(failure._tag, "CallFailed");
});
