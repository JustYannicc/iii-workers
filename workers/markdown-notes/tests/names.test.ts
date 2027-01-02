// Names a file can have on disk that Git, or this worker, could take for something else: bytes that
// are not UTF-8, characters Git reads as a pattern, accents a Mac writes apart.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import { Effect, Logger } from "effect";
import { call, eventText } from "iii-effect";
import { test, vi } from "vitest";

import {
  append,
  BadPath,
  create,
  hello,
  list,
  move,
  NoteNotFound,
  pull,
  push,
  read,
  remove,
  search,
} from "../src/contracts.ts";
import { warnOfUnnamed } from "../src/warned.ts";
import { gitIn, no, ok, refusals, run, vault } from "./vault-run.ts";

const at = (root: string, path: string) => nodePath.join(root, path);

const REAL_GIT = execFileSync("which", ["git"], { encoding: "utf-8" }).trim();

/** `Müller.md` in Latin-1, as an old archive leaves it: no UTF-8. */
const LATIN = Buffer.from("M\u00FCller.md", "latin1");

/**
 * Puts a file of that name in the vault. A disk that takes only UTF-8, as a Mac's, refuses it: then
 * git is asked through a wrapper that lists it among the new files, as git on Linux does.
 */
const putLatin = async (root: string) => {
  try {
    await writeFile(
      Buffer.concat([Buffer.from(`${root}/`), LATIN]),
      "from an old archive\n"
    );
  } catch {
    const bin = await vault({
      git: `#!/bin/sh
"${REAL_GIT}" "$@" || exit $?
case " $* " in *" --others "*) printf 'M\\374ller.md\\0' ;; esac
`,
    });
    await chmod(at(bin, "git"), 0o755);
    vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
  }
};

test("a file whose name is not UTF-8 stays out and is named, and the vault goes on", async ({
  onTestFinished,
}) => {
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const root = await vault({ "Home.md": "home\n" });
  await putLatin(root);
  // The first call, which names the file, and each after it: reads, writes and a device's.
  const { events, result } = await run(
    root,
    call(hello, { device: "phone", name: "Phone" })
  );
  assert.match(eventText(events), /M\uFFFDller\.md.*stays out of the vault/u);
  assert.ok(result._tag === "Success" && result.success.head !== null);
  const { head } = result.success;
  await ok(root, call(append, { path: "Home", text: "more" }));
  await writeFile(at(root, "New.md"), "by hand\n");
  await ok(
    root,
    call(push, {
      base: head,
      device: "phone",
      edits: [{ content: "from the phone\n", path: "Phone.md" }],
      operation: "op-96000001",
    })
  );
  const { listed, onDevice } = await ok(
    root,
    Effect.all({
      listed: call(list, {}),
      onDevice: call(pull, { device: "phone", since: null }),
    })
  );
  const all = ["Home.md", "New.md", "Phone.md"];
  assert.deepEqual(listed.notes.map(({ path }) => path).toSorted(), all);
  assert.deepEqual(onDevice.changes.map(({ path }) => path).toSorted(), all);
  assert.deepEqual(gitIn(root, "ls-files").split("\n"), all);
});

// Only a disk that keeps names as bytes can hold such a folder; a Mac's cannot.
test.runIf(process.platform === "linux")(
  "a folder whose name is not UTF-8 counts as empty and is named, and every function goes on",
  async () => {
    const root = await vault({ "Home.md": "home\n" });
    const folder = Buffer.concat([
      Buffer.from(`${root}/`),
      Buffer.from("M\u00FCller", "latin1"),
    ]);
    await mkdir(folder);
    await writeFile(Buffer.concat([folder, Buffer.from("/a.md")]), "a\n");
    await writeFile(at(root, ".gitignore"), "Private/\n");
    await mkdir(at(root, "Private"));
    await mkdir(
      Buffer.concat([
        Buffer.from(`${root}/Private/`),
        Buffer.from("B\u00FCcher", "latin1"),
      ])
    );
    const { events, result } = await run(root, call(list, {}));
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(
      result.success.notes.map(({ path }) => path),
      ["Home.md"]
    );
    assert.match(eventText(events), /M\uFFFDller.*counts as empty/u);
    assert.match(eventText(events), /1 folder below an ignore rule/u);
    assert.doesNotMatch(eventText(events), /Private/u);
    await ok(root, call(read, { path: "Home" }));
    await ok(root, call(search, { query: "home" }));
    await ok(root, call(append, { path: "Home", text: "more" }));
    await ok(root, call(create, { content: "new\n", path: "New" }));
    assert.deepEqual(gitIn(root, "ls-files").split("\n"), [
      "Home.md",
      "New.md",
    ]);
  }
);

test("a folder below an ignore rule whose name is not UTF-8 is counted in the log, never named", async () => {
  const root = await vault({
    ".gitignore": "Private/\nM*ller-old/\n",
    "Home.md": "home\n",
  });
  await ok(root, call(list, {}));
  // As the walk finds them on a disk that keeps names as bytes: Linux's, not a Mac's.
  const folders = [
    "Archive/M\uFFFDller",
    "M\uFFFDller-old",
    "Private/B\uFFFDcher",
  ];
  const said: string[] = [];
  const logger = Logger.make(({ message }) => {
    said.push(String(message));
  });
  const warn = async (paths: readonly string[]) => {
    await Effect.runPromise(
      warnOfUnnamed(root, paths).pipe(Effect.provide(Logger.layer([logger])))
    );
  };
  await warn(folders);
  // Said once: every call meets them again.
  await warn(folders);
  assert.equal(said.length, 2, said.join("\n"));
  assert.match(
    said[0] ?? "",
    /"Archive\/M\uFFFDller" counts as empty.*rename it/u
  );
  assert.match(said[1] ?? "", /: 2 folders below an ignore rule/u);
  assert.doesNotMatch(said[1] ?? "", /Private|cher|ller|rename/u);
});

/** Each name below Private/, with a tracked note its characters would match as a pattern. */
const PATTERNS = [
  { hidden: "What?.md", tracked: "What1.md" },
  { hidden: "What*.md", tracked: "Whatever.md" },
  { hidden: "What[ab].md", tracked: "Whata.md" },
] as const;

for (const { hidden, tracked } of PATTERNS) {
  test(`an ignored ${hidden} is not taken for the tracked ${tracked}`, async () => {
    const root = await vault({
      "Home.md": "home\n",
      [`Private/${tracked}`]: "tracked\n",
    });
    const { head } = await ok(
      root,
      call(hello, { device: "phone", name: "Phone" })
    );
    assert.ok(head !== null);
    await writeFile(at(root, ".gitignore"), "Private/\n");
    const path = `Private/${hidden}`;
    const refused = async () => {
      const failures = await refusals(root, [
        call(create, { content: "new\n", path }),
        call(move, { path: "Home", to: path }),
        call(push, {
          base: head,
          device: "phone",
          edits: [{ content: "new\n", path }],
          operation: `op-${hidden.length}7000001`,
        }),
      ]);
      for (const failure of failures) {
        assert.ok(failure instanceof BadPath, JSON.stringify(failure));
        assert.match(failure.message, /an ignore rule keeps it out/u);
      }
    };
    // Where nothing is on disk, and over a file that is there.
    await refused();
    await writeFile(at(root, path), "mine\n");
    await refused();
    const { found, listed } = await ok(
      root,
      Effect.all({
        found: call(search, { query: "mine" }),
        listed: call(list, {}),
      })
    );
    assert.deepEqual(listed.notes.map(({ path: each }) => each).toSorted(), [
      "Home.md",
      `Private/${tracked}`,
    ]);
    assert.equal(found.total, 0);
    assert.ok((await no(root, call(read, { path }))) instanceof NoteNotFound);
    assert.equal(await readFile(at(root, path), "utf-8"), "mine\n");
  });
}

test("a rule with an accent keeps out a folder whose name the disk writes apart", async () => {
  const composed = "Priv\u00E9";
  const root = await vault({ "Home.md": "home\n" });
  await ok(root, call(read, { path: "Home" }));
  await writeFile(at(root, ".gitignore"), `${composed}/\n`);
  const apart = composed.normalize("NFD");
  await mkdir(at(root, apart));
  await writeFile(at(root, `${apart}/a.md`), "mine\n");
  // Linux tells the two names apart, and so does its git: there the rule names another folder.
  const isOneName = process.platform === "darwin";
  const { notes } = await ok(root, call(list, {}));
  assert.deepEqual(
    notes.map(({ path }) => path.normalize("NFC")).toSorted(),
    isOneName ? ["Home.md"] : ["Home.md", `${composed}/a.md`]
  );
  const failure = await no(
    root,
    call(create, { content: "new\n", path: `${composed}/b` })
  );
  assert.ok(failure instanceof BadPath);
  assert.match(failure.message, /an ignore rule keeps it out/u);
});

test("a write into a folder that cannot be reached is a BadPath, and nothing lands", async ({
  onTestFinished,
}) => {
  const root = await vault({ "Closed/a.md": "a\n", "Home.md": "home\n" });
  const { revision } = await ok(root, call(read, { path: "Home" }));
  const closed = at(root, "Closed");
  await chmod(closed, 0o000);
  onTestFinished(async () => {
    await chmod(closed, 0o755);
  });
  const failures = await refusals(root, [
    call(create, { content: "new\n", path: "Closed/b" }),
    call(append, { path: "Closed/a", text: "more" }),
    call(remove, { path: "Closed/a" }),
    call(move, { path: "Home", to: "Closed/b" }),
  ]);
  for (const failure of failures) {
    assert.ok(failure instanceof BadPath, JSON.stringify(failure));
    assert.match(failure.message, /its folder cannot be reached/u);
  }
  const now = await ok(root, call(read, { path: "Home" }));
  assert.equal(now.revision, revision, "main has not moved");
});
