import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test, vi } from "vitest";

import manifest from "../package.json" with { type: "json" };
import {
  append,
  appendDaily,
  changes,
  conflicts,
  Conflicted,
  create,
  devices,
  edit,
  fetch,
  FileTooLarge,
  FolderUnavailable,
  hello,
  history,
  move,
  NoteExists,
  NoteNotFound,
  onHead,
  OperationReused,
  pull,
  push,
  read,
  remove,
  resolve,
  restore,
  BadPath,
  status,
} from "../src/contracts.ts";
import { settings } from "../src/settings.ts";
import { all } from "./vault-fixture.ts";

// A throwaway vault per test: a fresh folder the worker turns into its repository.
const made: string[] = [];
process.once("exit", () => {
  for (const dir of made) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const vault = async (files: Record<string, string> = {}) => {
  const root = await mkdtemp(nodePath.join(tmpdir(), "obsidian-repo-"));
  made.push(root);
  await Promise.all(
    Object.entries(files).map(async ([path, text]) => {
      await mkdir(nodePath.dirname(nodePath.join(root, path)), {
        recursive: true,
      });
      await writeFile(nodePath.join(root, path), text);
    })
  );
  return root;
};

const gitIn = (root: string, ...args: string[]) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf-8" }).trim();

/** The on-head hints the stand-in devices received, in the current run. */
const hinted: { device: string; head: string }[] = [];

/** Serves every function, plus stand-ins for devices' on-head hints that record each call. */
const run = async <A, E>(
  root: string,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const events: WideEvent[] = [];
  hinted.length = 0;
  const stand = (device: string) =>
    implement(onHead(device), ({ head }) =>
      Effect.sync(() => {
        hinted.push({ device, head });
        return {};
      })
    );
  const worker = serve(...all, stand("laptop"), stand("phone")).pipe(
    Layer.provide(
      settings.of({
        agentName: "Agent",
        dailyFolder: "",
        dailyFormat: "YYYY-MM-DD",
        excluded: [],
        folder: root,
        maxFileBytes: 64,
        searchLimit: 20,
        timeZone: "UTC",
      })
    ),
    Layer.provideMerge(
      testLayer({
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
  return { events, result };
};

const ok = async <A, E>(
  root: string,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const { result } = await run(root, effect);
  if (result._tag === "Failure") {
    assert.fail(JSON.stringify(result.failure));
  }
  return result.success;
};

const no = async <A, E>(
  root: string,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const { result } = await run(root, effect);
  if (result._tag === "Success") {
    assert.fail(`expected a failure, got ${JSON.stringify(result.success)}`);
  }
  return result.failure;
};

test("the first call makes the folder a repository, hidden files left out", async () => {
  const root = await vault({
    ".obsidian/app.json": "{}",
    "Home.md": "# Home\n",
  });
  const note = await ok(root, call(read, { path: "Home" }));
  assert.equal(gitIn(root, "rev-parse", "main"), note.revision);
  assert.equal(gitIn(root, "ls-files"), "Home.md");
  assert.equal(
    gitIn(root, "log", "-1", "--format=%s"),
    "Start the vault's history"
  );
});

test("changes made in the folder by hand are kept as their own commit", async () => {
  const root = await vault({ "Home.md": "one\n" });
  await ok(root, call(read, { path: "Home" }));
  await writeFile(nodePath.join(root, "Home.md"), "two\n");
  await ok(root, call(append, { path: "Home", text: "three" }));
  assert.equal(
    await readFile(nodePath.join(root, "Home.md"), "utf-8"),
    "two\nthree\n"
  );
  assert.deepEqual(gitIn(root, "log", "--format=%s").split("\n"), [
    "obsidian::append Home.md",
    "Changes made in the folder",
    "Start the vault's history",
  ]);
});

test("history names who changed a note, and restore brings a deleted note back", async () => {
  const root = await vault();
  const created = await ok(
    root,
    call(create, { content: "v1\n", path: "Plan" })
  );
  await ok(root, call(append, { path: "Plan", text: "v2" }));
  const removed = await ok(root, call(remove, { path: "Plan" }));
  assert.equal(removed.size, 0);
  const { entries } = await ok(root, call(history, { path: "Plan" }));
  assert.deepEqual(
    entries.map(({ author, message }) => [author, message]),
    [
      ["Agent", "obsidian::delete Plan.md"],
      ["Agent", "obsidian::append Plan.md"],
      ["Agent", "obsidian::create Plan.md"],
    ]
  );
  const back = await ok(
    root,
    call(restore, { path: "Plan", revision: created.commit })
  );
  assert.equal(back.created, true);
  assert.equal(await readFile(nodePath.join(root, "Plan.md"), "utf-8"), "v1\n");
  const listed = await ok(root, call(changes, { from: created.commit }));
  assert.deepEqual(listed.changes, []);
  const since = await ok(root, call(changes, { from: removed.commit }));
  assert.deepEqual(since.changes, [{ change: "added", path: "Plan.md" }]);
});

test("an edit on an older revision keeps changes made since; the same lines wait as a conflict", async () => {
  const root = await vault({ "Note.md": "a\nb\nc\nd\ne\n" });
  const before = await ok(root, call(read, { path: "Note" }));
  await ok(root, call(append, { path: "Note", text: "f" }));
  await ok(
    root,
    call(edit, {
      content: "A\nb\nc\nd\ne\n",
      path: "Note",
      revision: before.revision,
    })
  );
  assert.equal(
    await readFile(nodePath.join(root, "Note.md"), "utf-8"),
    "A\nb\nc\nd\ne\nf\n"
  );

  const seen = await ok(root, call(read, { path: "Note" }));
  await ok(
    root,
    call(edit, {
      content: "A\nB\nc\nd\ne\nf\n",
      path: "Note",
      revision: seen.revision,
    })
  );
  const clash = await no(
    root,
    call(edit, {
      content: "A\nX\nc\nd\ne\nf\n",
      path: "Note",
      revision: seen.revision,
    })
  );
  assert.ok(clash instanceof Conflicted);
  assert.deepEqual(clash.paths, ["Note.md"]);
  assert.equal(
    await readFile(nodePath.join(root, "Note.md"), "utf-8"),
    "A\nB\nc\nd\ne\nf\n"
  );
  const waiting = await ok(root, call(conflicts, {}));
  assert.deepEqual(
    waiting.conflicts.map(({ conflict, paths }) => [conflict, paths]),
    [[clash.conflict, ["Note.md"]]]
  );
  const settled = await ok(
    root,
    call(resolve, {
      choices: [{ keep: "write", path: "Note.md" }],
      conflict: clash.conflict,
    })
  );
  assert.equal(
    await readFile(nodePath.join(root, "Note.md"), "utf-8"),
    "A\nX\nc\nd\ne\nf\n"
  );
  assert.equal(
    gitIn(root, "rev-list", "--parents", "-n", "1", settled.commit).split(" ")
      .length,
    3
  );
  const after = await ok(root, call(conflicts, {}));
  assert.deepEqual(after.conflicts, []);
});

test("a device pushes once per operation, pulls what changed, and reads files in parts", async () => {
  const root = await vault({ "Home.md": "home\n" });
  const { head } = await ok(
    root,
    call(hello, { device: "laptop", name: "Laptop" })
  );
  assert.ok(head !== null);
  const edits = [{ content: "from the laptop\n", path: "Synced.md" }];
  const first = await ok(
    root,
    call(push, {
      base: head,
      device: "laptop",
      edits,
      operation: "op-00000001",
    })
  );
  assert.equal(first.status, "landed");
  const again = await ok(
    root,
    call(push, {
      base: head,
      device: "laptop",
      edits,
      operation: "op-00000001",
    })
  );
  assert.deepEqual(again, first);
  assert.equal(
    gitIn(root, "log", "--format=%an %s", "-1"),
    "Laptop Sync from Laptop"
  );
  const reused = await no(
    root,
    call(push, {
      base: head,
      device: "laptop",
      edits: [{ content: "else", path: "Synced.md" }],
      operation: "op-00000001",
    })
  );
  assert.ok(reused instanceof OperationReused);
  const known = await ok(root, call(status, { operation: "op-00000001" }));
  assert.equal(known.landing?.status, "landed");
  const unknown = await ok(root, call(status, { operation: "never-sent" }));
  assert.equal(unknown.landing, null);

  const pulled = await ok(
    root,
    call(pull, { device: "phone", limit: 1, since: head })
  );
  assert.equal(pulled.head, first.head);
  assert.deepEqual(
    pulled.changes.map(({ path }) => path),
    ["Synced.md"]
  );
  assert.equal(pulled.next, null);
  const text = await ok(
    root,
    call(fetch, { path: "Synced.md", revision: first.head })
  );
  assert.deepEqual([text.encoding, text.data], ["utf-8", "from the laptop\n"]);

  const bytes = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  await ok(
    root,
    call(push, {
      base: first.head,
      device: "laptop",
      edits: [
        {
          content: bytes.toString("base64"),
          encoding: "base64",
          path: "photo.png",
        },
      ],
      operation: "op-00000002",
    })
  );
  const at = gitIn(root, "rev-parse", "main");
  const part = await ok(
    root,
    call(fetch, { length: 4, offset: 4, path: "photo.png", revision: at })
  );
  assert.deepEqual(
    [part.encoding, Buffer.from(part.data, "base64"), part.next],
    ["base64", bytes.subarray(4, 8), 8]
  );
  const large = await no(
    root,
    call(push, {
      base: at,
      device: "laptop",
      edits: [{ content: "x".repeat(65), path: "Big.md" }],
      operation: "op-00000003",
    })
  );
  assert.ok(large instanceof FileTooLarge);
  const hidden = await no(
    root,
    call(push, {
      base: at,
      device: "laptop",
      edits: [{ content: "{}", path: ".obsidian/app.json" }],
      operation: "op-00000004",
    })
  );
  assert.ok(hidden instanceof BadPath);
  const listed = await ok(root, call(devices, {}));
  assert.deepEqual(
    listed.devices.map(({ device, name }) => [device, name]),
    [
      ["laptop", "Laptop"],
      ["phone", "phone"],
    ]
  );
});

test("a device's push on an old revision merges, or waits as a conflict; its text never reaches an event", async () => {
  const root = await vault({ "Note.md": "a\nb\nc\nd\ne\n" });
  const { head } = await ok(
    root,
    call(hello, { device: "phone", name: "Phone" })
  );
  await ok(root, call(append, { path: "Note", text: "zebracorn agent line" }));
  const merged = await run(
    root,
    call(push, {
      base: head,
      device: "phone",
      edits: [{ content: "A\nb\nc\nd\ne\n", path: "Note.md" }],
      operation: "op-10000001",
    })
  );
  assert.ok(
    merged.result._tag === "Success" &&
      merged.result.success.status === "landed"
  );
  assert.equal(
    await readFile(nodePath.join(root, "Note.md"), "utf-8"),
    "A\nb\nc\nd\ne\nzebracorn agent line\n"
  );
  const clash = await run(
    root,
    call(push, {
      base: head,
      device: "phone",
      edits: [{ content: "Q zebracorn\nb\nc\nd\ne\n", path: "Note.md" }],
      operation: "op-10000002",
    })
  );
  assert.ok(
    clash.result._tag === "Success" &&
      clash.result.success.status === "conflict"
  );
  assert.deepEqual(clash.result.success.conflict?.paths, ["Note.md"]);
  for (const event of [...merged.events, ...clash.events]) {
    assert.equal(JSON.stringify(event).includes("zebracorn"), false);
  }
});

test("after a change lands, every other device is told, a hint to pull", async () => {
  const root = await vault({ "Home.md": "home\n" });
  const { head } = await ok(
    root,
    call(hello, { device: "laptop", name: "Laptop" })
  );
  await ok(root, call(hello, { device: "phone", name: "Phone" }));
  const landed = await ok(
    root,
    Effect.gen(function* pushAndWait() {
      const landing = yield* call(push, {
        base: head,
        device: "laptop",
        edits: [{ content: "x\n", path: "New.md" }],
        operation: "op-20000001",
      });
      // The hint goes out in the background; wait for it while the worker still runs.
      yield* waitFor("the phone's hint", () => hinted.length > 0, {
        seen: () => hinted,
      });
      // Retrying the same operation moves nothing, so nobody is told twice.
      yield* call(push, {
        base: head,
        device: "laptop",
        edits: [{ content: "x\n", path: "New.md" }],
        operation: "op-20000001",
      });
      yield* call(append, { path: "New", text: "y" });
      // The agent's write reaches both devices; the retry sent nothing in between.
      yield* waitFor("the agent write's hints", () => hinted.length >= 3, {
        seen: () => hinted,
      });
      return landing.head;
    })
  );
  assert.deepEqual(hinted[0], { device: "phone", head: landed });
  assert.equal(hinted.length, 3);
  assert.deepEqual(
    hinted
      .slice(1)
      .map(({ device }) => device)
      .toSorted(),
    ["laptop", "phone"]
  );
});

test("a crash between moving main and the folder following never reverts the change", async () => {
  const root = await vault({ "Home.md": "old\n" });
  const { head } = await ok(
    root,
    call(hello, { device: "laptop", name: "Laptop" })
  );
  const landed = await ok(
    root,
    call(push, {
      base: head,
      device: "laptop",
      edits: [{ content: "new\n", path: "Home.md" }],
      operation: "op-30000001",
    })
  );
  // As if the process died after main moved: the folder and its ref are still at the old commit.
  gitIn(root, "update-ref", "refs/obsidian/folder", head ?? "");
  gitIn(root, "read-tree", "-u", "--reset", head ?? "");
  await ok(root, call(create, { content: "x\n", path: "Other" }));
  assert.equal(
    await readFile(nodePath.join(root, "Home.md"), "utf-8"),
    "new\n"
  );
  assert.ok(gitIn(root, "log", "--format=%H", "main").includes(landed.head));
  assert.equal(gitIn(root, "show", "main:Home.md"), "new");
});

test("a hand edit in the folder survives a device's change to another note", async () => {
  const root = await vault({ "Home.md": "home\n", "Plan.md": "plan\n" });
  const { head } = await ok(
    root,
    call(hello, { device: "laptop", name: "Laptop" })
  );
  await writeFile(
    nodePath.join(root, "Plan.md"),
    "plan, edited on the server\n"
  );
  await ok(
    root,
    call(push, {
      base: head,
      device: "laptop",
      edits: [{ content: "home from the laptop\n", path: "Home.md" }],
      operation: "op-40000001",
    })
  );
  assert.equal(
    await readFile(nodePath.join(root, "Plan.md"), "utf-8"),
    "plan, edited on the server\n"
  );
  assert.equal(
    await readFile(nodePath.join(root, "Home.md"), "utf-8"),
    "home from the laptop\n"
  );
  assert.equal(gitIn(root, "status", "--porcelain"), "");
});

test("a folder that already holds another Git repository is refused, never taken over", async () => {
  const root = await vault({ "Home.md": "home\n" });
  execFileSync("git", ["-C", root, "init", "-q", "-b", "master"]);
  execFileSync("git", ["-C", root, "add", "."]);
  execFileSync("git", [
    "-C",
    root,
    "-c",
    "user.name=x",
    "-c",
    "user.email=x@example.com",
    "commit",
    "-qm",
    "theirs",
  ]);
  const refused = await no(root, call(read, { path: "Home" }));
  assert.equal(
    JSON.stringify(refused).includes("existing-git-repository"),
    true
  );
  assert.equal(gitIn(root, "branch", "--show-current"), "master");
});

/** The failures of calls that must all fail, in one run. */
const refusals = async (
  root: string,
  effects: readonly Effect.Effect<unknown, unknown, IIIWorker>[]
) => await ok(root, Effect.all(effects.map((effect) => Effect.flip(effect))));

/** Another repository in the folder, as `git init` leaves it. */
const repositoryAt = async (dir: string) => {
  await mkdir(nodePath.join(dir, ".git/objects"), { recursive: true });
  await mkdir(nodePath.join(dir, ".git/refs"), { recursive: true });
  await writeFile(nodePath.join(dir, ".git/HEAD"), "ref: refs/heads/main\n");
};

/** Where an ignore rule can come from, each naming a folder and a daily note. */
const RULE = "Private/\n2026-12-24.md\n";
const IGNORED_BY = [
  { file: ".gitignore", rule: RULE },
  { file: "Private/.gitignore", rule: "*\n" },
  { file: ".git/info/exclude", rule: RULE },
  { file: ".git/config", rule: "[core]\n\texcludesFile = " },
] as const;

for (const { file, rule } of IGNORED_BY) {
  test(`a note ignored through ${file} is never overwritten, and every version stays in history`, async () => {
    const root = await vault({
      ".rules": RULE,
      "2026-12-24.md": "day\n",
      "Home.md": "home\n",
    });
    // The worker makes its repository first; then the rule and the note come, by hand.
    await ok(root, call(read, { path: "Home" }));
    await mkdir(nodePath.join(root, "Private"));
    const note = nodePath.join(root, "Private/a.md");
    await writeFile(note, "first\n");
    await appendFile(
      nodePath.join(root, file),
      file === ".git/config"
        ? `${rule}${nodePath.join(root, ".rules")}\n`
        : rule
    );

    const [taken, moved] = await refusals(root, [
      call(create, { content: "new\n", path: "Private/a" }),
      call(move, { path: "Home", to: "Private/a" }),
    ]);
    assert.ok(taken instanceof NoteExists);
    assert.ok(moved instanceof NoteExists);
    assert.equal(await readFile(note, "utf-8"), "first\n");

    const { revision } = await ok(
      root,
      Effect.gen(function* writing() {
        yield* call(appendDaily, { date: "2026-12-24", text: "more" });
        const first = yield* call(append, { path: "Private/a", text: "more" });
        yield* call(edit, {
          content: "third\n",
          path: "Private/a",
          revision: first.commit,
        });
        yield* call(remove, { path: "Private/a" });
        return { revision: first.commit };
      })
    );
    assert.equal(
      await readFile(nodePath.join(root, "2026-12-24.md"), "utf-8"),
      "day\nmore\n"
    );
    // Made again by hand: restoring over it keeps that text too.
    await mkdir(nodePath.dirname(note), { recursive: true });
    await writeFile(note, "by hand\n");
    await ok(root, call(restore, { path: "Private/a", revision }));
    assert.equal(await readFile(note, "utf-8"), "first\nmore\n");

    const versions = await ok(
      root,
      Effect.gen(function* everyVersion() {
        const { entries } = yield* call(history, { path: "Private/a" });
        return yield* Effect.all(
          entries.map(({ commit }) =>
            call(fetch, { path: "Private/a.md", revision: commit }).pipe(
              Effect.map(({ data }) => data),
              Effect.orElseSucceed(() => "(deleted)")
            )
          )
        );
      })
    );
    assert.deepEqual(versions, [
      "first\nmore\n",
      "by hand\n",
      "(deleted)",
      "third\n",
      "first\nmore\n",
      "first\n",
    ]);
  });
}

test("the machine's own ignore file hides no note", async ({
  onTestFinished,
}) => {
  const root = await vault({ "Private/a.md": "first\n" });
  vi.stubEnv("XDG_CONFIG_HOME", await vault({ "git/ignore": RULE }));
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const taken = await no(
    root,
    call(create, { content: "new\n", path: "Private/a" })
  );
  assert.ok(taken instanceof NoteExists);
});

test("no write reaches another repository in the folder, and the vault goes on", async () => {
  const root = await vault({
    ".gitignore": "Other/\n",
    "Home.md": "home\n",
    "Other/a.md": "ours\n",
  });
  const { commit: revision } = await ok(
    root,
    call(append, { path: "Other/a", text: "more" })
  );
  const { commit: head } = await ok(root, call(remove, { path: "Other/a" }));
  const theirs = nodePath.join(root, "Other/a.md");
  await repositoryAt(nodePath.dirname(theirs));
  await writeFile(theirs, "theirs\n");

  const refused = await refusals(root, [
    call(create, { content: "new\n", path: "Other/a" }),
    call(create, { content: "new\n", path: "Other/new" }),
    call(move, { path: "Home", to: "Other/a" }),
    call(restore, { path: "Other/a", revision }),
    call(push, {
      base: head,
      device: "phone",
      edits: [{ content: "new\n", path: "Other/a.md" }],
      operation: "op-60000001",
    }),
  ]);
  assert.deepEqual(
    refused.map((failure) => failure instanceof BadPath),
    [true, true, true, true, true]
  );
  const unknown = await refusals(root, [
    call(append, { path: "Other/a", text: "x" }),
    call(remove, { path: "Other/a" }),
  ]);
  assert.deepEqual(
    unknown.map((failure) => failure instanceof NoteNotFound),
    [true, true]
  );
  // An edit of the text the vault once had waits as a conflict; nothing lands.
  const edited = await no(
    root,
    call(edit, { content: "x\n", path: "Other/a", revision })
  );
  assert.ok(edited instanceof Conflicted);
  const settled = await no(
    root,
    call(resolve, {
      choices: [{ keep: "write", path: "Other/a.md" }],
      conflict: edited.conflict,
    })
  );
  assert.ok(settled instanceof FolderUnavailable);
  assert.equal(settled.code, "path-taken");
  assert.equal(await readFile(theirs, "utf-8"), "theirs\n");
  const { revision: now } = await ok(root, call(read, { path: "Home" }));
  assert.equal(now, head);
  await ok(root, call(append, { path: "Home", text: "more" }));
  assert.equal(await readFile(theirs, "utf-8"), "theirs\n");
});

test("a write onto a symlink inside the vault is refused, and the vault goes on", async () => {
  const root = await vault({ "Home.md": "home\n", "Real/a.md": "real\n" });
  await symlink("Home.md", nodePath.join(root, "Linked.md"));
  await symlink("Real", nodePath.join(root, "Folder"));
  const refused = await refusals(root, [
    call(create, { content: "new\n", path: "Linked" }),
    call(create, { content: "new\n", path: "Folder/new" }),
  ]);
  assert.deepEqual(
    refused.map((failure) => failure instanceof BadPath),
    [true, true]
  );
  await ok(root, call(append, { path: "Home", text: "more" }));
  assert.equal(
    await readFile(nodePath.join(root, "Home.md"), "utf-8"),
    "home\nmore\n"
  );
});

test("symlinks in the folder stay out of the vault", async () => {
  const root = await vault({ "Home.md": "home\n" });
  await symlink("/etc/hosts", nodePath.join(root, "Linked.md"));
  await ok(root, call(read, { path: "Home" }));
  assert.equal(gitIn(root, "ls-files"), "Home.md");
});

test("a device's push takes the vault's spelling of a path, and a device with nothing meets existing notes as conflicts", async () => {
  const root = await vault({ "Note.md": "vault\n" });
  const { head } = await ok(
    root,
    call(hello, { device: "phone", name: "Phone" })
  );
  await ok(
    root,
    call(push, {
      base: head,
      device: "phone",
      edits: [{ content: "phone\n", path: "note.md" }],
      operation: "op-50000001",
    })
  );
  assert.equal(gitIn(root, "ls-files"), "Note.md");
  assert.equal(
    await readFile(nodePath.join(root, "Note.md"), "utf-8"),
    "phone\n"
  );
  const fresh = await ok(
    root,
    call(push, {
      base: null,
      device: "laptop",
      edits: [{ content: "laptop\n", path: "Note.md" }],
      operation: "op-50000002",
    })
  );
  assert.equal(fresh.status, "conflict");
  const added = await ok(
    root,
    call(push, {
      base: null,
      device: "laptop",
      edits: [{ content: "new\n", path: "Only on the laptop.md" }],
      operation: "op-50000003",
    })
  );
  assert.equal(added.status, "landed");
  const twice = await no(
    root,
    call(push, {
      base: added.head,
      device: "laptop",
      edits: [
        { content: "a", path: "x.md" },
        { content: "b", path: "X.md" },
      ],
      operation: "op-50000004",
    })
  );
  assert.ok(twice instanceof BadPath);
});

test("an operation that changed nothing still cannot be reused for another change", async () => {
  const root = await vault({ "Same.md": "same\n" });
  const { head } = await ok(
    root,
    call(hello, { device: "phone", name: "Phone" })
  );
  const nothing = await ok(
    root,
    call(push, {
      base: head,
      device: "phone",
      edits: [{ content: "same\n", path: "Same.md" }],
      operation: "op-60000001",
    })
  );
  assert.deepEqual([nothing.status, nothing.head], ["landed", head]);
  const reused = await no(
    root,
    call(push, {
      base: head,
      device: "phone",
      edits: [{ content: "other\n", path: "Same.md" }],
      operation: "op-60000001",
    })
  );
  assert.ok(reused instanceof OperationReused);
});

test("a pull's pages all come from the head of its first page", async () => {
  const root = await vault({ "Home.md": "home\n" });
  const { head } = await ok(
    root,
    call(hello, { device: "phone", name: "Phone" })
  );
  await ok(root, call(create, { content: "a\n", path: "A" }));
  await ok(root, call(create, { content: "b\n", path: "B" }));
  const first = await ok(
    root,
    call(pull, { device: "phone", limit: 1, since: head })
  );
  await ok(root, call(create, { content: "0\n", path: "0 first by name" }));
  const second = await ok(
    root,
    call(pull, {
      cursor: first.next ?? 0,
      device: "phone",
      limit: 1,
      since: head,
      ...(first.head === null ? {} : { to: first.head }),
    })
  );
  assert.deepEqual(
    [...first.changes, ...second.changes].map(({ path }) => path),
    ["A.md", "B.md"]
  );
  assert.equal(second.next, null);
  const listed = await ok(root, call(devices, {}));
  assert.equal(listed.devices[0]?.revision, first.head);
  const later = await ok(
    root,
    call(pull, { device: "phone", since: first.head })
  );
  assert.deepEqual(
    later.changes.map(({ path }) => path),
    ["0 first by name.md"]
  );
});

test("a conflict id is only ever a conflict's id", async () => {
  const root = await vault({ "Home.md": "home\n" });
  const { result } = await run(
    root,
    call(resolve, { choices: [], conflict: "main~1" })
  );
  assert.equal(result._tag, "Failure");
});
