import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, readFile, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";
import { call } from "iii-effect";
import { onTestFinished, test, vi } from "vitest";

import {
  ChoicesIncomplete,
  conflicts,
  hello,
  history,
  push,
  resolve,
  restore,
  status,
} from "../src/contracts.ts";
import { deviceOf } from "../src/devices.ts";
import { gitIn, no, ok, vault } from "./vault-run.ts";

const REAL_GIT = execFileSync("which", ["git"], { encoding: "utf-8" }).trim();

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
  assert.equal(deviceOf("markdown-notes-device-laptop-1a2b"), "laptop-1a2b");
  assert.equal(deviceOf("harness"), undefined);
  assert.equal(deviceOf("not-markdown-notes-device-laptop"), undefined);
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

test("a choice that cannot be taken is named with why, and nothing is settled", async () => {
  const root = await vault({ "Note.md": "title\n", "Other.md": "other\n" });
  const base = await headOf(root);
  const { head } = await pushed(root, base, "laptop", {
    "Note.md": "laptop\n",
  });
  const { conflict } = await pushed(root, base, "phone", {
    "Note.md": "phone\n",
  });
  const id = conflict?.conflict ?? "";
  const note = { keep: "write", path: "Note.md" } as const;
  const wrongOf = async (
    choices: readonly {
      readonly keep: "text" | "vault" | "write";
      readonly path: string;
      readonly text?: string;
    }[]
  ) => {
    const failure = await no(root, call(resolve, { choices, conflict: id }));
    assert.ok(failure instanceof ChoicesIncomplete, JSON.stringify(failure));
    return failure.wrong.map(({ path, reason }) => `${path}: ${reason}`);
  };
  assert.deepEqual(await wrongOf([note, { keep: "vault", path: "Note.md" }]), [
    "Note.md: chosen twice, not the same",
  ]);
  assert.deepEqual(await wrongOf([{ keep: "text", path: "Note.md" }]), [
    'Note.md: keep is "text", but there is no text',
  ]);
  assert.deepEqual(await wrongOf([{ ...note, text: "mine\n" }]), [
    'Note.md: a text goes only with keep "text"',
  ]);
  assert.deepEqual(
    await wrongOf([note, { keep: "text", path: "Other.md", text: "mine\n" }]),
    ["Other.md: not in this conflict"]
  );
  assert.equal(await headOf(root), head, "main has not moved");
  const still = await waiting(root);
  assert.equal(still.length, 1);

  // Saying the same twice, or to leave another note as it is, asks for nothing that is not done.
  await ok(
    root,
    call(resolve, {
      choices: [note, note, { keep: "vault", path: "Other.md" }],
      conflict: id,
    })
  );
  assert.equal(await at(root, "Note.md"), "phone\n");
  assert.equal(await at(root, "Other.md"), "other\n");
});

test("an empty text is a text", async () => {
  const root = await vault({ "Note.md": "title\n" });
  const base = await headOf(root);
  await pushed(root, base, "laptop", { "Note.md": "laptop\n" });
  const { conflict } = await pushed(root, base, "phone", {
    "Note.md": "phone\n",
  });
  await ok(
    root,
    call(resolve, {
      choices: [{ keep: "text", path: "Note.md", text: "" }],
      conflict: conflict?.conflict ?? "",
    })
  );
  assert.equal(await at(root, "Note.md"), "");
});

test("a text for a note against a folder is kept beside the folder", async () => {
  const root = await vault({ "Other.md": "other\n" });
  const base = await headOf(root);
  await pushed(root, base, "laptop", { "X.md/a.md": "inside\n" });
  await pushed(root, base, "phone", { "X.md": "a note\n" });
  const [listed] = await waiting(root);
  const { paths } = await ok(
    root,
    call(resolve, {
      choices: [{ keep: "text", path: listed?.paths[0] ?? "", text: "mine\n" }],
      conflict: listed?.conflict ?? "",
    })
  );
  assert.equal(await at(root, "X.md/a.md"), "inside\n");
  assert.equal(await at(root, paths[0] ?? ""), "mine\n");
});

test("a text for the vault's note stays where the folder that came against it is turned down", async () => {
  const root = await vault({ "Other.md": "other\n" });
  const base = await headOf(root);
  await pushed(root, base, "laptop", { "X.md": "a note\n" });
  await pushed(root, base, "phone", { "X.md/a.md": "inside\n" });
  const [listed] = await waiting(root);
  await ok(
    root,
    call(resolve, {
      choices: [
        { keep: "text", path: listed?.paths[0] ?? "", text: "mine\n" },
        { keep: "vault", path: "X.md/a.md" },
      ],
      conflict: listed?.conflict ?? "",
    })
  );
  assert.equal(await at(root, "X.md"), "mine\n");
});

/**
 * Two notes that clash, `path` deleted on the phone and changed in the vault, which has made it
 * into something else since: `path` clashes no more, and still is part of what waits.
 */
const clashedOnce = async (
  path: string,
  since: Record<string, string | null>
) => {
  const root = await vault({ "Clash.md": "title\n", [path]: "old\n" });
  const base = await headOf(root);
  const { head } = await pushed(root, base, "laptop", {
    "Clash.md": "laptop\n",
    [path]: "newer\n",
  });
  await pushed(root, base, "phone", { "Clash.md": "phone\n", [path]: null });
  await pushed(root, head, "laptop", { ...since, [path]: null });
  const [listed] = await waiting(root);
  assert.deepEqual(listed?.paths, ["Clash.md"]);
  const settle = call(resolve, {
    choices: [
      { keep: "write", path: "Clash.md" },
      { keep: "text", path, text: "mine\n" },
    ],
    conflict: listed?.conflict ?? "",
  });
  return { root, settle };
};

test("a text for a note whose name is a folder by now is kept beside the folder", async () => {
  const { root, settle } = await clashedOnce("X.md", {
    "X.md/a.md": "inside\n",
  });
  const { paths } = await ok(root, settle);
  assert.equal(await at(root, "X.md/a.md"), "inside\n");
  const beside = paths.find((path) => path.startsWith("X (conflict"));
  assert.equal(await at(root, beside ?? ""), "mine\n");
});

test("a text in a folder whose name is a note by now is not taken, and says so", async () => {
  const { root, settle } = await clashedOnce("X.md/a.md", {
    "X.md": "a note\n",
  });
  const failure = await no(root, settle);
  assert.ok(failure instanceof ChoicesIncomplete, JSON.stringify(failure));
  assert.deepEqual(failure.wrong, [
    { path: "X.md/a.md", reason: "a note has the name of its folder" },
  ]);
  assert.equal(await at(root, "X.md"), "a note\n");
});

test("the change's side of a note is not taken once the folder it came with is turned down", async () => {
  const root = await vault({ "Other.md": "other\n" });
  const base = await headOf(root);
  await pushed(root, base, "laptop", { "X.md": "a note\n" });
  await pushed(root, base, "phone", { "X.md/a.md": "inside\n" });
  const [listed] = await waiting(root);
  const [path] = listed?.paths ?? [];
  const failure = await no(
    root,
    call(resolve, {
      choices: [
        { keep: "write", path: path ?? "" },
        { keep: "vault", path: "X.md/a.md" },
      ],
      conflict: listed?.conflict ?? "",
    })
  );
  assert.ok(failure instanceof ChoicesIncomplete, JSON.stringify(failure));
  assert.deepEqual(
    failure.wrong.map(({ reason }) => reason),
    ["the change has nothing there without the files that were turned down"]
  );
  assert.equal(await at(root, "X.md"), "a note\n");
});

/**
 * Puts a clock on the path that git is started from: what it writes next is written at the second of
 * one minute that `clock` was last set to, but for what the worker dates itself.
 */
const clock = async () => {
  const bin = await vault({
    git: `#!/bin/sh
now=$(cat "$(dirname "$0")/now")
GIT_AUTHOR_DATE="\${GIT_AUTHOR_DATE:-$now}" GIT_COMMITTER_DATE="\${GIT_COMMITTER_DATE:-$now}" exec "${REAL_GIT}" "$@"
`,
  });
  await chmod(nodePath.join(bin, "git"), 0o755);
  vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
  return async (count: number) => {
    await writeFile(nodePath.join(bin, "now"), `2026-01-01T00:00:0${count}Z`);
  };
};

test("the version that was turned down is in the note's history, by its time, and can be restored from there", async () => {
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const second = await clock();
  await second(1);
  const root = await vault({ "Note.md": "title\n", "Other.md": "other\n" });
  const base = await headOf(root);
  await second(2);
  const { head } = await pushed(root, base, "laptop", { "Note.md": "first\n" });
  await second(3);
  const { conflict } = await pushed(root, base, "phone", {
    "Note.md": "phone\n",
  });
  // The vault goes on while the phone's change waits, with this note and with others.
  await second(4);
  await pushed(root, head, "tablet", { "Other.md": "more\n" });
  await second(5);
  await pushed(root, head, "laptop", { "Note.md": "second\n" });
  await second(6);
  await ok(
    root,
    call(resolve, {
      choices: [{ keep: "write", path: "Note.md" }],
      conflict: conflict?.conflict ?? "",
    })
  );
  const { entries } = await ok(root, call(history, { path: "Note" }));
  assert.deepEqual(
    entries.map(({ message, time }) => [
      message.split(" ").slice(0, 3).join(" "),
      new Date(time).getUTCSeconds(),
    ]),
    [
      [`Resolve conflict ${conflict?.conflict}`, 6],
      ["Sync from laptop", 5],
      ["Sync from phone", 3],
      ["Sync from laptop", 2],
      ["Start the vault's", 1],
    ]
  );
  const whole = await ok(root, call(history, {}));
  for (const { commit, parents } of entries) {
    const same = whole.entries.find((entry) => entry.commit === commit);
    assert.deepEqual(parents, same?.parents, "the commit's own parents");
  }
  // An older page goes on where the last one ended, also where two devices wrote side by side.
  const commits = entries.map(({ commit }) => commit);
  const pages = await ok(
    root,
    Effect.all(
      commits.map((before) => call(history, { before, limit: 1, path: "Note" }))
    )
  );
  assert.deepEqual(
    pages.flatMap((page) => page.entries.map(({ commit }) => commit)),
    commits.slice(1)
  );
  await ok(
    root,
    call(restore, { path: "Note", revision: entries[1]?.commit ?? "" })
  );
  assert.equal(await at(root, "Note.md"), "second\n");
});
