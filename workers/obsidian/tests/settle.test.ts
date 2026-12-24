import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import nodePath from "node:path";

import { call } from "iii-effect";
import { test } from "vitest";

import { conflicts, hello, push, resolve, status } from "../src/contracts.ts";
import { deviceOf } from "../src/devices.ts";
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

test("the device a choice comes from is known by the plugin's name on the engine, and nobody else's", () => {
  assert.equal(deviceOf("obsidian-device-laptop-1a2b"), "laptop-1a2b");
  assert.equal(deviceOf("harness"), undefined);
  assert.equal(deviceOf("not-obsidian-device-laptop"), undefined);
  assert.equal(deviceOf(undefined), undefined);
});

/** Two sides change Clash.md; the phone's push has `beside` in it too, which it then sends again. */
const clashed = async (
  files: Record<string, string>,
  beside: Record<string, string | null>
) => {
  const root = await vault({ "Clash.md": "title\nbody\n", ...files });
  const base = await headOf(root);
  await pushed(root, base, "laptop", { "Clash.md": "title\nlaptop\n" });
  const first = await pushed(root, base, "phone", {
    "Clash.md": "title\nphone\n",
    ...beside,
  });
  const { head } = await pushed(root, base, "phone", beside);
  const settle = async (keep: "vault" | "write") => {
    const list = await waiting(root);
    await ok(
      root,
      call(resolve, {
        choices: (list[0]?.paths ?? []).map((path) => ({ keep, path })),
        conflict: list[0]?.conflict ?? "",
      })
    );
    return list;
  };
  return { conflict: first.conflict, first, head, root, settle };
};

test("a note that landed beside a conflict and became a folder since is left a folder", async () => {
  const { head, root, settle } = await clashed({}, { "X.md": "a note\n" });
  await pushed(root, head, "laptop", { "X.md": null, "X.md/a.md": "inside\n" });
  await settle("vault");
  assert.equal(await at(root, "X.md/a.md"), "inside\n");
  assert.equal(gitIn(root, "fsck", "--no-dangling"), "");
});

test("a folder that landed beside a conflict and became a note since is left a note", async () => {
  const { head, root, settle } = await clashed({}, { "X.md/a.md": "inside\n" });
  await pushed(root, head, "laptop", { "X.md": "a note\n", "X.md/a.md": null });
  await settle("write");
  assert.equal(await at(root, "X.md"), "a note\n");
  assert.equal(await at(root, "Clash.md"), "title\nphone\n");
});

test("a note that landed beside a conflict and went on being written is no part of the conflict", async () => {
  const { head, root, settle } = await clashed(
    { "Daily.md": "day\n" },
    { "Daily.md": "day one\n" }
  );
  await pushed(root, head, "phone", { "Daily.md": "day one and more\n" });
  const [listed] = await settle("write");
  assert.deepEqual(listed?.paths, ["Clash.md"]);
  assert.equal(await at(root, "Daily.md"), "day one and more\n");
});

test("a change to a renamed note beside a conflict lands in the renamed note, and does not wait", async () => {
  const root = await vault({ "Clash.md": "title\nbody\n", "Note.md": LINES });
  const base = await headOf(root);
  await pushed(root, base, "laptop", {
    "Clash.md": "title\nlaptop\n",
    "Note.md": null,
    "Renamed.md": LINES,
  });
  const beside = { "Note.md": LINES.replace("8", "acht") };
  const { conflict } = await pushed(root, base, "phone", {
    "Clash.md": "title\nphone\n",
    ...beside,
  });
  assert.deepEqual(conflict?.paths, ["Clash.md"]);
  await pushed(root, base, "phone", beside);
  assert.equal(await at(root, "Renamed.md"), LINES.replace("8", "acht"));
  assert.equal(await at(root, "Note.md"), null);
});

test("keeping the vault's version holds for a note that stopped clashing since the list was read", async () => {
  const root = await vault({ "A.md": "a\nb\n", "B.md": "a\nb\n" });
  const base = await headOf(root);
  const { head } = await pushed(root, base, "laptop", {
    "A.md": "a\nlaptop\n",
    "B.md": "a\nlaptop\n",
  });
  const { conflict } = await pushed(root, base, "phone", {
    "A.md": "a\nphone\n",
    "B.md": "a\nphone\n",
  });
  await pushed(root, head, "laptop", { "B.md": "a\nb\n" });
  await ok(
    root,
    call(resolve, {
      choices: [
        { keep: "write", path: "A.md" },
        { keep: "vault", path: "B.md" },
      ],
      conflict: conflict?.conflict ?? "",
    })
  );
  assert.equal(await at(root, "A.md"), "a\nphone\n");
  assert.equal(await at(root, "B.md"), "a\nb\n");
});

test("a push asked about after its conflict was settled is told so, and lands nothing again", async () => {
  const root = await vault({ "Clash.md": "title\nbody\n" });
  const base = await headOf(root);
  await pushed(root, base, "laptop", { "Clash.md": "title\nlaptop\n" });
  const input = {
    base,
    device: "phone",
    edits: [
      { content: "title\nphone\n", path: "Clash.md" },
      { content: "side\n", path: "Side.md" },
    ],
    operation: "phone-lost-answer",
  };
  const first = await ok(root, call(push, input));
  await ok(
    root,
    call(resolve, {
      choices: [{ keep: "vault", path: "Clash.md" }],
      conflict: first.conflict?.conflict ?? "",
    })
  );
  const again = await ok(root, call(push, input));
  const { landing } = await ok(
    root,
    call(status, { operation: input.operation })
  );
  assert.deepEqual(again.conflict, first.conflict);
  assert.equal(again.commit, first.commit);
  assert.deepEqual(landing, again);
  assert.deepEqual(await waiting(root), []);
  assert.equal(await at(root, "Clash.md"), "title\nlaptop\n");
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

test("an edit on a note whose conflict was dropped brings nothing else of the old push along", async () => {
  const two = "a\nb\nc\nd\ne\nf\n";
  const root = await vault({ "A.md": two, "B.md": two });
  const base = await headOf(root);
  const { head } = await pushed(root, base, "laptop", {
    "A.md": two.replace("a", "laptop"),
    "B.md": two.replace("a", "laptop"),
  });
  const mine = two.replace("a", "phone");
  const { commit } = await pushed(root, base, "phone", {
    "A.md": mine,
    "B.md": mine,
  });
  // The laptop types the same in both, so nothing is left to choose, and takes one back.
  const typed = await pushed(root, head, "laptop", {
    "A.md": mine,
    "B.md": mine,
  });
  assert.deepEqual(await waiting(root), []);
  await pushed(root, typed.head, "laptop", { "B.md": two });
  const edited = mine.replace("f", "f, more");
  const { conflict } = await pushed(root, commit, "phone", { "A.md": edited });
  assert.equal(conflict, null);
  assert.equal(await at(root, "A.md"), edited);
  assert.equal(await at(root, "B.md"), two);
});

test("keeping the vault's version holds for a note renamed there since the list was read", async () => {
  const root = await vault({ "Note.md": LINES });
  const base = await headOf(root);
  const { head } = await pushed(root, base, "laptop", {
    "Note.md": LINES.replace("1", "ONE"),
  });
  const { conflict } = await pushed(root, base, "phone", {
    "Note.md": LINES.replace("1", "uno"),
  });
  await pushed(root, head, "laptop", { "Note.md": null, "Renamed.md": LINES });
  await ok(
    root,
    call(resolve, {
      choices: [{ keep: "vault", path: "Note.md" }],
      conflict: conflict?.conflict ?? "",
    })
  );
  assert.equal(await at(root, "Renamed.md"), LINES);
  assert.equal(await at(root, "Note.md"), null);
  assert.deepEqual(await waiting(root), []);
});

test("a note against a folder is left out as chosen, though the folder is gone since", async () => {
  const root = await vault({ "Other.md": "other\n" });
  const base = await headOf(root);
  const { head } = await pushed(root, base, "laptop", {
    "X.md/a.md": "inside\n",
  });
  await pushed(root, base, "phone", { "X.md": "a note\n" });
  const [listed] = await waiting(root);
  const [path] = listed?.paths ?? [];
  assert.match(path ?? "", /^X\.md~[0-9a-f]{40}$/u);
  await pushed(root, head, "laptop", { "X.md/a.md": null });
  await ok(
    root,
    call(resolve, {
      choices: [{ keep: "vault", path: path ?? "" }],
      conflict: listed?.conflict ?? "",
    })
  );
  assert.equal(await at(root, "X.md"), null);
});
