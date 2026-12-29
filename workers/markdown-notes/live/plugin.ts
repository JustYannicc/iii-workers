// Proves the Obsidian plugin's sync on a real engine: two throwaway devices, each the plugin's own
// sync core over its own connection (iii-browser-sdk, as in Obsidian), with files in memory. A
// change on one device reaches the other through the vault's hint alone: nobody asks the second
// device to sync. Never point it at a real vault.
//   pnpm engine, then the markdown-notes worker on a throwaway folder, then: pnpm live:plugin
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { blobId, utf8 } from "../plugin/src/bytes.ts";
import { connectEngine } from "../plugin/src/engine.ts";
import { createSync } from "../plugin/src/sync.ts";
import { emptyState } from "../plugin/src/types.ts";
import type { LocalVault, SyncState } from "../plugin/src/types.ts";

const url = process.env.III_URL ?? "";
const run = randomUUID().slice(0, 8);

const memoryVault = (files: Record<string, string>) => {
  const disk = new Map<string, Uint8Array>(
    Object.entries(files).map(([path, text]) => [path, utf8(text)])
  );
  const vault: LocalVault = {
    list: () => [...disk.keys()],
    read: async (path) => await Promise.resolve(disk.get(path)),
    trash: async (path, expected) => {
      const current = disk.get(path);
      if (current === undefined || (await blobId(current)) !== expected) {
        return false;
      }
      disk.delete(path);
      return true;
    },
    write: async (path, bytes, expected) => {
      const current = disk.get(path);
      if (
        (current === undefined ? undefined : await blobId(current)) !== expected
      ) {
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
  return { disk, text, vault };
};

const device = (id: string, files: Record<string, string>) => {
  const local = memoryVault(files);
  let saved: SyncState = emptyState;
  let syncs = 0;
  let running: Promise<unknown> = Promise.resolve();
  const sync = async () => {
    running = running.then(async () => {
      syncs += 1;
      await createSync({
        device: { id, name: id },
        maxFileBytes: 1_000_000,
        operation: () => `${id}-${randomUUID()}`,
        remote: engine.remote,
        store: {
          load: async () => await Promise.resolve(saved),
          save: async (state) => {
            saved = state;
            await Promise.resolve();
          },
        },
        vault: local.vault,
      }).run();
      return syncs;
    });
    return await running;
  };
  const engine = connectEngine({
    device: id,
    onHint: () => {
      void sync();
    },
    url,
  });
  return { engine, local, sync, syncs: () => syncs };
};

const until = async (
  what: string,
  done: () => boolean,
  waited = 0
): Promise<void> => {
  if (done()) {
    return;
  }
  if (waited > 20_000) {
    throw new Error(`timed out waiting for ${what}`);
  }
  await sleep(100);
  await until(what, done, waited + 100);
};

const path = `Live proof ${run}.md`;
const laptop = device(`laptop-${run}`, { [path]: "one\ntwo\nthree\n" });
const phone = device(`phone-${run}`, {});
const report = {
  bothMerged: false,
  laptopFollowedHint: false,
  phoneGotNote: false,
  run,
};
try {
  // Each device syncs on connect: the laptop's note reaches the vault, then the phone.
  await until(
    "the phone to have the note",
    () => phone.local.text(path) === "one\ntwo\nthree\n"
  );
  report.phoneGotNote = true;
  // An edit on the phone, synced by the phone alone; the laptop follows on the vault's hint.
  phone.local.disk.set(path, utf8("one\ntwo\nthree\nfour from the phone\n"));
  const laptopSyncsBefore = laptop.syncs();
  await phone.sync();
  await until(
    "the laptop to follow the hint",
    () => laptop.local.text(path)?.includes("four from the phone") === true
  );
  report.laptopFollowedHint = laptop.syncs() > laptopSyncsBefore;
  // Edits to different lines on both devices merge on the engine; both end with the merge.
  laptop.local.disk.set(path, utf8("ONE\ntwo\nthree\nfour from the phone\n"));
  phone.local.disk.set(
    path,
    utf8("one\ntwo\nthree\nfour from the phone\nfive\n")
  );
  await laptop.sync();
  await phone.sync();
  const merged = "ONE\ntwo\nthree\nfour from the phone\nfive\n";
  await until(
    "both devices to hold the merge",
    () =>
      laptop.local.text(path) === merged && phone.local.text(path) === merged
  );
  report.bothMerged = true;
  console.log(JSON.stringify(report, null, 2));
} finally {
  await Promise.all([laptop.engine.close(), phone.engine.close()]);
}
