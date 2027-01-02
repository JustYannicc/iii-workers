import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";
import type { FunctionSpec, IIIWorker } from "iii-effect";
import { afterAll, test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { blobId, utf8 } from "../plugin/src/bytes.ts";
import { decodeSaved, savedOrFresh, stateUnder } from "../plugin/src/saved.ts";
import { byIdentity } from "../plugin/src/spelling.ts";
import { createSync } from "../plugin/src/sync.ts";
import {
  decodeNoFolder,
  MAX_PUSH_FILE,
  PUSH_WIRE_BYTES,
} from "../plugin/src/transfer.ts";
import { emptyState } from "../plugin/src/types.ts";
import type {
  LocalVault,
  Remote,
  StateStore,
  SyncState,
} from "../plugin/src/types.ts";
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
import { emptyBin } from "../src/erase.ts";
import { settings } from "../src/settings.ts";
import { all } from "./vault-fixture.ts";
import { holding } from "./vault-run.ts";

// The plugin's sync core against the real worker on a test engine, with a throwaway repository
// per test and devices whose files live in memory: no real vault, no real device.
const made: string[] = [];
afterAll(() => {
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
        agentsFolder: "",
        binDays: 30,
        dailyFolder: "",
        dailyFormat: "YYYY-MM-DD",
        excluded: [],
        folder: root,
        format: "plain",
        personName: "me",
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
    // As a device sees it: the typed failure as JSON in the message, as iii-effect sends it.
    throw new Error(
      JSON.stringify({ failure: result.failure, "iii-effect": 1 })
    );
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
/**
 * A device's vault in memory, with Obsidian's trash beside it. `edits` run just before the next
 * write or trash, standing for the person typing while a download runs.
 */
const memoryVault = (files: Record<string, string> = {}) => {
  const disk = new Map<string, Uint8Array>(
    Object.entries(files).map(([path, text]) => [path, utf8(text)])
  );
  const trash = new Map<string, Uint8Array>();
  const edits: (() => void)[] = [];
  const typing = () => {
    for (const edit of edits.splice(0)) {
      edit();
    }
  };
  const matches = async (path: string, expected: string | undefined) => {
    const current = disk.get(path);
    return (
      (current === undefined ? undefined : await blobId(current)) === expected
    );
  };
  const vault: LocalVault = {
    list: () => [...disk.keys()],
    read: async (path) => await Promise.resolve(disk.get(path)),
    trash: async (path, expected) => {
      typing();
      const bytes = disk.get(path);
      if (bytes === undefined || !(await matches(path, expected))) {
        return false;
      }
      trash.set(path, bytes);
      disk.delete(path);
      return true;
    },
    write: async (path, bytes, expected) => {
      typing();
      if (!(await matches(path, expected))) {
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
  return { disk, edits, text, trash, vault };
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

/**
 * A device that closes right after its next write or trash: the act is made on its files, and the
 * next save of its state fails, as when Obsidian quits in between.
 */
const closesAfterAct = (vault: LocalVault, store: StateStore) => {
  let acted = false;
  const act = async (making: Promise<boolean>) => {
    const result = await making;
    acted = true;
    return result;
  };
  const closing: LocalVault = {
    ...vault,
    trash: async (path, expected) => await act(vault.trash(path, expected)),
    write: async (path, bytes, expected) =>
      await act(vault.write(path, bytes, expected)),
  };
  const saving: StateStore = {
    load: store.load,
    save: async (state) => {
      if (acted) {
        acted = false;
        throw new Error("Obsidian closed");
      }
      await store.save(state);
    },
  };
  return { store: saving, vault: closing };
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
  assert.ok(calls.includes("markdown-notes::sync::status"));
  assert.equal(calls.includes("markdown-notes::sync::push"), false);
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

// What a fresh read of the first version found, each held here.

const twoSynced = async (files: Record<string, string>) => {
  const root = await serverVault();
  const laptop = memoryVault(files);
  const laptopSync = device(root, "laptop", laptop.vault);
  await laptopSync.run();
  const phone = memoryVault();
  const phoneSync = device(root, "phone", phone.vault);
  await phoneSync.run();
  return { laptop, laptopSync, phone, phoneSync, root };
};

const onDisk = async (root: string, path: string) =>
  await readFile(nodePath.join(root, path), "utf-8");

test("typing after a merged push keeps the other device's change: the push's own commit is the base", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "Note.md": "a\nb\nc\nd\ne\nf\ng\n",
  });
  phone.disk.set("Note.md", utf8("A\nb\nc\nd\ne\nf\ng\n"));
  await phoneSync.run();
  laptop.disk.set("Note.md", utf8("a\nb\nc\nd\ne\nf\nG\n"));
  // The person types in the moment between the laptop's push and the merged text arriving.
  laptop.edits.push(() => {
    laptop.disk.set("Note.md", utf8("a\nb\nc\nD\ne\nf\nG\n"));
  });
  await laptopSync.run();
  await laptopSync.run();
  await laptopSync.run();
  assert.equal(await onDisk(root, "Note.md"), "A\nb\nc\nD\ne\nf\nG\n");
  assert.equal(laptop.text("Note.md"), "A\nb\nc\nD\ne\nf\nG\n");
});

test("an edit made while a note waits as a conflict is pushed on top of the resolution, never replaced", async () => {
  const lines = "one\ntwo\nthree\nfour\nfive\nsix\nseven\n";
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "Note.md": lines,
  });
  laptop.disk.set("Note.md", utf8(lines.replace("one", "one from the laptop")));
  phone.disk.set("Note.md", utf8(lines.replace("one", "one from the phone")));
  await laptopSync.run();
  const clash = await phoneSync.run();
  phone.disk.set(
    "Note.md",
    utf8(
      lines
        .replace("one", "one from the phone")
        .replace("seven", "seven, added while waiting")
    )
  );
  await onEngine(
    root,
    call(resolve, {
      choices: [{ keep: "vault", path: "Note.md" }],
      conflict: clash.conflicts[0] ?? "",
    })
  );
  await phoneSync.run();
  const merged = lines
    .replace("one", "one from the laptop")
    .replace("seven", "seven, added while waiting");
  assert.equal(await onDisk(root, "Note.md"), merged);
  await phoneSync.run();
  assert.equal(phone.text("Note.md"), merged);
});

test("a note deleted elsewhere but edited here is kept here, never trashed", async () => {
  const { laptop, laptopSync, phone, phoneSync } = await twoSynced({
    "Old.md": "old\n",
  });
  laptop.disk.delete("Old.md");
  await laptopSync.run();
  phone.disk.set("Old.md", utf8("old, still wanted\n"));
  await phoneSync.run();
  assert.equal(phone.text("Old.md"), "old, still wanted\n");
  assert.equal(phone.trash.size, 0);
});

test("a change passed over for an edit that was then undone still arrives", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "Note.md": "first\n",
  });
  laptop.disk.set("Note.md", utf8("second\n"));
  await laptopSync.run();
  // The phone's file changes while the download runs, then the person undoes it before the push.
  phone.edits.push(() => {
    phone.disk.set("Note.md", utf8("typed\n"));
  });
  const realList = phone.vault.list;
  let undone = false;
  const undoing = {
    ...phone.vault,
    // The first time the files are listed after the typing (the push's scan), it is undone.
    list: () => {
      if (phone.edits.length === 0 && !undone) {
        undone = true;
        phone.disk.set("Note.md", utf8("first\n"));
      }
      return realList();
    },
  };
  const store = memoryStore();
  await store.save(phoneSync.state());
  await device(root, "phone", undoing, remoteOf(root), store).run();
  assert.equal(phone.text("Note.md"), "first\n");
  await device(root, "phone", phone.vault, remoteOf(root), store).run();
  assert.equal(phone.text("Note.md"), "second\n");
});

test("text travels byte for byte: a byte order mark is kept, and a note that is not UTF-8 goes as bytes", async () => {
  const root = await serverVault();
  const laptop = memoryVault();
  const marked = utf8("\uFEFF# Marked\n");
  const broken = Uint8Array.from([0x23, 0x20, 0xff, 0xfe, 0x0a]);
  laptop.disk.set("Marked.md", marked);
  laptop.disk.set("Broken.md", broken);
  await device(root, "laptop", laptop.vault).run();
  const phone = memoryVault();
  await device(root, "phone", phone.vault).run();
  assert.deepEqual(phone.disk.get("Marked.md"), marked);
  assert.deepEqual(phone.disk.get("Broken.md"), broken);
  assert.deepEqual(
    new Uint8Array(await readFile(nodePath.join(root, "Marked.md"))),
    marked
  );
});

test("a file too large for one push stays on the device and is named, and the rest still syncs", async () => {
  const root = await serverVault();
  const laptop = memoryVault({ "Small.md": "small\n" });
  laptop.disk.set("Huge.bin", new Uint8Array(MAX_PUSH_FILE + 1));
  const report = await createSync({
    device: { id: "laptop", name: "laptop" },
    maxFileBytes: 1_000_000_000,
    operation: () => `laptop-${randomUUID()}`,
    remote: remoteOf(root),
    store: memoryStore(),
    vault: laptop.vault,
  }).run();
  assert.deepEqual(report.skipped, ["Huge.bin"]);
  assert.equal(await onDisk(root, "Small.md"), "small\n");
});

test("a push recorded but never answered is sent again under the same id, and lands once", async () => {
  const root = await serverVault();
  const laptop = memoryVault({ "Home.md": "home\n" });
  const store = memoryStore();
  const real = remoteOf(root);
  await device(root, "laptop", laptop.vault, real, store).run();
  laptop.disk.set("Home.md", utf8("home, edited\n"));
  const sent: string[] = [];
  const failing: Remote = {
    ...real,
    push: async (input) => {
      sent.push(input.operation);
      // The connection drops before the call leaves the device.
      await Promise.resolve();
      throw new Error("never reached the engine");
    },
  };
  await assert.rejects(
    device(root, "laptop", laptop.vault, failing, store).run()
  );
  const retried: Remote = {
    ...real,
    push: async (input) => {
      sent.push(input.operation);
      return await real.push(input);
    },
  };
  const report = await device(
    root,
    "laptop",
    laptop.vault,
    retried,
    store
  ).run();
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
  assert.equal(report.pushed, 0);
  assert.equal(await onDisk(root, "Home.md"), "home, edited\n");
});

test("a conflict on a path the vault spells differently still holds the device's file", async () => {
  const root = await serverVault();
  await device(
    root,
    "laptop",
    memoryVault({ "Note.md": "the vault's\n" }).vault
  ).run();
  const phone = memoryVault({ "note.md": "the phone's\n" });
  const phoneSync = device(root, "phone", phone.vault);
  const report = await phoneSync.run();
  assert.equal(report.conflicts.length, 1);
  assert.deepEqual(Object.keys(phoneSync.state().frozen), ["note.md"]);
  const again = await phoneSync.run();
  assert.equal(again.conflicts.length, 0);
});

test("a push the vault merges to no change still brings the rest of the vault's change to the note", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "Note.md": "a\nb\nc\nd\ne\nf\ng\n",
  });
  laptop.disk.set("Note.md", utf8("A\nb\nc\nd\ne\nf\nG\n"));
  await laptopSync.run();
  // The phone makes the same change to the first line on its own: merged, the vault is unchanged.
  phone.disk.set("Note.md", utf8("A\nb\nc\nd\ne\nf\ng\n"));
  phone.edits.push(() => {
    phone.disk.set("Note.md", utf8("A\nb\nc\nd\ne\nf\ng\n"));
  });
  await phoneSync.run();
  await phoneSync.run();
  assert.equal(phone.text("Note.md"), "A\nb\nc\nd\ne\nf\nG\n");
  assert.equal(await onDisk(root, "Note.md"), "A\nb\nc\nd\ne\nf\nG\n");
});

test("a deletion passed over, then undone in the vault while the device undoes its edit, trashes nothing", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "Old.md": "old\n",
    "Other.md": "other\n",
  });
  laptop.disk.delete("Old.md");
  laptop.disk.set("Other.md", utf8("other, changed\n"));
  await laptopSync.run();
  phone.disk.set("Old.md", utf8("old, edited here\n"));
  // The pull stops on a failed download after passing over the deletion; nothing advances.
  const store = memoryStore();
  await store.save(phoneSync.state());
  const real = remoteOf(root);
  const failing: Remote = {
    ...real,
    read: async () => {
      await Promise.resolve();
      throw new Error("connection lost");
    },
  };
  await assert.rejects(
    device(root, "phone", phone.vault, failing, store).run()
  );
  // The note comes back in the vault, and the phone's edit is undone.
  laptop.disk.set("Old.md", utf8("old\n"));
  await laptopSync.run();
  phone.disk.set("Old.md", utf8("old\n"));
  await device(root, "phone", phone.vault, real, store).run();
  assert.equal(phone.text("Old.md"), "old\n");
  assert.equal(phone.trash.size, 0);
  assert.equal(phone.text("Other.md"), "other, changed\n");
});

test("a resolved conflict on a path the vault spells differently is read by the vault's spelling", async () => {
  const root = await serverVault();
  await device(
    root,
    "laptop",
    memoryVault({ "Note.md": "the vault's\n" }).vault
  ).run();
  const phone = memoryVault({ "note.md": "the phone's\n" });
  const phoneSync = device(root, "phone", phone.vault);
  const clash = await phoneSync.run();
  await onEngine(
    root,
    call(resolve, {
      choices: [{ keep: "vault", path: "Note.md" }],
      conflict: clash.conflicts[0] ?? "",
    })
  );
  await phoneSync.run();
  assert.equal(phone.text("note.md"), "the vault's\n");
  assert.deepEqual(phoneSync.state().frozen, {});
});

test("text that JSON would make larger than base64 goes as base64, and arrives byte for byte", async () => {
  const root = await serverVault();
  const tabs = utf8("\t".repeat(30_000));
  const laptop = memoryVault();
  laptop.disk.set("Tabs.md", tabs);
  const real = remoteOf(root);
  const encodings: (string | undefined)[] = [];
  const watching: Remote = {
    ...real,
    push: async (input) => {
      encodings.push(...input.edits.map((edit) => edit.encoding));
      return await real.push(input);
    },
  };
  await device(root, "laptop", laptop.vault, watching).run();
  assert.deepEqual(encodings, ["base64"]);
  const phone = memoryVault();
  await device(root, "phone", phone.vault).run();
  assert.deepEqual(phone.disk.get("Tabs.md"), tabs);
});

test("a note renamed here only in case stays one note: nothing is deleted, and edits still reach it", async () => {
  const { laptop, laptopSync, phone, phoneSync } = await twoSynced({
    "note.md": "the note\n",
  });
  laptop.disk.delete("note.md");
  laptop.disk.set("Note.md", utf8("the note\n"));
  await laptopSync.run();
  await phoneSync.run();
  assert.equal(phone.text("note.md"), "the note\n");
  assert.equal(phone.trash.size, 0);
  assert.equal(laptop.text("Note.md"), "the note\n");
  assert.equal(laptop.trash.size, 0);
  laptop.disk.set("Note.md", utf8("the note, edited\n"));
  await laptopSync.run();
  await phoneSync.run();
  assert.equal(phone.text("note.md"), "the note, edited\n");
  assert.deepEqual([...laptop.disk.keys()], ["Note.md"]);
  assert.deepEqual([...phone.disk.keys()], ["note.md"]);
});

test("two files here that differ only in case are left alone by a pull, and the change arrives once one goes", async () => {
  const { laptop, laptopSync, phone, phoneSync } = await twoSynced({
    "a.md": "one\n",
  });
  phone.disk.set("A.md", utf8("other\n"));
  laptop.disk.set("a.md", utf8("two\n"));
  await laptopSync.run();
  const report = await phoneSync.run();
  assert.equal(phone.text("a.md"), "one\n");
  assert.equal(phone.text("A.md"), "other\n");
  assert.deepEqual(report.skipped.toSorted(), ["A.md", "a.md"]);
  phone.disk.delete("A.md");
  await phoneSync.run();
  assert.equal(phone.text("a.md"), "two\n");
});

test("a pull cut short after a deletion leaves no note missing when the vault brings it back", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "A.md": "a\n",
    "B.md": "b\n",
  });
  laptop.disk.delete("A.md");
  laptop.disk.set("B.md", utf8("b, changed\n"));
  await laptopSync.run();
  const store = memoryStore();
  await store.save(phoneSync.state());
  const real = remoteOf(root);
  const failing: Remote = {
    ...real,
    read: async () => {
      await Promise.resolve();
      throw new Error("connection lost");
    },
  };
  await assert.rejects(
    device(root, "phone", phone.vault, failing, store).run()
  );
  assert.equal(phone.text("A.md"), undefined);
  laptop.disk.set("A.md", utf8("a\n"));
  await laptopSync.run();
  await device(root, "phone", phone.vault, real, store).run();
  assert.equal(phone.text("A.md"), "a\n");
  assert.equal(phone.text("B.md"), "b, changed\n");
});

const bigDevice = (
  root: string,
  vault: LocalVault,
  remote: Remote,
  store = memoryStore()
) =>
  createSync({
    device: { id: "laptop", name: "laptop" },
    // More than the vault takes (1 MB in these tests): the vault refuses what the device sends.
    maxFileBytes: 2_000_000,
    operation: () => `laptop-${randomUUID()}`,
    remote,
    store,
    vault,
  });

test("a file the vault refuses for good waits here, named, while the rest syncs, and goes once it changes", async () => {
  const root = await serverVault();
  const laptop = memoryVault({ "One.md": "one\n", "Two.md": "two\n" });
  laptop.disk.set("Big.bin", new Uint8Array(1_500_000));
  const real = remoteOf(root);
  const pushed: string[][] = [];
  const counting: Remote = {
    ...real,
    push: async (input) => {
      pushed.push(input.edits.map(({ path }) => path));
      return await real.push(input);
    },
  };
  const store = memoryStore();
  const first = await bigDevice(root, laptop.vault, counting, store).run();
  assert.deepEqual(first.skipped, ["Big.bin"]);
  assert.equal(await onDisk(root, "One.md"), "one\n");
  assert.equal(await onDisk(root, "Two.md"), "two\n");
  pushed.length = 0;
  const again = await bigDevice(root, laptop.vault, counting, store).run();
  assert.deepEqual(again.skipped, ["Big.bin"]);
  assert.deepEqual(pushed, []);
  laptop.disk.set("Big.bin", Uint8Array.from([1, 2, 3]));
  const changed = await bigDevice(root, laptop.vault, counting, store).run();
  assert.deepEqual(changed.skipped, []);
  assert.deepEqual(pushed, [["Big.bin"]]);
});

test("a lost push the vault then refuses for good is not sent forever: the rest lands", async () => {
  const root = await serverVault();
  const laptop = memoryVault({ "One.md": "one\n" });
  laptop.disk.set("Big.bin", new Uint8Array(1_500_000));
  const real = remoteOf(root);
  const store = memoryStore();
  const dropping: Remote = {
    ...real,
    push: async () => {
      await Promise.resolve();
      throw new Error("never reached the engine");
    },
  };
  await assert.rejects(bigDevice(root, laptop.vault, dropping, store).run());
  const report = await bigDevice(root, laptop.vault, real, store).run();
  assert.deepEqual(report.skipped, ["Big.bin"]);
  assert.equal(await onDisk(root, "One.md"), "one\n");
  const next = await bigDevice(root, laptop.vault, real, store).run();
  assert.deepEqual(next.skipped, ["Big.bin"]);
});

test("a file that grows past the limit between the scan and the push is named, not silently left out", async () => {
  const root = await serverVault();
  const laptop = memoryVault({ "Grow.md": "small\n", "Other.md": "other\n" });
  let reads = 0;
  const growing: LocalVault = {
    ...laptop.vault,
    read: async (path) => {
      if (path === "Grow.md") {
        reads += 1;
        if (reads === 2) {
          laptop.disk.set("Grow.md", new Uint8Array(5000));
        }
      }
      return await laptop.vault.read(path);
    },
  };
  const report = await createSync({
    device: { id: "laptop", name: "laptop" },
    maxFileBytes: 1000,
    operation: () => `laptop-${randomUUID()}`,
    remote: remoteOf(root),
    store: memoryStore(),
    vault: growing,
  }).run();
  assert.deepEqual(report.skipped, ["Grow.md"]);
  assert.equal(await onDisk(root, "Other.md"), "other\n");
});

test("a note renamed only in case after a push whose answer was lost stays one note, and none is deleted", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "note.md": "the note\n",
  });
  laptop.disk.set("note.md", utf8("the note, edited\n"));
  const store = memoryStore();
  await store.save(laptopSync.state());
  const real = remoteOf(root);
  const answerLost: Remote = {
    ...real,
    push: async (input) => {
      await real.push(input);
      throw new Error("the answer never came back");
    },
  };
  await assert.rejects(
    device(root, "laptop", laptop.vault, answerLost, store).run()
  );
  laptop.disk.delete("note.md");
  laptop.disk.set("Note.md", utf8("the note, edited\n"));
  await device(root, "laptop", laptop.vault, real, store).run();
  await device(root, "laptop", laptop.vault, real, store).run();
  await phoneSync.run();
  assert.deepEqual([...laptop.disk.keys()], ["Note.md"]);
  assert.equal(laptop.text("Note.md"), "the note, edited\n");
  assert.equal(laptop.trash.size, 0);
  assert.equal(phone.text("note.md"), "the note, edited\n");
  assert.equal(phone.trash.size, 0);
});

test("a run cut short right after a note went to the trash never pushes that as a delete", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "A.md": "a\n",
    "B.md": "b\n",
  });
  laptop.disk.delete("A.md");
  await laptopSync.run();
  const store = memoryStore();
  await store.save(phoneSync.state());
  const closing = closesAfterAct(phone.vault, store);
  await assert.rejects(
    device(root, "phone", closing.vault, remoteOf(root), closing.store).run()
  );
  laptop.disk.set("A.md", utf8("a\n"));
  await laptopSync.run();
  await device(root, "phone", phone.vault, remoteOf(root), store).run();
  assert.equal(await onDisk(root, "A.md"), "a\n");
  assert.equal(phone.text("A.md"), "a\n");
});

test("data saved before refusals and writes were kept still reads, with nothing refused or in flight", () => {
  const found = decodeSaved({
    settings: { url: "wss://engine.example.com/" },
    states: {
      "wss://engine.example.com/ laptop": {
        files: {},
        frozen: {},
        head: null,
        pending: null,
        recheck: [],
      },
    },
  });
  assert.equal(found._tag, "Some");
  const saved = savedOrFresh(found);
  assert.deepEqual(
    saved.states["wss://engine.example.com/ laptop"]?.refused,
    {}
  );
  assert.deepEqual(
    saved.states["wss://engine.example.com/ laptop"]?.applying,
    {}
  );
  assert.equal(saved.settings.url, "wss://engine.example.com/");
});

test("a note deleted and made again in another spelling elsewhere arrives, and nothing goes to the trash", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "note.md": "the note\n",
  });
  laptop.disk.delete("note.md");
  await laptopSync.run();
  laptop.disk.set("Note.md", utf8("the note, again\n"));
  await laptopSync.run();
  assert.equal(await onDisk(root, "Note.md"), "the note, again\n");
  await phoneSync.run();
  await phoneSync.run();
  assert.equal(phone.text("note.md"), "the note, again\n");
  assert.equal(phone.trash.size, 0);
});

test("a pull cut short between spellings ends with one file and one baseline", async () => {
  const root = await serverVault();
  const laptop = memoryVault({ "a.md": "a\n", "b.md": "b\n" });
  const laptopSync = device(root, "laptop", laptop.vault);
  await laptopSync.run();
  const phone = memoryVault({ "A.md": "a\n" });
  const store = memoryStore();
  await device(root, "phone", phone.vault, remoteOf(root), store).run();
  laptop.disk.delete("a.md");
  laptop.disk.set("b.md", utf8("b, changed\n"));
  await laptopSync.run();
  const real = remoteOf(root);
  const failing: Remote = {
    ...real,
    read: async () => {
      await Promise.resolve();
      throw new Error("connection lost");
    },
  };
  await assert.rejects(
    device(root, "phone", phone.vault, failing, store).run()
  );
  laptop.disk.set("a.md", utf8("a, changed\n"));
  await laptopSync.run();
  const phoneSync = device(root, "phone", phone.vault, real, store);
  const report = await phoneSync.run();
  assert.deepEqual(report.skipped, []);
  assert.deepEqual([...phone.disk.keys()].toSorted(), ["a.md", "b.md"]);
  assert.equal(phone.text("a.md"), "a, changed\n");
  assert.deepEqual(Object.keys(phoneSync.state().files).toSorted(), [
    "a.md",
    "b.md",
  ]);
});

test("a resolved conflict is not taken while two files here share its name", async () => {
  const root = await serverVault();
  await device(
    root,
    "laptop",
    memoryVault({ "Note.md": "the vault's\n" }).vault
  ).run();
  const phone = memoryVault({ "note.md": "the phone's\n" });
  const phoneSync = device(root, "phone", phone.vault);
  const clash = await phoneSync.run();
  phone.disk.set("NOTE.md", utf8("another\n"));
  await onEngine(
    root,
    call(resolve, {
      choices: [{ keep: "vault", path: "Note.md" }],
      conflict: clash.conflicts[0] ?? "",
    })
  );
  await phoneSync.run();
  assert.equal(phone.text("note.md"), "the phone's\n");
  assert.equal(phone.text("NOTE.md"), "another\n");
  phone.disk.delete("NOTE.md");
  await phoneSync.run();
  assert.equal(phone.text("note.md"), "the vault's\n");
});

test("a lost push is not sent again while two files here share a name it carries", async () => {
  const root = await serverVault();
  const laptop = memoryVault({ "Home.md": "home\n" });
  const store = memoryStore();
  const real = remoteOf(root);
  await device(root, "laptop", laptop.vault, real, store).run();
  laptop.disk.set("Home.md", utf8("home, edited\n"));
  const dropping: Remote = {
    ...real,
    push: async () => {
      await Promise.resolve();
      throw new Error("never reached the engine");
    },
  };
  await assert.rejects(
    device(root, "laptop", laptop.vault, dropping, store).run()
  );
  laptop.disk.set("HOME.md", utf8("another\n"));
  const report = await device(root, "laptop", laptop.vault, real, store).run();
  assert.equal(await onDisk(root, "Home.md"), "home\n");
  assert.deepEqual(report.skipped.toSorted(), ["HOME.md", "Home.md"]);
  laptop.disk.delete("HOME.md");
  await device(root, "laptop", laptop.vault, real, store).run();
  assert.equal(await onDisk(root, "Home.md"), "home, edited\n");
});

test("a refused file that is deleted and made again is tried again", async () => {
  const root = await serverVault();
  const laptop = memoryVault();
  laptop.disk.set("Big.bin", new Uint8Array(1_500_000));
  const real = remoteOf(root);
  const pushed: string[][] = [];
  const counting: Remote = {
    ...real,
    push: async (input) => {
      pushed.push(input.edits.map(({ path }) => path));
      return await real.push(input);
    },
  };
  const store = memoryStore();
  await bigDevice(root, laptop.vault, counting, store).run();
  laptop.disk.delete("Big.bin");
  await bigDevice(root, laptop.vault, counting, store).run();
  pushed.length = 0;
  laptop.disk.set("Big.bin", new Uint8Array(1_500_000));
  const report = await bigDevice(root, laptop.vault, counting, store).run();
  assert.deepEqual(pushed, [["Big.bin"]]);
  assert.deepEqual(report.skipped, ["Big.bin"]);
});

test("files that grow between the scan and the push are sent a push at a time, never all read first", async () => {
  const root = await serverVault();
  const names = Array.from({ length: 20 }, (_, at) => `File ${at}.md`);
  const laptop = memoryVault(
    Object.fromEntries(names.map((name) => [name, "small\n"]))
  );
  const reads = new Map<string, number>();
  let unsent = 0;
  let most = 0;
  const growing: LocalVault = {
    ...laptop.vault,
    read: async (path) => {
      reads.set(path, (reads.get(path) ?? 0) + 1);
      const pushing = reads.get(path) === 2;
      if (pushing) {
        laptop.disk.set(path, new Uint8Array(900_000));
      }
      const bytes = await laptop.vault.read(path);
      // The scan reads each file once, the push a second time: what the push holds unsent.
      if (pushing) {
        unsent += bytes?.length ?? 0;
        most = Math.max(most, unsent);
      }
      return bytes;
    },
  };
  const real = remoteOf(root);
  const counting: Remote = {
    ...real,
    push: async (input) => {
      unsent = 0;
      return await real.push(input);
    },
  };
  const report = await device(root, "laptop", growing, counting).run();
  assert.equal(report.pushed, 20);
  assert.ok(most <= PUSH_WIRE_BYTES, `${most} bytes were read before a push`);
});

test("state an earlier version kept by spelling still syncs: the note follows the vault, nothing conflicts", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "Note.md": "the note\n",
  });
  const kept = phoneSync.state();
  const store = memoryStore();
  // As the earlier version kept it: by the device's spelling.
  await store.save({
    ...kept,
    files: Object.fromEntries(
      Object.entries(kept.files).map(([, baseline]) => ["Note.md", baseline])
    ),
  });
  laptop.disk.set("Note.md", utf8("the note, edited\n"));
  await laptopSync.run();
  const report = await device(
    root,
    "phone",
    phone.vault,
    remoteOf(root),
    store
  ).run();
  assert.deepEqual(report.conflicts, []);
  assert.equal(report.pushed, 0);
  assert.equal(phone.text("Note.md"), "the note, edited\n");
  assert.equal(phone.trash.size, 0);
});

test("baselines an earlier version kept under two spellings of one file are dropped and checked again", () => {
  const baseline = { at: "1".repeat(40), blob: "2".repeat(40) };
  const state = byIdentity({
    ...emptyState,
    files: { "A.md": baseline, "a.md": baseline, "Other.md": baseline },
    recheck: ["Waiting.md"],
  });
  assert.deepEqual(state.files, { "other.md": baseline });
  assert.deepEqual(state.recheck.toSorted(), ["a.md", "waiting.md"]);
});

test("a resolution taken just before a run was cut short counts as taken: later changes in the vault still arrive", async () => {
  const root = await serverVault();
  const laptop = memoryVault({ "note.md": "the vault's\n" });
  const laptopSync = device(root, "laptop", laptop.vault);
  await laptopSync.run();
  const phone = memoryVault({ "note.md": "the phone's\n" });
  const store = memoryStore();
  const clash = await device(
    root,
    "phone",
    phone.vault,
    remoteOf(root),
    store
  ).run();
  await onEngine(
    root,
    call(resolve, {
      choices: [{ keep: "vault", path: "note.md" }],
      conflict: clash.conflicts[0] ?? "",
    })
  );
  const closing = closesAfterAct(phone.vault, store);
  await assert.rejects(
    device(root, "phone", closing.vault, remoteOf(root), closing.store).run()
  );
  assert.equal(phone.text("note.md"), "the vault's\n");
  await laptopSync.run();
  laptop.disk.set("note.md", utf8("the vault's, later\n"));
  await laptopSync.run();
  const report = await device(
    root,
    "phone",
    phone.vault,
    remoteOf(root),
    store
  ).run();
  assert.deepEqual(report.conflicts, []);
  assert.equal(phone.text("note.md"), "the vault's, later\n");
  assert.equal(await onDisk(root, "note.md"), "the vault's, later\n");
});

test("a lost answer under an id the vault knows for other edits never makes the unsent edit look agreed", async () => {
  const root = await serverVault();
  const laptop = memoryVault({ "Note.md": "first\n" });
  const store = memoryStore();
  const real = remoteOf(root);
  // An id given twice: the vault keeps the first push under it and refuses the second.
  const sameId = (remote: Remote) =>
    createSync({
      device: { id: "laptop", name: "laptop" },
      maxFileBytes: 1_000_000,
      operation: () => "laptop-one-id",
      remote,
      store,
      vault: laptop.vault,
    });
  await sameId(real).run();
  laptop.disk.set("Note.md", utf8("not sent yet\n"));
  const lost: Remote = {
    ...real,
    push: async (input) => {
      await real.push(input).catch(() => null);
      throw new Error("the answer never arrived");
    },
  };
  await assert.rejects(sameId(lost).run());
  await device(root, "laptop", laptop.vault, real, store).run();
  assert.equal(laptop.text("Note.md"), "not sent yet\n");
  assert.equal(await onDisk(root, "Note.md"), "not sent yet\n");
});

test("a file renamed between the scan and the push is never sent as a delete", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "Note.md": "one\n",
  });
  const store = memoryStore();
  await store.save(laptopSync.state());
  laptop.disk.set("Note.md", utf8("two\n"));
  let reads = 0;
  const renaming: LocalVault = {
    ...laptop.vault,
    read: async (path) => {
      reads += 1;
      // The scan has read the note; the person renames it before the push reads it again.
      if (reads === 2) {
        laptop.disk.delete("Note.md");
        laptop.disk.set("NOTE.md", utf8("two\n"));
      }
      return await laptop.vault.read(path);
    },
  };
  await device(root, "laptop", renaming, remoteOf(root), store).run();
  await phoneSync.run();
  assert.equal(phone.trash.size, 0);
  assert.equal(phone.text("Note.md"), "one\n");
  await device(root, "laptop", laptop.vault, remoteOf(root), store).run();
  await phoneSync.run();
  assert.equal(phone.trash.size, 0);
  assert.equal(phone.text("Note.md"), "two\n");
});

test("a resolution's trash cut short before it was saved, then the note restored elsewhere, brings the note back", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "Note.md": "old\n",
  });
  laptop.disk.delete("Note.md");
  await laptopSync.run();
  phone.disk.set("Note.md", utf8("new\n"));
  const clash = await phoneSync.run();
  await onEngine(
    root,
    call(resolve, {
      choices: [{ keep: "vault", path: "Note.md" }],
      conflict: clash.conflicts[0] ?? "",
    })
  );
  const store = memoryStore();
  await store.save(phoneSync.state());
  const closing = closesAfterAct(phone.vault, store);
  await assert.rejects(
    device(root, "phone", closing.vault, remoteOf(root), closing.store).run()
  );
  laptop.disk.set("Note.md", utf8("new\n"));
  await laptopSync.run();
  await device(root, "phone", phone.vault, remoteOf(root), store).run();
  assert.equal(phone.text("Note.md"), "new\n");
  assert.equal(await onDisk(root, "Note.md"), "new\n");
});

test("a name whose lowercase composes differently (J̌ to ǰ) syncs once and then rests", async () => {
  const name = "J\u030C.md";
  const { laptopSync, phone, phoneSync } = await twoSynced({ [name]: "old\n" });
  assert.equal(phone.text(name.normalize("NFC")), "old\n");
  const phoneAgain = await phoneSync.run();
  const laptopAgain = await laptopSync.run();
  assert.deepEqual(
    [phoneAgain.pushed, laptopAgain.pushed, phoneAgain.pulled],
    [0, 0, 0]
  );
});

test("a vault file this device cannot fetch is named and passed over, and edits here still go up", async () => {
  const { laptop, laptopSync, root } = await twoSynced({ "Note.md": "one\n" });
  // Made by hand in the vault's folder, under a name the vault will not hand to a device.
  await writeFile(nodePath.join(root, "odd\\name.md"), "odd\n");
  laptop.disk.set("Note.md", utf8("two\n"));
  const first = await laptopSync.run();
  assert.deepEqual(first.notTaken, ["odd\\name.md"]);
  assert.equal(await onDisk(root, "Note.md"), "two\n");
  laptop.disk.set("Note.md", utf8("three\n"));
  const second = await laptopSync.run();
  assert.deepEqual(second.notTaken, []);
  assert.equal(await onDisk(root, "Note.md"), "three\n");
});

test("a vault file larger than this device takes is never downloaded, named once, and passed by after", async () => {
  const { root } = await twoSynced({
    "Big.md": "x".repeat(500),
    "Small.md": "small\n",
  });
  const phone = memoryVault();
  const small = createSync({
    device: { id: "watch", name: "watch" },
    maxFileBytes: 100,
    operation: () => `watch-${randomUUID()}`,
    remote: remoteOf(root),
    store: memoryStore(),
    vault: phone.vault,
  });
  const first = await small.run();
  assert.deepEqual(first.notTaken, ["Big.md"]);
  assert.deepEqual([...phone.disk.keys()], ["Small.md"]);
  const second = await small.run();
  assert.deepEqual([second.notTaken, second.pulled, second.pushed], [[], 0, 0]);
});

test("a file Obsidian fails to write is named, the others arrive, and it arrives once writing works", async () => {
  const { root } = await twoSynced({ "A.md": "a\n", "B.md": "b\n" });
  const phone = memoryVault();
  const store = memoryStore();
  const refusing: LocalVault = {
    ...phone.vault,
    write: async (path, bytes, expected) => {
      if (path === "A.md") {
        await Promise.resolve();
        throw new Error("Obsidian could not write the file");
      }
      return await phone.vault.write(path, bytes, expected);
    },
  };
  const first = await device(
    root,
    "phone",
    refusing,
    remoteOf(root),
    store
  ).run();
  assert.deepEqual(first.notTaken, ["A.md"]);
  assert.deepEqual([...phone.disk.keys()], ["B.md"]);
  const second = await device(
    root,
    "phone",
    phone.vault,
    remoteOf(root),
    store
  ).run();
  assert.deepEqual(second.notTaken, []);
  assert.equal(phone.text("A.md"), "a\n");
  const kept = await store.load();
  assert.deepEqual(kept.applying, {});
});

test("a file the vault refused stops being named once the vault holds the same", async () => {
  const root = await serverVault();
  const big = "x".repeat(1_500_000);
  const laptop = memoryVault({ "Big.md": big });
  const laptopSync = bigDevice(root, laptop.vault, remoteOf(root));
  const first = await laptopSync.run();
  assert.deepEqual(first.skipped, ["Big.md"]);
  // The same bytes reach the vault another way: by hand in its folder.
  await writeFile(nodePath.join(root, "Big.md"), big);
  await onEngine(root, call(hello, { device: "checker", name: "checker" }));
  laptop.disk.set("Small.md", utf8("small\n"));
  await laptopSync.run();
  const third = await laptopSync.run();
  assert.deepEqual(third.skipped, []);
  assert.deepEqual(laptopSync.state().refused, {});
});

test("a file made again between the scan and the push is never sent as a delete", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "Note.md": "one\n",
    "Other.md": "other\n",
  });
  const store = memoryStore();
  await store.save(laptopSync.state());
  laptop.disk.delete("Note.md");
  let remade = false;
  const remaking: LocalVault = {
    ...laptop.vault,
    read: async (path) => {
      // The scan has found the note gone; the person brings it back before the push.
      if (path === "Other.md" && !remade) {
        remade = true;
        laptop.disk.set("Note.md", utf8("back\n"));
      }
      return await laptop.vault.read(path);
    },
  };
  await device(root, "laptop", remaking, remoteOf(root), store).run();
  await phoneSync.run();
  assert.equal(phone.trash.size, 0);
  assert.equal(await onDisk(root, "Note.md"), "one\n");
  await device(root, "laptop", laptop.vault, remoteOf(root), store).run();
  await phoneSync.run();
  assert.equal(phone.trash.size, 0);
  assert.equal(phone.text("Note.md"), "back\n");
});

test("a lost answer to a push that conflicted is settled as that conflict", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "Note.md": "one\ntwo\n",
  });
  laptop.disk.set("Note.md", utf8("one from the laptop\ntwo\n"));
  await laptopSync.run();
  const store = memoryStore();
  await store.save(phoneSync.state());
  phone.disk.set("Note.md", utf8("one from the phone\ntwo\n"));
  const real = remoteOf(root);
  const lost: Remote = {
    ...real,
    push: async (input) => {
      await real.push(input);
      throw new Error("the answer never arrived");
    },
  };
  await assert.rejects(device(root, "phone", phone.vault, lost, store).run());
  const recovering = device(root, "phone", phone.vault, real, store);
  await recovering.run();
  assert.deepEqual(Object.keys(recovering.state().frozen), ["note.md"]);
  assert.equal(phone.text("Note.md"), "one from the phone\ntwo\n");
  assert.equal(await onDisk(root, "Note.md"), "one from the laptop\ntwo\n");
  const waiting = await onEngine(root, call(conflicts, {}));
  assert.equal(waiting.conflicts.length, 1);
});

test("a first sync of many notes saves its state a batch at a time, not twice a note", async () => {
  // More than one batch of writes, already in the vault's folder.
  const root = await serverVault();
  await Promise.all(
    Array.from({ length: 70 }, async (_, at) => {
      await writeFile(nodePath.join(root, `n${at}.md`), `${at}\n`);
    })
  );
  const phone = memoryVault();
  const store = memoryStore();
  let saves = 0;
  const counting: StateStore = {
    load: store.load,
    save: async (state) => {
      saves += 1;
      await store.save(state);
    },
  };
  const report = await device(
    root,
    "watch",
    phone.vault,
    remoteOf(root),
    counting
  ).run();
  assert.equal(report.pulled, 70);
  assert.equal(phone.disk.size, 70);
  assert.ok(saves <= 10, `${saves} saves`);
});

test("a trash Obsidian made and then failed on is not pushed as a delete before the next start settles it", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "A.md": "a\n",
    "B.md": "b\n",
  });
  laptop.disk.delete("A.md");
  await laptopSync.run();
  const store = memoryStore();
  await store.save(phoneSync.state());
  const failing: LocalVault = {
    ...phone.vault,
    trash: async (path, expected) => {
      await phone.vault.trash(path, expected);
      // Meanwhile the note is brought back elsewhere, unchanged.
      laptop.disk.set("A.md", utf8("a\n"));
      await laptopSync.run();
      throw new Error("Obsidian failed after moving the file");
    },
  };
  const first = await device(
    root,
    "phone",
    failing,
    remoteOf(root),
    store
  ).run();
  assert.deepEqual([first.notTaken, first.pushed], [["A.md"], 0]);
  assert.equal(await onDisk(root, "A.md"), "a\n");
  await device(root, "phone", phone.vault, remoteOf(root), store).run();
  assert.equal(await onDisk(root, "A.md"), "a\n");
  assert.equal(phone.text("A.md"), "a\n");
});

test("a batch of writes cut short after they were made is agreed on at the next start, nothing pushed", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "A.md": "a\n",
    "B.md": "b\n",
    "C.md": "c\n",
  });
  for (const name of ["A.md", "B.md", "C.md"]) {
    laptop.disk.set(name, utf8(`${name} edited\n`));
  }
  await laptopSync.run();
  const store = memoryStore();
  await store.save(phoneSync.state());
  const closing = closesAfterAct(phone.vault, store);
  await assert.rejects(
    device(root, "phone", closing.vault, remoteOf(root), closing.store).run()
  );
  laptop.disk.set("A.md", utf8("A.md edited again\n"));
  await laptopSync.run();
  const report = await device(
    root,
    "phone",
    phone.vault,
    remoteOf(root),
    store
  ).run();
  assert.deepEqual([report.pushed, report.conflicts], [0, []]);
  assert.equal(phone.text("A.md"), "A.md edited again\n");
  assert.equal(phone.text("C.md"), "C.md edited\n");
});

test("state saved under the engine's address with a trailing slash is still found", () => {
  const kept = { ...emptyState, head: "abc" };
  assert.equal(
    stateUnder(
      { "wss://engine.example.com/ laptop": kept },
      "wss://engine.example.com laptop"
    ),
    kept
  );
  assert.equal(
    stateUnder(
      { "wss://other.example.com/ laptop": kept },
      "wss://engine.example.com laptop"
    ),
    undefined
  );
});

test("a change pushed together with a conflict lands in the same sync, not only the next one", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "Clash.md": "title\nbody\n",
    "Lines.md": "a\nb\nc\nd\ne\nf\n",
  });
  laptop.disk.set("Clash.md", utf8("title\nfrom the laptop\n"));
  laptop.disk.set("Lines.md", utf8("A\nb\nc\nd\ne\nf\n"));
  await laptopSync.run();
  phone.disk.set("Clash.md", utf8("title\nfrom the phone\n"));
  phone.disk.set("Lines.md", utf8("a\nb\nc\nd\ne\nF\n"));
  const report = await phoneSync.run();
  assert.equal(report.conflicts.length, 1);
  assert.equal(report.pushed, 1);
  assert.equal(await onDisk(root, "Lines.md"), "A\nb\nc\nd\ne\nF\n");
  assert.equal(phone.text("Lines.md"), "A\nb\nc\nd\ne\nF\n");
  assert.equal(phone.text("Clash.md"), "title\nfrom the phone\n");
  assert.deepEqual(Object.keys(phoneSync.state().frozen), ["clash.md"]);
});

test("a note against a folder of its name waits, and what was pushed with it lands", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "Other.md": "other\n",
  });
  laptop.disk.set("Plan.md/Inside.md", utf8("in the folder\n"));
  await laptopSync.run();
  phone.disk.set("Plan.md", utf8("the note\n"));
  phone.disk.set("Other.md", utf8("other, from the phone\n"));
  phone.disk.set("New.md", utf8("new\n"));
  const first = await phoneSync.run();
  assert.equal(first.conflicts.length, 1);
  assert.deepEqual(Object.keys(phoneSync.state().frozen), ["plan.md"]);
  assert.equal(await onDisk(root, "Other.md"), "other, from the phone\n");
  assert.equal(await onDisk(root, "New.md"), "new\n");
  const second = await phoneSync.run();
  assert.deepEqual([second.conflicts, second.waiting], [[], 1]);
  assert.equal(phone.text("Plan.md"), "the note\n");
});

test("a folder that has the name of a note in the vault stays here alone, and the rest lands", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "Other.md": "other\n",
  });
  laptop.disk.set("Plan.md", utf8("the note\n"));
  await laptopSync.run();
  phone.disk.set("Plan.md/Inside.md", utf8("in the folder\n"));
  phone.disk.set("New.md", utf8("new\n"));
  await phoneSync.run();
  const second = await phoneSync.run();
  assert.equal(await onDisk(root, "New.md"), "new\n");
  assert.equal(await onDisk(root, "Plan.md"), "the note\n");
  assert.equal(phone.text("Plan.md/Inside.md"), "in the folder\n");
  assert.deepEqual(second.conflicts, []);
});

test("a conflict that cleared itself while its answer was lost holds nothing: the files go again", async () => {
  const { laptop, laptopSync, phone, phoneSync, root } = await twoSynced({
    "Note.md": "title\nbody\n",
  });
  laptop.disk.set("Note.md", utf8("title\nfrom the laptop\n"));
  await laptopSync.run();
  const store = memoryStore();
  await store.save(phoneSync.state());
  phone.disk.set("Note.md", utf8("title\nfrom the phone\n"));
  phone.disk.set("Side.md", utf8("side\n"));
  const real = remoteOf(root);
  const lost: Remote = {
    ...real,
    push: async (input) => {
      await real.push(input);
      throw new Error("the answer never arrived");
    },
  };
  await assert.rejects(device(root, "phone", phone.vault, lost, store).run());
  laptop.disk.set("Note.md", utf8("title\nbody\n"));
  await laptopSync.run();
  const recovering = device(root, "phone", phone.vault, real, store);
  const report = await recovering.run();
  assert.deepEqual([report.conflicts, report.waiting], [[], 0]);
  assert.equal(await onDisk(root, "Side.md"), "side\n");
  assert.equal(await onDisk(root, "Note.md"), "title\nfrom the phone\n");
});

/** The phone changes a note that clashes and one that does not, and never hears of its push. */
const unheard = async () => {
  const synced = await twoSynced({ "Clash.md": "a\nb\n", "Side.md": "side\n" });
  const { laptop, laptopSync, phone, phoneSync, root } = synced;
  laptop.disk.set("Clash.md", utf8("a\nlaptop\n"));
  await laptopSync.run();
  const store = memoryStore();
  await store.save(phoneSync.state());
  phone.disk.set("Clash.md", utf8("a\nphone\n"));
  phone.disk.set("Side.md", utf8("side, from the phone\n"));
  const real = remoteOf(root);
  let heard = false;
  const once: Remote = {
    ...real,
    push: async (input) => {
      const landing = await real.push(input);
      if (!heard) {
        heard = true;
        throw new Error("the answer never arrived");
      }
      return landing;
    },
  };
  await assert.rejects(device(root, "phone", phone.vault, once, store).run());
  const waits = async () => {
    const listed = await onEngine(root, call(conflicts, {}));
    return listed.conflicts;
  };
  return {
    ...synced,
    again: device(root, "phone", phone.vault, real, store),
    waits,
  };
};

test("a conflict whose answer was lost is taken from the vault's record: once, and the rest lands", async () => {
  const { again, phone, root, waits } = await unheard();
  const report = await again.run();
  assert.equal(report.waiting, 1);
  const listed = await waits();
  assert.equal(listed.length, 1);
  assert.equal(await onDisk(root, "Side.md"), "side, from the phone\n");
  assert.equal(phone.text("Clash.md"), "a\nphone\n");
});

test("a conflict settled before its lost answer was asked for is not asked about again", async () => {
  const { again, phone, root, waits } = await unheard();
  const [listed] = await waits();
  await onEngine(
    root,
    call(resolve, {
      choices: [{ keep: "vault", path: "Clash.md" }],
      conflict: listed?.conflict ?? "",
    })
  );
  await again.run();
  await again.run();
  assert.deepEqual(await waits(), []);
  assert.equal(phone.text("Clash.md"), "a\nlaptop\n");
  assert.equal(await onDisk(root, "Clash.md"), "a\nlaptop\n");
  assert.equal(await onDisk(root, "Side.md"), "side, from the phone\n");
});

test("a conflict on a name this device never sent holds its push once, and never repeats", async () => {
  const { laptop, laptopSync, phone, phoneSync } = await twoSynced({
    "Note.md": "1\n2\n3\n4\n5\n6\n7\n8\n",
  });
  // Renamed and changed there, changed on the same line here: Git may name it by the new name.
  laptop.disk.delete("Note.md");
  laptop.disk.set("Renamed.md", utf8("ONE\n2\n3\n4\n5\n6\n7\n8\n"));
  await laptopSync.run();
  phone.disk.set("Note.md", utf8("uno\n2\n3\n4\n5\n6\n7\n8\n"));
  const first = await phoneSync.run();
  const second = await phoneSync.run();
  assert.deepEqual([first.conflicts.length, second.conflicts.length], [1, 0]);
  assert.deepEqual([first.waiting, second.waiting], [1, 1]);
  assert.equal(phone.text("Note.md"), "uno\n2\n3\n4\n5\n6\n7\n8\n");
});

const failing = (tag: string) => ({
  code: "invocation_failed",
  message: `{"iii-effect":1,"origin":"markdown-notes::sync::hello","failure":{"_tag":"${tag}","setting":"folder"}}`,
});

test("a vault without a folder is told from an engine that is away, in the form the browser SDK rejects with", () => {
  assert.equal(decodeNoFolder(failing("FolderNotSet"))._tag, "Some");
  assert.equal(decodeNoFolder(failing("FolderUnavailable"))._tag, "None");
  assert.equal(decodeNoFolder(new Error("offline"))._tag, "None");
});

test("a file the vault refused goes by itself after the next start, once the reason has passed", async () => {
  const { laptop, laptopSync, root } = await twoSynced({ "Note.md": "note\n" });
  const store = memoryStore();
  await store.save(laptopSync.state());
  const rules = nodePath.join(root, ".gitignore");
  await writeFile(rules, "Private/\n");
  laptop.disk.set("Private/a.md", utf8("a\n"));
  const sync = async (again: boolean) =>
    await createSync({
      again,
      device: { id: "laptop", name: "laptop" },
      maxFileBytes: 1_000_000,
      operation: () => `laptop-${randomUUID()}`,
      remote: remoteOf(root),
      store,
      vault: laptop.vault,
    }).run();
  const held = await sync(false);
  const stillHeld = await sync(true);
  assert.deepEqual(
    [held.skipped, stillHeld.skipped],
    [["Private/a.md"], ["Private/a.md"]]
  );
  rmSync(rules);
  const running = await sync(false);
  assert.deepEqual(running.skipped, ["Private/a.md"]);
  const started = await sync(true);
  assert.deepEqual(started.skipped, []);
  assert.equal(await onDisk(root, "Private/a.md"), "a\n");
});

test("an edit goes before what the vault refused, so a sync cut short brings it along all the same", async () => {
  const { laptop, laptopSync, root } = await twoSynced({ "Note.md": "note\n" });
  const store = memoryStore();
  await writeFile(nodePath.join(root, ".gitignore"), "Private/\n");
  laptop.disk.set("Private/a.md", utf8("a\n"));
  await laptopSync.run();
  await store.save(laptopSync.state());
  assert.deepEqual(Object.keys(laptopSync.state().refused), ["private/a.md"]);
  laptop.disk.set("Zebra.md", utf8("z\n"));
  const real = remoteOf(root);
  const tried: string[] = [];
  await assert.rejects(
    createSync({
      again: true,
      device: { id: "laptop", name: "laptop" },
      maxFileBytes: 1_000_000,
      operation: () => `laptop-${randomUUID()}`,
      remote: {
        ...real,
        push: async (input) => {
          tried.push(...input.edits.map(({ path }) => path));
          if (tried.length > 1) {
            throw new Error("Obsidian closed");
          }
          return await real.push(input);
        },
      },
      store,
      vault: laptop.vault,
    }).run()
  );
  assert.deepEqual(tried, ["Zebra.md", "Private/a.md"]);
  assert.equal(await onDisk(root, "Zebra.md"), "z\n");
});

/** A laptop and a phone in step, then a note is deleted on the laptop and erased when it is due. */
const erasedWhileAway = async () => {
  const root = await serverVault();
  const laptop = memoryVault({
    "Other.md": "a\nb\nc\n",
    "Secret.md": "hunter1\n",
  });
  const phone = memoryVault();
  const laptops = memoryStore();
  const phones = memoryStore();
  const onLaptop = async () =>
    await device(root, "laptop", laptop.vault, remoteOf(root), laptops).run();
  const onPhone = async (store = phones) =>
    await device(root, "phone", phone.vault, remoteOf(root), store).run();
  await onLaptop();
  laptop.disk.set("Secret.md", utf8("hunter1\nhunter2\n"));
  await onLaptop();
  await onPhone();
  laptop.disk.delete("Secret.md");
  laptop.disk.set("Other.md", utf8("A\nb\nc\n"));
  await onLaptop();
  assert.equal(holding(root, "hunter"), 2);
  const due = new Date(Date.now() + 31 * 86_400_000);
  assert.equal(await Effect.runPromise(emptyBin(root, 30, due)), 1);
  assert.equal(holding(root, "hunter"), 0);
  return { laptop, onLaptop, onPhone, phone, root };
};

test("a phone that was away takes an erased note away, and its own changes land", async () => {
  const { laptop, onLaptop, onPhone, phone, root } = await erasedWhileAway();
  phone.disk.set("Other.md", utf8("a\nb\nC\n"));
  phone.disk.set("New.md", utf8("from the phone\n"));
  await onPhone();
  await onPhone();
  await onLaptop();
  assert.equal(phone.text("Secret.md"), undefined);
  assert.ok(phone.trash.has("Secret.md"));
  assert.deepEqual(
    [phone.text("Other.md"), laptop.text("Other.md"), laptop.text("New.md")],
    ["A\nb\nC\n", "A\nb\nC\n", "from the phone\n"]
  );
  assert.equal(holding(root, "hunter"), 0);
});

test("a phone that starts over keeps an erased note to itself, and syncs the rest", async () => {
  const { laptop, onLaptop, onPhone, phone, root } = await erasedWhileAway();
  const anew = memoryStore();
  phone.disk.set("New.md", utf8("from the phone\n"));
  await onPhone(anew);
  await onPhone(anew);
  await onLaptop();
  assert.equal(phone.text("Secret.md"), "hunter1\nhunter2\n");
  assert.equal(laptop.text("Secret.md"), undefined);
  assert.equal(laptop.text("New.md"), "from the phone\n");
  assert.equal(holding(root, "hunter"), 0);
});

test("a note changed on a phone that was away, erased meanwhile, waits for the person", async () => {
  const { laptop, onLaptop, onPhone, phone, root } = await erasedWhileAway();
  phone.disk.set("Secret.md", utf8("only this now\n"));
  await onPhone();
  const { conflicts: waiting } = await onEngine(root, call(conflicts, {}));
  assert.deepEqual(
    waiting.map(({ paths }) => paths),
    [["Secret.md"]]
  );
  await onEngine(
    root,
    call(resolve, {
      choices: [{ keep: "write", path: "Secret.md" }],
      conflict: waiting[0]?.conflict ?? "",
    })
  );
  await onPhone();
  await onLaptop();
  assert.equal(phone.text("Secret.md"), "only this now\n");
  assert.equal(laptop.text("Secret.md"), "only this now\n");
  assert.equal(holding(root, "hunter"), 0);
});
