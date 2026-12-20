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
const NAMED = 3;

/** A few paths by name, and how many more. */
const named = (paths: readonly string[]) =>
  paths.length <= NAMED
    ? paths.join(", ")
    : `${paths.slice(0, NAMED).join(", ")} and ${paths.length - NAMED} more`;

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
  /** Set while the engine or the device id changes: no sync starts then. */
  private switching = false;
  private updating: Promise<null> = Promise.resolve(null);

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

  /** Applies settings changes one at a time, in the order they were made. */
  private async update(change: Partial<Settings>) {
    // A change that failed does not stop the ones after it.
    const next = this.updating
      .catch(() => null)
      .then(async () => {
        await this.apply(change);
        return null;
      });
    this.updating = next;
    await next;
  }

  private async apply(change: Partial<Settings>) {
    const reconnect =
      (change.url !== undefined && change.url !== this.settings.url) ||
      (change.device !== undefined && change.device !== this.settings.device);
    if (!reconnect) {
      this.settings = { ...this.settings, ...change };
      await this.persist({ settings: this.settings });
      return;
    }
    // A sync bound to the old engine finishes first, and none starts until the new one is
    // connected: a sync asked for meanwhile runs after, on the new connection.
    this.switching = true;
    try {
      await this.running;
      this.settings = { ...this.settings, ...change };
      await this.persist({ settings: this.settings });
      await this.engine?.close();
      this.connect();
    } finally {
      this.switching = false;
    }
    if (this.again) {
      this.again = false;
      this.syncNow();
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
    if (this.running !== undefined || this.switching) {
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
    // The identity the connection was opened with, for the whole sync: its state is kept under it.
    const { device, url } = engine;
    const { maxFileBytes, name } = this.settings;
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
          `these stay on this device: ${named(report.skipped)}. Each is too large, named like another file but for case, or refused by the vault until it changes.`,
          NOTICE_MS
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
