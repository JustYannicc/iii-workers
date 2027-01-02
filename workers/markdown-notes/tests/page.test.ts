// The page's state (ui/src/state.ts) read as atoms over an in-memory console client.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { fakeConsole } from "iii-effect-ui/testing";
import { test } from "vitest";

import { matching, notes, versionOf, textOf } from "../ui/src/state.ts";

const commit = "a".repeat(40);

const note = (path: string) => ({
  by: "agent" as const,
  deleted: false,
  id: `${commit}:${path}`,
  name: "Agent",
  path,
  time: "2026-12-20T10:00:00.000Z",
  versions: 1,
});

test("the list reads again whenever the vault moves, whoever changed it", async () => {
  let paths = ["Plan.md"];
  const console = fakeConsole(() => ({ notes: paths.map(note) }));
  const registry = console.registry();
  registry.mount(notes);
  const first = await Effect.runPromise(
    AtomRegistry.getResult(registry, notes)
  );
  assert.equal(first.notes.length, 1);
  paths = ["Plan.md", "New.md"];
  await console.fire("markdown-notes::on-change");
  const after = await Effect.runPromise(
    AtomRegistry.getResult(registry, notes, { suspendOnWaiting: true })
  );
  assert.equal(after.notes.length, 2);
});

test("a version's text is asked for by its commit and the note's id, spaces and all", async () => {
  const asked: unknown[] = [];
  const console = fakeConsole((_id, payload) => {
    asked.push(payload);
    return { text: "one\n" };
  });
  const registry = console.registry();
  const text = textOf(versionOf(`${commit}:My plan.md`, commit));
  registry.mount(text);
  assert.deepEqual(
    await Effect.runPromise(AtomRegistry.getResult(registry, text)),
    { text: "one\n" }
  );
  assert.deepEqual(asked, [{ commit, id: `${commit}:My plan.md` }]);
});

test("a note is found by the words of its name, in any case and order", () => {
  const all = ["Projects/Weekly review.md", "Plan.md"].map(note);
  assert.deepEqual(
    matching(all, " REVIEW proj ").map(({ path }) => path),
    ["Projects/Weekly review.md"]
  );
  assert.equal(matching(all, "").length, 2);
});
