// What the history does not hold is never replaced: what an ignore rule keeps out of the vault,
// hidden files, symlinks, another repository, a file that cannot be read. And what it holds are the
// files' own bytes.
import assert from "node:assert/strict";
import {
  appendFile,
  chmod,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test, vi } from "vitest";

import {
  append,
  appendDaily,
  BadPath,
  Conflicted,
  create,
  edit,
  fetch,
  FolderUnavailable,
  hello,
  history,
  list,
  move,
  NoteNotFound,
  pull,
  push,
  read,
  remove,
  resolve,
  restore,
  search,
} from "../src/contracts.ts";
import {
  gitIn,
  no,
  ok,
  olderVault,
  refusals,
  repositoryAt,
  vault,
} from "./vault-run.ts";

const DAY = "2026-12-24";
/** The rule each source of rules gets: a folder and a daily note. */
const RULE = `Private/\n${DAY}.md\n`;
const IGNORED_BY = [
  { file: ".gitignore", rule: RULE },
  { file: "Private/.gitignore", rule: "*\n" },
  { file: ".git/info/exclude", rule: RULE },
  { file: ".git/config", rule: "[core]\n\texcludesFile = " },
] as const;

const at = (root: string, path: string) => nodePath.join(root, path);
const text = async (root: string, path: string) =>
  await readFile(at(root, path), "utf-8");

/** A device's push of one file. */
const pushed = (
  base: string,
  operation: string,
  edits: readonly { readonly content: string | null; readonly path: string }[]
) => call(push, { base, device: "phone", edits, operation });

/** What a device gets on its first pull. */
const onDevice = async (root: string) => {
  const { changes } = await ok(
    root,
    call(pull, { device: "phone", since: null })
  );
  return changes.map(({ path }) => path).toSorted();
};

const refusedWith = (failures: readonly unknown[], reason: RegExp) => {
  for (const failure of failures) {
    assert.ok(failure instanceof BadPath, JSON.stringify(failure));
    assert.match(failure.message, reason);
  }
};

for (const { file, rule } of IGNORED_BY) {
  test(`a note kept out through ${file} is not in the vault, and no write replaces it`, async () => {
    const root = await vault({ ".rules": RULE, "Home.md": "home\n" });
    // The worker makes its repository first; then the rule and the notes come, by hand.
    const { revision } = await ok(root, call(read, { path: "Home" }));
    await mkdir(at(root, "Private"));
    await writeFile(at(root, "Private/a.md"), "mine\n");
    await writeFile(at(root, `${DAY}.md`), "day\n");
    await appendFile(
      at(root, file),
      file === ".git/config" ? `${rule}${at(root, ".rules")}\n` : rule
    );
    const daily = file !== "Private/.gitignore";

    refusedWith(
      await refusals(root, [
        call(create, { content: "new\n", path: "Private/a" }),
        call(create, { content: "new\n", path: "Private/new" }),
        call(move, { path: "Home", to: "Private/a" }),
        pushed(revision, "op-70000001", [
          { content: "new\n", path: "Private/a.md" },
        ]),
        ...(daily ? [call(appendDaily, { date: DAY, text: "more" })] : []),
      ]),
      /an ignore rule keeps it out of the vault.*taking the rule away brings it in/u
    );
    const unknown = await refusals(root, [
      call(read, { path: "Private/a" }),
      call(append, { path: "Private/a", text: "more" }),
      call(edit, { content: "x\n", path: "Private/a", revision }),
      call(remove, { path: "Private/a" }),
    ]);
    assert.ok(unknown.every((failure) => failure instanceof NoteNotFound));

    assert.equal(await text(root, "Private/a.md"), "mine\n");
    assert.equal(await text(root, `${DAY}.md`), "day\n");
    const { listed, found, now } = await ok(
      root,
      Effect.all({
        found: call(search, { query: "mine" }),
        listed: call(list, {}),
        now: call(read, { path: "Home" }),
      })
    );
    const shown = listed.notes.map(({ path }) => path).toSorted();
    assert.deepEqual(shown, daily ? ["Home.md"] : [`${DAY}.md`, "Home.md"]);
    assert.equal(found.total, 0);
    if (daily) {
      assert.equal(now.revision, revision, "main has not moved");
    }
    assert.deepEqual(await onDevice(root), shown);
  });
}

test("the machine's own ignore file keeps a note out too", async ({
  onTestFinished,
}) => {
  const root = await vault({ "Home.md": "home\n", "Private/a.md": "mine\n" });
  vi.stubEnv("XDG_CONFIG_HOME", await vault({ "git/ignore": RULE }));
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  refusedWith(
    [await no(root, call(create, { content: "new\n", path: "Private/a" }))],
    /ignore rule/u
  );
  assert.deepEqual(await onDevice(root), ["Home.md"]);
});

test("a note from before the rule stays in the vault, and taking a rule away brings the others in", async () => {
  const root = await vault({ "Home.md": "home\n", "Private/a.md": "old\n" });
  await ok(root, call(read, { path: "Home" }));
  await writeFile(at(root, ".gitignore"), "Private/\n");
  await writeFile(at(root, "Private/b.md"), "kept out\n");
  await ok(root, call(append, { path: "Private/a", text: "more" }));
  assert.equal(await text(root, "Private/a.md"), "old\nmore\n");
  assert.deepEqual(await onDevice(root), ["Home.md", "Private/a.md"]);

  await rm(at(root, ".gitignore"));
  await ok(root, call(append, { path: "Home", text: "more" }));
  assert.deepEqual(await onDevice(root), [
    "Home.md",
    "Private/a.md",
    "Private/b.md",
  ]);
});

/** A vault whose Private/a.md came before the rule and was deleted after it, and the device's view. */
const deletedAfterTheRule = async () => {
  const root = await vault({ "Home.md": "home\n", "Private/a.md": "old\r\n" });
  const { revision } = await ok(root, call(read, { path: "Private/a" }));
  await ok(root, call(hello, { device: "phone", name: "Phone" }));
  assert.deepEqual(await onDevice(root), ["Home.md", "Private/a.md"]);
  await writeFile(at(root, ".gitignore"), "Private/\n");
  const { commit } = await ok(root, call(remove, { path: "Private/a" }));
  return { commit, revision, root };
};

test("a note from before the rule can be restored after it was deleted, the same bytes, on the devices too", async () => {
  const { commit, revision, root } = await deletedAfterTheRule();
  await ok(root, call(restore, { path: "Private/a", revision }));
  assert.equal(await text(root, "Private/a.md"), "old\r\n");
  assert.equal(gitIn(root, "ls-files", "Private"), "Private/a.md");
  // The device that had it, and pulled the deletion, gets it back.
  const { changes } = await ok(
    root,
    call(pull, { device: "phone", since: commit })
  );
  assert.deepEqual(
    changes.map(({ path }) => path),
    ["Private/a.md"]
  );
  await ok(root, call(append, { path: "Private/a", text: "more" }));
  assert.equal(await text(root, "Private/a.md"), "old\r\nmore\n");
});

test("a deleted note does not come back over a file that was put there since", async () => {
  const { commit, revision, root } = await deletedAfterTheRule();
  await mkdir(at(root, "Private"), { recursive: true });
  await writeFile(at(root, "Private/a.md"), "mine\n");
  refusedWith(
    [await no(root, call(restore, { path: "Private/a", revision }))],
    /ignore rule/u
  );
  assert.equal(await text(root, "Private/a.md"), "mine\n");
  const { revision: now } = await ok(root, call(read, { path: "Home" }));
  assert.equal(now, commit, "main has not moved");
});

test("a rule keeps out what the vault never had, also where a note was: another text, another path", async () => {
  const { commit, root } = await deletedAfterTheRule();
  refusedWith(
    await refusals(root, [
      call(create, { content: "new\n", path: "Private/a" }),
      pushed(commit, "op-71000001", [
        { content: "new\n", path: "Private/a.md" },
      ]),
      call(move, { path: "Home", to: "Private/b" }),
    ]),
    /ignore rule/u
  );
  assert.deepEqual(await onDevice(root), ["Home.md"]);
});

test("a note moved away from a path a rule names now can be moved back", async () => {
  const root = await vault({ "Home.md": "home\n", "Private/a.md": "old\n" });
  await ok(root, call(read, { path: "Home" }));
  await writeFile(at(root, ".gitignore"), "Private/\n");
  await ok(root, call(move, { path: "Private/a", to: "Open" }));
  await ok(root, call(append, { path: "Open", text: "more" }));
  await ok(root, call(move, { path: "Open", to: "Private/a" }));
  assert.equal(await text(root, "Private/a.md"), "old\nmore\n");
  assert.deepEqual(await onDevice(root), ["Home.md", "Private/a.md"]);
});

test("a deletion is undone through a conflict too, where nothing is in the way", async () => {
  const { revision, root } = await deletedAfterTheRule();
  const clash = await no(
    root,
    call(edit, { content: "edited\n", path: "Private/a", revision })
  );
  assert.ok(clash instanceof Conflicted);
  await ok(
    root,
    call(resolve, {
      choices: [{ keep: "write", path: "Private/a.md" }],
      conflict: clash.conflict,
    })
  );
  assert.equal(await text(root, "Private/a.md"), "edited\n");
  assert.deepEqual(await onDevice(root), ["Home.md", "Private/a.md"]);
});

test("a note that came in beside another change can be restored too", async () => {
  const root = await vault({ "Home.md": "home\n" });
  const { revision: base } = await ok(root, call(read, { path: "Home" }));
  await ok(
    root,
    pushed(base, "op-73000001", [{ content: "other\n", path: "Other.md" }])
  );
  await ok(
    root,
    pushed(base, "op-73000002", [{ content: "old\n", path: "Private/a.md" }])
  );
  assert.equal(gitIn(root, "log", "-1", "--format=%P", "main").length, 81);
  const { revision } = await ok(root, call(read, { path: "Private/a" }));
  await ok(root, call(remove, { path: "Private/a" }));
  await writeFile(at(root, ".gitignore"), "Private/\n");
  await ok(root, call(restore, { path: "Private/a", revision }));
  assert.equal(await text(root, "Private/a.md"), "old\n");
});

test("a path the vault only ever turned down in a conflict is none it had", async () => {
  const root = await vault({ "Home.md": "home\n" });
  const { revision: base } = await ok(root, call(read, { path: "Home" }));
  const inside = [{ content: "inside\n", path: "Private/X.md/in.md" }];
  await ok(
    root,
    pushed(base, "op-72000001", [{ content: "a note\n", path: "Private/X.md" }])
  );
  const { conflict } = await ok(root, pushed(base, "op-72000002", inside));
  assert.ok(conflict);
  await ok(
    root,
    call(resolve, {
      choices: ["Private/X.md", "Private/X.md/in.md"].map((path) => ({
        keep: "vault" as const,
        path,
      })),
      conflict: conflict.conflict,
    })
  );
  const { commit } = await ok(root, call(remove, { path: "Private/X" }));
  assert.match(
    gitIn(
      root,
      "log",
      "--full-history",
      "-m",
      "--format=%H",
      "main",
      "--",
      "Private/X.md/in.md"
    ),
    /./u,
    "the history has it, on the side that was turned down"
  );
  await writeFile(at(root, ".gitignore"), "Private/\n");
  refusedWith(
    await refusals(root, [pushed(commit, "op-72000003", inside)]),
    /ignore rule/u
  );
  assert.deepEqual(await onDevice(root), ["Home.md"]);
});

test("a conflict is not settled onto a path a rule keeps out", async () => {
  const root = await vault({ "Home.md": "home\n", "Private/a.md": "old\n" });
  const { revision } = await ok(root, call(read, { path: "Private/a" }));
  await ok(root, call(remove, { path: "Private/a" }));
  const clash = await no(
    root,
    call(edit, { content: "edited\n", path: "Private/a", revision })
  );
  assert.ok(clash instanceof Conflicted);
  await mkdir(at(root, "Private"), { recursive: true });
  await writeFile(at(root, "Private/a.md"), "mine\n");
  await writeFile(at(root, ".gitignore"), "Private/\n");
  const settle = (keep: "vault" | "write") =>
    call(resolve, {
      choices: [{ keep, path: "Private/a.md" }],
      conflict: clash.conflict,
    });
  refusedWith([await no(root, settle("write"))], /ignore rule/u);
  assert.equal(await text(root, "Private/a.md"), "mine\n");
  await ok(root, settle("vault"));
  assert.equal(await text(root, "Private/a.md"), "mine\n");
});

test("hidden files never come in, in a vault without the worker's own rule too", async () => {
  const root = await vault({
    ".env": "SECRET=1\n",
    ".obsidian/app.json": "{}",
    "Home.md": "home\n",
    "Sub/.env": "SECRET=2\n",
  });
  await ok(root, call(read, { path: "Home" }));
  // An older vault, and a rule that takes hidden files in again.
  await writeFile(at(root, ".git/info/exclude"), "");
  await writeFile(at(root, ".gitignore"), "!.env\n!.obsidian/\n");
  await ok(root, call(append, { path: "Home", text: "more" }));
  assert.deepEqual(await onDevice(root), ["Home.md"]);
  assert.equal(gitIn(root, "ls-files"), "Home.md");
});

/** Something in a folder that the vault does not keep, and the file to look at afterwards. */
const IN_THE_FOLDER: readonly (readonly [
  string,
  string,
  (root: string) => Promise<void>,
])[] = [
  [
    "a hidden file",
    "X.md/.env",
    async (root) => {
      await writeFile(at(root, "X.md/.env"), "theirs\n");
    },
  ],
  [
    "a hidden folder",
    "X.md/.trash/old.md",
    async (root) => {
      await mkdir(at(root, "X.md/.trash"));
      await writeFile(at(root, "X.md/.trash/old.md"), "theirs\n");
    },
  ],
  [
    "an ignored file",
    "X.md/server.key",
    async (root) => {
      await writeFile(at(root, ".gitignore"), "*.key\n");
      await writeFile(at(root, "X.md/server.key"), "theirs\n");
    },
  ],
  [
    "a repository",
    "X.md/repo/b.md",
    async (root) => {
      await repositoryAt(at(root, "X.md/repo"));
      await writeFile(at(root, "X.md/repo/b.md"), "theirs\n");
    },
  ],
  [
    "an ignored repository",
    "X.md/repo/b.md",
    async (root) => {
      await writeFile(at(root, ".gitignore"), "repo/\n");
      await repositoryAt(at(root, "X.md/repo"));
      await writeFile(at(root, "X.md/repo/b.md"), "theirs\n");
    },
  ],
  [
    "a symlink",
    "X.md/linked.md",
    async (root) => {
      await writeFile(at(root, ".target"), "theirs\n");
      await symlink(at(root, ".target"), at(root, "X.md/linked.md"));
    },
  ],
];

for (const [what, path, put] of IN_THE_FOLDER) {
  test(`a note does not take the place of a folder that holds ${what}`, async () => {
    const root = await vault({ "Home.md": "home\n", "X.md/a.md": "a\n" });
    await ok(root, call(read, { path: "Home" }));
    await put(root);
    const { head } = await ok(
      root,
      call(hello, { device: "phone", name: "Phone" })
    );
    assert.ok(head !== null);
    refusedWith(
      await refusals(root, [
        call(move, { path: "X.md/a", to: "X" }),
        pushed(head, "op-80000001", [
          { content: null, path: "X.md/a.md" },
          { content: "new\n", path: "X.md" },
        ]),
      ]),
      /something the vault does not keep is there/u
    );
    assert.equal(await text(root, path), "theirs\n");
    assert.equal(await text(root, "X.md/a.md"), "a\n");
    const { revision } = await ok(root, call(read, { path: "Home" }));
    assert.equal(revision, head, "main has not moved");
    await ok(root, call(append, { path: "Home", text: "more" }));
    assert.equal(await text(root, "Home.md"), "home\nmore\n");
  });
}

test("a note still takes the place of a folder of notes alone, and a folder that of a note", async () => {
  const root = await vault({ "X.md/a.md": "a\n", "X.md/b/c.md": "c\n" });
  const { head } = await ok(
    root,
    call(hello, { device: "phone", name: "Phone" })
  );
  assert.ok(head !== null);
  const landed = await ok(
    root,
    pushed(head, "op-81000001", [
      { content: null, path: "X.md/a.md" },
      { content: null, path: "X.md/b/c.md" },
      { content: "x\n", path: "X.md" },
    ])
  );
  assert.equal(landed.status, "landed");
  assert.equal(await text(root, "X.md"), "x\n");
  await ok(root, call(move, { path: "X", to: "X.md/again" }));
  assert.equal(await text(root, "X.md/again.md"), "x\n");
});

test("a note named like a folder of notes, or in a folder named like a note, replaces neither", async () => {
  const root = await vault({ "N.md": "n\n", "X.md/a.md": "a\n" });
  const { head } = await ok(
    root,
    call(hello, { device: "phone", name: "Phone" })
  );
  assert.ok(head !== null);
  refusedWith(
    await refusals(root, [
      call(create, { content: "new\n", path: "X" }),
      call(move, { path: "N", to: "x" }),
      pushed(head, "op-82000001", [{ content: "new\n", path: "X.md" }]),
    ]),
    /has a folder of that name, with "X\.md\/a\.md" in it/u
  );
  refusedWith(
    await refusals(root, [
      call(create, { content: "new\n", path: "N.md/b" }),
      pushed(head, "op-82000002", [{ content: "new\n", path: "N.md/b.md" }]),
    ]),
    /has a file where its folder would be, "N\.md"/u
  );
  assert.deepEqual(await onDevice(root), ["N.md", "X.md/a.md"]);
});

test("no write reaches another repository in the folder, and the vault goes on", async () => {
  const root = await vault({ "Home.md": "home\n", "Other/a.md": "ours\n" });
  const { commit: revision } = await ok(
    root,
    call(append, { path: "Other/a", text: "more" })
  );
  const { commit: head } = await ok(root, call(remove, { path: "Other/a" }));
  await repositoryAt(at(root, "Other"));
  await writeFile(at(root, "Other/a.md"), "theirs\n");
  refusedWith(
    await refusals(root, [
      call(create, { content: "new\n", path: "Other/a" }),
      call(create, { content: "new\n", path: "Other/new" }),
      call(move, { path: "Home", to: "Other/a" }),
      call(restore, { path: "Other/a", revision }),
      pushed(head, "op-60000001", [{ content: "new\n", path: "Other/a.md" }]),
    ]),
    /inside another Git repository/u
  );
  const edited = await no(
    root,
    call(edit, { content: "x\n", path: "Other/a", revision })
  );
  assert.ok(edited instanceof Conflicted);
  refusedWith(
    [
      await no(
        root,
        call(resolve, {
          choices: [{ keep: "write", path: "Other/a.md" }],
          conflict: edited.conflict,
        })
      ),
    ],
    /inside another Git repository/u
  );
  const { revision: now } = await ok(root, call(read, { path: "Home" }));
  assert.equal(now, head);
  await ok(root, call(append, { path: "Home", text: "more" }));
  assert.equal(await text(root, "Other/a.md"), "theirs\n");
});

test("a write onto a symlink inside the vault is refused, and the vault goes on", async () => {
  const root = await vault({ "Home.md": "home\n", "Real/a.md": "real\n" });
  await symlink("Home.md", at(root, "Linked.md"));
  await symlink("Real", at(root, "Folder"));
  refusedWith(
    await refusals(root, [
      call(create, { content: "new\n", path: "Linked" }),
      call(create, { content: "new\n", path: "Folder/new" }),
    ]),
    /does not keep|symlinked folder/u
  );
  await ok(root, call(append, { path: "Home", text: "more" }));
  assert.equal(await text(root, "Home.md"), "home\nmore\n");
});

// Every conversion Git knows, each of which would change what the history holds of these files.
const ATTRIBUTES = `* text=auto
ident.md ident
filter.md filter=shout
wide.md text working-tree-encoding=UTF-16LE
`;
const BYTES = {
  "crlf.md": Buffer.from("one\r\ntwo\r\n"),
  "filter.md": Buffer.from("quiet words\n"),
  "ident.md": Buffer.from("$Id: my own words $\n"),
  "wide.md": Buffer.from("wide\n", "utf16le"),
} satisfies Record<string, Buffer>;
const converting = async (root: string) => {
  await writeFile(at(root, ".gitattributes"), ATTRIBUTES);
};
/** A file's bytes at a revision, as a device reads them. */
const heldAt = (revision: string, path: string) =>
  call(fetch, { path, revision }).pipe(
    Effect.map(({ data, encoding }) => Buffer.from(data, encoding))
  );
const everyFile = (
  revision: string
): Effect.Effect<Record<string, Buffer>, unknown, IIIWorker> =>
  Effect.all(
    Object.fromEntries(
      Object.keys(BYTES).map((path) => [path, heldAt(revision, path)])
    )
  );

test("the history holds the bytes of the files, whatever Git's attributes say", async () => {
  const root = await vault({ "Home.md": "home\n" });
  await ok(root, call(read, { path: "Home" }));
  await converting(root);
  await Promise.all(
    Object.entries(BYTES).map(async ([path, bytes]) => {
      await writeFile(at(root, path), bytes);
    })
  );
  const { commit } = await ok(
    root,
    call(append, { path: "Home", text: "more" })
  );
  assert.deepEqual(await ok(root, everyFile(commit)), BYTES);
  // Deleted and restored, the note is what it was, byte for byte.
  await ok(root, call(remove, { path: "crlf" }));
  await ok(root, call(restore, { path: "crlf", revision: commit }));
  assert.deepEqual(await readFile(at(root, "crlf.md")), BYTES["crlf.md"]);
});

test("a vault whose history has converted text gets the files as they are, once, and loses nothing", async () => {
  const root = await vault({ "Home.md": "home\n" });
  // A vault as the worker left it before: its marks, and what Git's conversions made of the files.
  await Promise.all(
    Object.entries(BYTES).map(async ([path, bytes]) => {
      await writeFile(at(root, path), bytes);
    })
  );
  const commit = await olderVault(root);
  await converting(root);
  gitIn(root, "config", "filter.shout.clean", "tr a-z A-Z");
  const before = commit();
  gitIn(root, "config", "--unset", "filter.shout.clean");
  // Changed by hand since, before the worker was updated.
  await writeFile(at(root, "Home.md"), "by hand\n");

  const { revision } = await ok(root, call(read, { path: "Home" }));
  assert.deepEqual(await ok(root, everyFile(revision)), BYTES);
  const { entries } = await ok(root, call(history, {}));
  assert.deepEqual(
    entries.map(({ message }) => message),
    [
      "Keep the files as they are on disk",
      "Changes made in the folder",
      "Start the vault's history",
    ]
  );
  const old = await ok(root, everyFile(before));
  assert.equal(old["filter.md"]?.toString(), "QUIET WORDS\n");
  for (const [path, bytes] of Object.entries(BYTES)) {
    // oxlint-disable-next-line no-await-in-loop -- one file after the other.
    assert.deepEqual(await readFile(at(root, path)), bytes, path);
  }
});

test("a file that cannot be read stops only itself", async ({
  onTestFinished,
}) => {
  const root = await vault({ "Home.md": "home\n", "Known.md": "known\n" });
  await ok(root, call(read, { path: "Home" }));
  await writeFile(at(root, "Closed.md"), "closed\n");
  await writeFile(at(root, "Known.md"), "known, changed by hand\n");
  const closed = [at(root, "Closed.md"), at(root, "Known.md")];
  const mode = async (to: number) => {
    await Promise.all(
      closed.map(async (path) => {
        await chmod(path, to);
      })
    );
  };
  await mode(0o000);
  onTestFinished(async () => {
    await mode(0o644);
  });
  const { commit } = await ok(
    root,
    call(append, { path: "Home", text: "more" })
  );
  const found = await ok(root, call(search, { query: "home" }));
  assert.equal(found.total, 1);
  refusedWith(
    await refusals(root, [
      call(create, { content: "new\n", path: "Closed" }),
      call(append, { path: "Known", text: "more" }),
      call(remove, { path: "Known" }),
    ]),
    /does not keep|cannot be read/u
  );
  const { revision } = await ok(root, call(read, { path: "Home" }));
  assert.equal(revision, commit, "main has not moved");
  await mode(0o644);
  await ok(root, call(append, { path: "Known", text: "more" }));
  assert.equal(await text(root, "Known.md"), "known, changed by hand\nmore\n");
});

test("a change by hand to a file whose tracking was switched off is seen and kept", async () => {
  const root = await vault({ "Home.md": "home\n", "Other.md": "other\n" });
  await ok(root, call(read, { path: "Home" }));
  gitIn(root, "update-index", "--assume-unchanged", "Home.md");
  gitIn(root, "update-index", "--skip-worktree", "Other.md");
  await writeFile(at(root, "Home.md"), "by hand\n");
  await writeFile(at(root, "Other.md"), "by hand\n");
  await ok(root, call(append, { path: "Home", text: "more" }));
  await ok(root, call(append, { path: "Other", text: "more" }));
  assert.equal(await text(root, "Home.md"), "by hand\nmore\n");
  assert.equal(await text(root, "Other.md"), "by hand\nmore\n");
});

test("a write that is made while the folder cannot follow says so, and is there once it can", async ({
  onTestFinished,
}) => {
  const root = await vault({ "Home.md": "home\n", "Locked/a.md": "a\n" });
  await ok(root, call(read, { path: "Home" }));
  const locked = at(root, "Locked");
  await chmod(locked, 0o555);
  onTestFinished(async () => {
    await chmod(locked, 0o755);
  });
  const failure = await no(
    root,
    call(create, { content: "new\n", path: "Locked/new" })
  );
  assert.ok(failure instanceof FolderUnavailable, JSON.stringify(failure));
  assert.equal(failure.landed, gitIn(root, "rev-parse", "main"));
  assert.match(failure.message, /The change is made.*do not send it again/u);
  await chmod(locked, 0o755);
  await ok(root, call(append, { path: "Home", text: "more" }));
  assert.equal(await text(root, "Locked/new.md"), "new\n");
});
