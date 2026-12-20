// The Obsidian plugin: a device of the vault the engine holds. It connects to the engine as an iii
// worker and syncs when the vault says it moved, when the connection comes back, when Obsidian is
// brought back to the front, and a few seconds after the person stops typing. One sync runs at a
// time; a sync asked for while one runs follows it.
import { Notice, Platform, Plugin } from "obsidian";

import { connectEngine } from "./engine.ts";
import type { Engine } from "./engine.ts";
import { decodeSaved, savedOrFresh } from "./saved.ts";
import type { SavedData } from "./saved.ts";
import { SyncSettings } from "./settings.ts";
import type { Settings } from "./settings.ts";
import { createSync } from "./sync.ts";
import { emptyState } from "./types.ts";
import type { SyncState } from "./types.ts";
import { obsidianVault } from "./vault.ts";

const AFTER_TYPING_MS = 5000;
const NOTICE_MS = 15_000;

/** Tells the person something, for a while. */
const tell = (text: string, ms?: number) =>
  new Notice(`Vault sync: ${text}`, ms);

export default class VaultSync extends Plugin {
  settings: Settings = {
    device: `${Platform.isMobile ? "phone" : "laptop"}-${crypto.randomUUID().slice(0, 8)}`,
    // One push carries a file whole, as base64 inside one message: 8 MiB stays well inside it.
    maxFileBytes: 8_388_608,
    name: Platform.isMobile ? "Phone" : "Laptop",
    url: "",
  };
  /** What data.json holds, kept here: every change goes through `persist`, one write at a time. */
  private saved: SavedData = { settings: {}, states: {} };
  private writing: Promise<SavedData> = Promise.resolve(this.saved);
  private engine: Engine | undefined;
  private status: HTMLElement | undefined;
  private timer: number | undefined;
  private running: Promise<void> | undefined;
  private again = false;

  override async onload() {
    this.saved = savedOrFresh(decodeSaved(await this.loadData()));
    this.settings = { ...this.settings, ...this.saved.settings };
    await this.persist({ settings: this.settings });
    this.status = this.addStatusBarItem();
    this.addSettingTab(
      new SyncSettings(this.app, this, {
        settings: () => this.settings,
        update: async (change) => {
          await this.update(change);
        },
      })
    );
    this.addCommand({
      callback: () => {
        this.syncNow();
      },
      id: "sync-now",
      name: "Sync now",
    });
    this.addCommand({
      callback: async () => {
        await this.showConflicts();
      },
      id: "show-conflicts",
      name: "Show waiting conflicts",
    });
    const afterTyping = () => {
      this.later(AFTER_TYPING_MS);
    };
    this.registerEvent(this.app.vault.on("create", afterTyping));
    this.registerEvent(this.app.vault.on("modify", afterTyping));
    this.registerEvent(this.app.vault.on("delete", afterTyping));
    this.registerEvent(this.app.vault.on("rename", afterTyping));
    this.registerDomEvent(document, "visibilitychange", () => {
      if (document.visibilityState === "visible") {
        this.later(0);
      }
    });
    this.connect();
  }

  override onunload() {
    window.clearTimeout(this.timer);
    void this.engine?.close();
  }

  private async update(change: Partial<Settings>) {
    const reconnect = change.url !== undefined || change.device !== undefined;
    if (reconnect) {
      // A sync bound to the old engine finishes first: its state is saved under that engine's key.
      await this.running;
    }
    this.settings = { ...this.settings, ...change };
    await this.persist({ settings: this.settings });
    if (reconnect) {
      await this.engine?.close();
      this.connect();
    }
  }

  /** Saves a change to data.json after every write before it, so no write undoes another. */
  private async persist(change: Partial<SavedData>) {
    this.saved = { ...this.saved, ...change };
    const snapshot = this.saved;
    const write = async () => {
      await this.saveData(snapshot);
      return snapshot;
    };
    // A failed write does not stop the ones after it: each writes the whole data as it is then.
    this.writing = this.writing.catch(() => snapshot).then(write);
    await this.writing;
  }

  private show(text: string) {
    this.status?.setText(`Vault sync: ${text}`);
  }

  private connect() {
    this.engine = undefined;
    if (this.settings.url === "") {
      this.show("set the engine's address");
      return;
    }
    this.show("connecting");
    this.engine = connectEngine({
      device: this.settings.device,
      onHint: () => {
        this.later(0);
      },
      onState: (state) => {
        this.show(state);
      },
      url: this.settings.url,
    });
  }

  private later(delay: number) {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.syncNow();
    }, delay);
  }

  private syncNow() {
    if (this.running !== undefined) {
      this.again = true;
      return;
    }
    this.running = this.syncOnce().finally(() => {
      this.running = undefined;
      if (this.again) {
        this.again = false;
        this.syncNow();
      }
    });
  }

  private async syncOnce() {
    const { engine } = this;
    if (engine === undefined) {
      return;
    }
    this.show("syncing");
    // Bound for the whole sync: a settings change waits for it to finish before it reconnects.
    const { device, maxFileBytes, name, url } = this.settings;
    const key = `${url} ${device}`;
    const sync = createSync({
      device: { id: device, name },
      maxFileBytes,
      operation: () => `${device}-${crypto.randomUUID()}`,
      remote: engine.remote,
      store: {
        load: async () =>
          await Promise.resolve(this.saved.states[key] ?? emptyState),
        save: async (state: SyncState) => {
          await this.persist({
            states: { ...this.saved.states, [key]: state },
          });
        },
      },
      vault: obsidianVault(this.app),
    });
    try {
      const report = await sync.run();
      const waiting =
        report.conflicts.length > 0
          ? `, ${report.conflicts.length} conflict(s) waiting`
          : "";
      this.show(`synced${waiting}`);
      if (report.skipped.length > 0) {
        tell(
          `${report.skipped.length} file(s) stay on this device: too large, or named like another file but for case.`
        );
      }
    } catch {
      // Offline or the engine is away: the files on disk are the queue, so nothing is lost.
      this.show("offline, will retry");
    }
  }

  private async showConflicts() {
    const { engine } = this;
    if (engine === undefined) {
      tell("not connected.");
      return;
    }
    const { conflicts } = await engine.remote.conflicts();
    const text =
      conflicts.length === 0
        ? "no conflicts wait."
        : conflicts
            .map(({ conflict, paths }) => `${conflict}: ${paths.join(", ")}`)
            .join("\n");
    tell(text, NOTICE_MS);
  }
}
