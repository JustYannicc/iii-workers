import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";
import type { FunctionSpec, IIIWorker } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { blobId, utf8 } from "../plugin/src/bytes.ts";
import { createSync } from "../plugin/src/sync.ts";
import { emptyState } from "../plugin/src/types.ts";
import type { LocalVault, Remote, SyncState } from "../plugin/src/types.ts";
import {
  conflicts,
  fetch,
  hello,
  history,
  pull,
  push,
  resolve,
  status,
} from "../src/contracts.ts";
import { settings } from "../src/settings.ts";
import { all } from "./vault-fixture.ts";

// The plugin's sync core against the real worker on a test engine, with a throwaway repository
// per test and devices whose files live in memory: no real vault, no real device.
const made: string[] = [];
process.once("exit", () => {
  for (const dir of made) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const serverVault = async () => {
  const root = await mkdtemp(nodePath.join(tmpdir(), "obsidian-plugin-"));
  made.push(root);
  return root;
};

const onEngine = async <A, E>(
  root: string,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const worker = serve(...all).pipe(
    Layer.provide(
      settings.of({
        agentName: "Agent",
        dailyFolder: "",
        dailyFormat: "YYYY-MM-DD",
        excluded: [],
        folder: root,
        maxFileBytes: 1_000_000,
        searchLimit: 20,
        timeZone: "UTC",
      })
    ),
    Layer.provideMerge(testLayer({ name: manifest.name }))
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
  if (result._tag === "Failure") {
    throw new Error(JSON.stringify(result.failure));
  }
  return result.success;
};

/** The vault's sync functions as the plugin calls them, served by the real worker. */
const remoteOf = (root: string, calls: string[] = []): Remote => {
  const through =
    <I, O, E>(spec: FunctionSpec<I, O, E>) =>
    async (input: I) => {
      calls.push(spec.id);
      return await onEngine(root, call(spec, input));
    };
  return {
    changes: through(pull),
    conflicts: async () => await through(conflicts)({}),
    hello: through(hello),
    push: through(push),
    read: through(fetch),
    status: through(status),
  };
};

/** A device's vault in memory, with Obsidian's trash beside it. */
const memoryVault = (files: Record<string, string> = {}) => {
  const disk = new Map<string, Uint8Array>(
    Object.entries(files).map(([path, text]) => [path, utf8(text)])
  );
  const trash = new Map<string, Uint8Array>();
  const vault: LocalVault = {
    list: () => [...disk.keys()],
    read: async (path) => await Promise.resolve(disk.get(path)),
    trash: async (path) => {
      const bytes = disk.get(path);
      if (bytes !== undefined) {
        trash.set(path, bytes);
        disk.delete(path);
      }
      await Promise.resolve();
    },
    write: async (path, bytes, expected) => {
      const current = disk.get(path);
      const now = current === undefined ? undefined : await blobId(current);
      if (now !== expected) {
        return false;
      }
      disk.set(path, bytes);
      return true;
    },
  };
  const text = (path: string) => {
    const bytes = disk.get(path);
    return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
  };
  return { disk, text, trash, vault };
};

/** Where a device keeps its state between runs; shared to stand for the same device restarting. */
const memoryStore = () => {
  let saved: SyncState = emptyState;
  return {
    load: async () => await Promise.resolve(saved),
    save: async (state: SyncState) => {
      saved = state;
      await Promise.resolve();
    },
  };
};

const device = (
  root: string,
  id: string,
  vault: LocalVault,
  remote = remoteOf(root),
  store = memoryStore()
) =>
  createSync({
    device: { id, name: id },
    maxFileBytes: 1_000_000,
    // Fresh every time, as the plugin's are: a restarted device never reuses an id.
    operation: () => `${id}-${randomUUID()}`,
    remote,
    store,
    vault,
  });

test("a laptop's existing vault reaches an empty engine, and a phone with nothing gets all of it", async () => {
  const root = await serverVault();
  const laptop = memoryVault({
    "Home.md": "# Home\nSee [[Plan]].\n",
    "Projects/Plan.md": "The plan.\n",
  });
  const first = await device(root, "laptop", laptop.vault).run();
  assert.equal(first.pushed, 2);
  assert.equal(
    await readFile(nodePath.join(root, "Projects/Plan.md"), "utf-8"),
    "The plan.\n"
  );
  const phone = memoryVault();
  const second = await device(root, "phone", phone.vault).run();
  assert.equal(second.pulled, 2);
  assert.equal(phone.text("Home.md"), "# Home\nSee [[Plan]].\n");
  const vault = await onEngine(
    root,
    call(hello, { device: "checker", name: "checker" })
  );
  assert.equal(second.head, vault.head);
});

test("edits on two devices to different lines of one note merge, and both devices end with the merge", async () => {
  const root = await serverVault();
  const laptop = memoryVault({ "Note.md": "a\nb\nc\nd\ne\n" });
  const laptopSync = device(root, "laptop", laptop.vault);
  await laptopSync.run();
  const phone = memoryVault();
  const phoneSync = device(root, "phone", phone.vault);
  await phoneSync.run();
  laptop.disk.set("Note.md", utf8("A\nb\nc\nd\ne\n"));
  phone.disk.set("Note.md", utf8("a\nb\nc\nd\nE\n"));
  await laptopSync.run();
  await phoneSync.run();
  await laptopSync.run();
  assert.equal(phone.text("Note.md"), "A\nb\nc\nd\nE\n");
  assert.equal(laptop.text("Note.md"), "A\nb\nc\nd\nE\n");
  assert.equal(
    await readFile(nodePath.join(root, "Note.md"), "utf-8"),
    "A\nb\nc\nd\nE\n"
  );
});

test("the same line changed on two devices waits as a conflict, kept on the device until it is resolved", async () => {
  const root = await serverVault();
  const laptop = memoryVault({ "Note.md": "one\ntwo\n" });
  const laptopSync = device(root, "laptop", laptop.vault);
  await laptopSync.run();
  const phone = memoryVault();
  const phoneSync = device(root, "phone", phone.vault);
  await phoneSync.run();
  laptop.disk.set("Note.md", utf8("one from the laptop\ntwo\n"));
  phone.disk.set("Note.md", utf8("one from the phone\ntwo\n"));
  await laptopSync.run();
  const clash = await phoneSync.run();
  assert.equal(clash.conflicts.length, 1);
  assert.equal(phone.text("Note.md"), "one from the phone\ntwo\n");
  // A second run neither pushes the frozen note again nor takes the vault's version over it.
  const again = await phoneSync.run();
  assert.deepEqual([again.pushed, again.conflicts.length], [0, 0]);
  assert.equal(phone.text("Note.md"), "one from the phone\ntwo\n");
  const [conflict] = clash.conflicts;
  await onEngine(
    root,
    call(resolve, {
      choices: [{ keep: "write", path: "Note.md" }],
      conflict: conflict ?? "",
    })
  );
  await phoneSync.run();
  await laptopSync.run();
  assert.equal(phone.text("Note.md"), "one from the phone\ntwo\n");
  assert.equal(laptop.text("Note.md"), "one from the phone\ntwo\n");
  assert.deepEqual(phoneSync.state().frozen, {});
});

test("a note deleted on one device goes to Obsidian's trash on the other, never gone", async () => {
  const root = await serverVault();
  const laptop = memoryVault({ "Keep.md": "keep\n", "Old.md": "old\n" });
  const laptopSync = device(root, "laptop", laptop.vault);
  await laptopSync.run();
  const phone = memoryVault();
  const phoneSync = device(root, "phone", phone.vault);
  await phoneSync.run();
  laptop.disk.delete("Old.md");
  await laptopSync.run();
  await phoneSync.run();
  assert.equal(phone.text("Old.md"), undefined);
  assert.equal(new TextDecoder().decode(phone.trash.get("Old.md")), "old\n");
  const left = await readdir(root);
  assert.deepEqual(
    left.filter((name) => !name.startsWith(".")),
    ["Keep.md"]
  );
});

test("a push whose answer was lost is settled from the vault's record, never pushed twice", async () => {
  const root = await serverVault();
  const laptop = memoryVault({ "Home.md": "home\n" });
  const real = remoteOf(root);
  const store = memoryStore();
  const laptopSync = device(root, "laptop", laptop.vault, real, store);
  await laptopSync.run();
  laptop.disk.set("Home.md", utf8("home, edited\n"));
  // The push lands, and its answer is lost on the way back.
  const losing: Remote = {
    ...real,
    push: async (input) => {
      await real.push(input);
      throw new Error("connection lost");
    },
  };
  const lost = device(root, "laptop", laptop.vault, losing, store);
  await assert.rejects(lost.run());
  const before = await onEngine(root, call(history, { limit: 1000 }));
  const calls: string[] = [];
  const resumed = createSync({
    device: { id: "laptop", name: "laptop" },
    maxFileBytes: 1_000_000,
    operation: () => "laptop-op-after",
    remote: remoteOf(root, calls),
    store,
    vault: laptop.vault,
  });
  const report = await resumed.run();
  assert.equal(report.pushed, 0);
  assert.ok(calls.includes("obsidian::sync::status"));
  assert.equal(calls.includes("obsidian::sync::push"), false);
  const after = await onEngine(root, call(history, { limit: 1000 }));
  assert.equal(after.entries.length, before.entries.length);
  assert.equal(
    await readFile(nodePath.join(root, "Home.md"), "utf-8"),
    "home, edited\n"
  );
});

test("a file that is not text travels whole, in its own bytes", async () => {
  const root = await serverVault();
  const laptop = memoryVault();
  const image = Uint8Array.from({ length: 300 }, (_, index) => index % 256);
  laptop.disk.set("photo.png", image);
  await device(root, "laptop", laptop.vault).run();
  const phone = memoryVault();
  await device(root, "phone", phone.vault).run();
  assert.deepEqual(phone.disk.get("photo.png"), image);
  assert.deepEqual(
    new Uint8Array(await readFile(nodePath.join(root, "photo.png"))),
    image
  );
});

test("a note new on two devices with different text meets as a conflict, never an overwrite", async () => {
  const root = await serverVault();
  await writeFile(nodePath.join(root, "Shared.md"), "from the engine\n");
  const laptop = memoryVault({ "Shared.md": "from the laptop\n" });
  const report = await device(root, "laptop", laptop.vault).run();
  assert.equal(report.conflicts.length, 1);
  assert.equal(laptop.text("Shared.md"), "from the laptop\n");
  assert.equal(
    await readFile(nodePath.join(root, "Shared.md"), "utf-8"),
    "from the engine\n"
  );
});
