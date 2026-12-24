import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import nodePath from "node:path";

import { call } from "iii-effect";
import { test } from "vitest";

import { conflicts, hello, push, resolve } from "../src/contracts.ts";
import { gitIn, ok, vault } from "./vault-run.ts";

// What settling a conflict may do to a vault: only what the person chose, for the notes they were
// shown, whatever else the change that waits had in it.
const LINES = "1\n2\n3\n4\n5\n6\n7\n8\n";

const at = async (root: string, path: string) =>
  existsSync(nodePath.join(root, path))
    ? await readFile(nodePath.join(root, path), "utf-8")
    : null;

const headOf = async (root: string) => {
  const result = await ok(
    root,
    call(hello, { device: "checker", name: "Checker" })
  );
  return result.head;
};

/** A device's push on `base`: each path with its new text, null to delete it. */
const pushed = async (
  root: string,
  base: string | null,
  device: string,
  edits: Record<string, string | null>
) => {
  const result = await ok(
    root,
    call(push, {
      base,
      device,
      edits: Object.entries(edits).map(([path, content]) => ({
        content,
        path,
      })),
      operation: `${device}-${randomUUID()}`,
    })
  );
  return result;
};

const waiting = async (root: string) => {
  const result = await ok(root, call(conflicts, {}));
  return result.conflicts;
};

test("a note renamed there and changed here conflicts under the name it has here, and choosing it brings it back", async () => {
  const root = await vault({ "Note.md": LINES });
  const base = await headOf(root);
  await pushed(root, base, "laptop", {
    "Note.md": null,
    "Renamed.md": LINES.replace("1", "ONE"),
  });
  const { conflict } = await pushed(root, base, "phone", {
    "Note.md": LINES.replace("1", "uno"),
  });
  assert.deepEqual(conflict?.paths, ["Note.md"]);
  const [listed] = await waiting(root);
  assert.deepEqual(listed?.missing, { vault: ["Note.md"], write: [] });
  await ok(
    root,
    call(resolve, {
      choices: [{ keep: "write", path: "Note.md" }],
      conflict: conflict?.conflict ?? "",
    })
  );
  assert.equal(await at(root, "Note.md"), LINES.replace("1", "uno"));
  assert.equal(await at(root, "Renamed.md"), LINES.replace("1", "ONE"));
});

test("a note renamed there and changed here on other lines still merges into the renamed one", async () => {
  const root = await vault({ "Note.md": LINES });
  const base = await headOf(root);
  await pushed(root, base, "laptop", {
    "Note.md": null,
    "Renamed.md": LINES.replace("1", "ONE"),
  });
  const landing = await pushed(root, base, "phone", {
    "Note.md": LINES.replace("8", "acht"),
  });
  assert.equal(landing.conflict, null);
  assert.equal(
    await at(root, "Renamed.md"),
    LINES.replace("1", "ONE").replace("8", "acht")
  );
  assert.equal(await at(root, "Note.md"), null);
});

test("settling one note leaves the others of the same push as they were made since", async () => {
  const root = await vault({
    "Clash.md": "title\nbody\n",
    "Lines.md": LINES,
    "Old.md": "old\n",
  });
  const base = await headOf(root);
  await pushed(root, base, "laptop", { "Clash.md": "title\nlaptop\n" });
  const rest = { "Lines.md": LINES.replace("8", "acht"), "Old.md": null };
  const { conflict } = await pushed(root, base, "phone", {
    "Clash.md": "title\nphone\n",
    ...rest,
  });
  // The phone sends the rest again without the note that waits, and it lands.
  const { head } = await pushed(root, base, "phone", rest);
  // Then somebody takes both back.
  await pushed(root, head, "laptop", { "Lines.md": LINES, "Old.md": "old\n" });
  await ok(
    root,
    call(resolve, {
      choices: [{ keep: "write", path: "Clash.md" }],
      conflict: conflict?.conflict ?? "",
    })
  );
  assert.equal(await at(root, "Clash.md"), "title\nphone\n");
  assert.equal(await at(root, "Lines.md"), LINES);
  assert.equal(await at(root, "Old.md"), "old\n");
});

test("settling one note still lands what came only with it", async () => {
  const root = await vault({ "Clash.md": "title\nbody\n", "Old.md": "old\n" });
  const base = await headOf(root);
  await pushed(root, base, "laptop", { "Clash.md": "title\nlaptop\n" });
  const { conflict } = await pushed(root, base, "phone", {
    "Clash.md": "title\nphone\n",
    "New.md": "new\n",
    "Old.md": null,
  });
  await ok(
    root,
    call(resolve, {
      choices: [{ keep: "vault", path: "Clash.md" }],
      conflict: conflict?.conflict ?? "",
    })
  );
  assert.equal(await at(root, "Clash.md"), "title\nlaptop\n");
  assert.equal(await at(root, "New.md"), "new\n");
  assert.equal(await at(root, "Old.md"), null);
});

test("a choice made on a device is that device's in the history", async () => {
  const root = await vault({ "Clash.md": "title\nbody\n" });
  const base = await headOf(root);
  await ok(root, call(hello, { device: "phone", name: "My phone" }));
  await pushed(root, base, "laptop", { "Clash.md": "title\nlaptop\n" });
  const { conflict } = await pushed(root, base, "phone", {
    "Clash.md": "title\nphone\n",
  });
  await ok(
    root,
    call(resolve, {
      choices: [{ keep: "write", path: "Clash.md" }],
      conflict: conflict?.conflict ?? "",
      device: "phone",
    })
  );
  assert.equal(gitIn(root, "log", "-1", "--format=%an", "main"), "My phone");
});

test("a conflict that cleared itself is listed until its changes have landed on their own", async () => {
  const root = await vault({ "Note.md": "title\nbody\n" });
  const base = await headOf(root);
  const { head } = await pushed(root, base, "laptop", {
    "Note.md": "title\nlaptop\n",
  });
  const mine = { "Note.md": "title\nphone\n", "Side.md": "side\n" };
  await pushed(root, base, "phone", mine);
  await pushed(root, head, "laptop", { "Note.md": "title\nbody\n" });
  const [cleared] = await waiting(root);
  assert.deepEqual(cleared?.paths, []);
  await pushed(root, base, "phone", mine);
  assert.deepEqual(await waiting(root), []);
  assert.equal(await at(root, "Side.md"), "side\n");
});
