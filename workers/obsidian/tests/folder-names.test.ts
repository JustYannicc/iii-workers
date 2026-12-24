// A note and a folder of one name, on two sides of a conflict or side by side on a disk that tells
// capitals apart; and what the devices hear when only the folder could not follow a write.
import assert from "node:assert/strict";
import { chmod } from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";
import { call, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { agent } from "../src/context.ts";
import {
  conflicts,
  create,
  fetch,
  FolderUnavailable,
  hello,
  push,
  resolve,
} from "../src/contracts.ts";
import { commitEdits, pathsAt } from "../src/repository.ts";
import { gitIn, hinted, ok, vault } from "./vault-run.ts";

/** A tree with a file TODO beside a folder todo/, which only some disks can hold. */
const bothNames = (root: string) => {
  const blob = gitIn(root, "rev-parse", "HEAD:Home.md");
  for (const path of ["Home.md", "TODO", "todo/a.md"]) {
    gitIn(
      root,
      "update-index",
      "--add",
      "--cacheinfo",
      `100644,${blob},${path}`
    );
  }
  const tree = gitIn(root, "write-tree");
  return gitIn(
    root,
    "-c",
    "user.name=A",
    "-c",
    "user.email=",
    "commit-tree",
    tree,
    "-m",
    "Both"
  );
};

test("two names of the vault that clash refuse only a write to one of them", async () => {
  const root = await vault({ "Home.md": "home\n" });
  await ok(root, call(hello, { device: "phone", name: "Phone" }));
  const base = bothNames(root);
  const writing = (path: string) =>
    commitEdits(root, {
      author: agent("Agent"),
      base,
      edits: [{ content: Buffer.from("t\n"), path }],
      message: "Write",
      operation: `op-${path}`,
    });
  const commit = await Effect.runPromise(writing("t.md"));
  assert.deepEqual(await Effect.runPromise(pathsAt(root, commit)), [
    "Home.md",
    "TODO",
    "t.md",
    "todo/a.md",
  ]);
  const refused = await Effect.runPromise(
    Effect.all([
      Effect.flip(writing("TODO")),
      Effect.flip(writing("todo/a.md")),
      Effect.flip(writing("todo/b.md")),
    ])
  );
  for (const failure of refused) {
    assert.equal(failure._tag, "BadPath");
  }
});

/** A device's push from before, of one file. */
const pushed = (base: string, path: string, operation: string) =>
  call(push, {
    base,
    device: "phone",
    edits: [{ content: "from the phone\n", path }],
    operation,
  });

const textAt = async (root: string, revision: string, path: string) => {
  const { data } = await ok(root, call(fetch, { path, revision }));
  return data;
};

const NOTE_AGAINST_FOLDER = [
  {
    // The vault made a folder X.md meanwhile; the phone made a note X.md.
    inVault: "X.md/a",
    kept: { vault: undefined, write: "from the phone\n" },
    pushedAs: "X.md",
    stays: "X.md/a.md",
  },
  {
    // The other way round.
    inVault: "X",
    kept: { vault: "in the vault\n", write: undefined },
    pushedAs: "X.md/a.md",
    stays: "X.md/a.md",
  },
] as const;

for (const { inVault, kept, pushedAs, stays } of NOTE_AGAINST_FOLDER) {
  for (const keep of ["vault", "write"] as const) {
    test(`a note against a folder of its name (${inVault} in the vault) settled as ${keep} loses only what was not chosen`, async () => {
      const root = await vault({ "Home.md": "home\n" });
      const { head } = await ok(
        root,
        call(hello, { device: "phone", name: "Phone" })
      );
      assert.ok(head !== null);
      await ok(
        root,
        call(create, { content: "in the vault\n", path: inVault })
      );
      const landing = await ok(root, pushed(head, pushedAs, "op-92000001"));
      assert.equal(landing.status, "conflict");
      const listed = await ok(root, call(conflicts, {}));
      const [waiting] = listed.conflicts;
      const path = waiting?.paths[0];
      assert.ok(waiting !== undefined && path !== undefined);
      const settled = await ok(
        root,
        call(resolve, {
          choices: [{ keep, path }],
          conflict: waiting.conflict,
        })
      );
      const beside = `X (conflict ${waiting.conflict}).md`;
      const wanted = kept[keep];
      assert.deepEqual(
        await Effect.runPromise(pathsAt(root, settled.commit)),
        wanted === undefined ? ["Home.md", stays] : ["Home.md", beside, stays]
      );
      assert.deepEqual(settled.paths, [wanted === undefined ? "X.md" : beside]);
      if (wanted !== undefined) {
        assert.equal(await textAt(root, settled.commit, beside), wanted);
      }
    });
  }
}

const LANDED: readonly {
  readonly hears: readonly string[];
  readonly who: string;
  readonly write: (head: string) => Effect.Effect<unknown, unknown, IIIWorker>;
}[] = [
  {
    hears: ["laptop", "phone"],
    who: "an agent's",
    write: () => call(create, { content: "new\n", path: "Locked/new" }),
  },
  {
    hears: ["laptop"],
    who: "the phone's",
    write: (head) => pushed(head, "Locked/new.md", "op-93000001"),
  },
];

for (const { hears, who, write } of LANDED) {
  test(`${who} write that is made though the folder could not follow is told to ${hears.join(" and ")}`, async ({
    onTestFinished,
  }) => {
    const root = await vault({ "Home.md": "home\n", "Locked/a.md": "a\n" });
    await ok(root, call(hello, { device: "laptop", name: "Laptop" }));
    const { head } = await ok(
      root,
      call(hello, { device: "phone", name: "Phone" })
    );
    assert.ok(head !== null);
    const locked = nodePath.join(root, "Locked");
    await chmod(locked, 0o555);
    onTestFinished(async () => {
      await chmod(locked, 0o755);
    });
    const failure = await ok(
      root,
      Effect.gen(function* writeAndWait() {
        const failed = yield* Effect.flip(write(head));
        // The hints go out in the background; wait for them while the worker still runs.
        yield* waitFor("the hints", () => hinted.length >= hears.length, {
          seen: () => hinted,
        });
        return failed;
      })
    );
    assert.ok(failure instanceof FolderUnavailable, JSON.stringify(failure));
    const now = gitIn(root, "rev-parse", "main");
    assert.equal(failure.landed, now);
    assert.deepEqual(
      new Set(hinted.map((hint) => `${hint.device} ${hint.head}`)),
      new Set(hears.map((device) => `${device} ${now}`))
    );
  });
}
