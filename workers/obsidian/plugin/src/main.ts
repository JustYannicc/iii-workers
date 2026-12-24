// The Obsidian plugin: a device of the vault the engine holds. It connects to the engine as an iii
// worker and syncs when the vault says it moved, when the connection comes back, when Obsidian is
// brought back to the front, and a few seconds after the person stops typing. When it syncs and
// through which connection is the runner's: one sync at a time, and none while the engine changes.
import { Notice, Platform, Plugin } from "obsidian";

import { ConflictsModal } from "./conflicts.ts";
import { connectEngine } from "./engine.ts";
import type { Engine } from "./engine.ts";
import { createRunner } from "./runner.ts";
import type { Identity } from "./runner.ts";
import { decodeSaved, savedOrFresh, stateUnder } from "./saved.ts";
import type { SavedData } from "./saved.ts";
import { SyncSettings } from "./settings.ts";
import type { Settings } from "./settings.ts";
import { connectAsProgram } from "./socket.ts";
import { createSync } from "./sync.ts";
import { decodeNoFolder } from "./transfer.ts";
import { emptyState } from "./types.ts";
import type { Choices, SyncState } from "./types.ts";
import { obsidianVault } from "./vault.ts";

const AFTER_TYPING_MS = 5000;
/** A settings change waits this long for the next keystroke before the plugin moves to it. */
const SETTLED_MS = 1500;
const TRAILING_SLASHES = /\/+$/u;
const NOTICE_MS = 15_000;
const NAMED = 3;
/** data.json is there but could not be parsed. */
const unreadable = Symbol("unreadable");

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
  private status: HTMLElement | undefined;
  private timer: number | undefined;
  private retrying: number | undefined;
  private settling: number | undefined;
  /** What a sync has gone through for since the plugin started, by the key of its state. */
  private readonly synced = new Set<string>();
  private readonly runner = createRunner<Engine>({
    connect: (identity) => this.connect(identity),
    retry: (ms) => {
      this.retry(ms);
    },
    sync: async (engine) => await this.syncOnce(engine),
  });

  override async onload() {
    this.status = this.addStatusBarItem();
    const saved = await this.readSaved();
    if (saved === unreadable) {
      // Never written over: it holds what this device agreed with the vault on.
      this.show("its saved data could not be read, so it does not sync");
      tell(
        "the plugin's saved data could not be read. It is left as it is, and nothing syncs until it can be read.",
        NOTICE_MS
      );
      return;
    }
    this.saved = saved;
    this.settings = { ...this.settings, ...this.saved.settings };
    await this.persist({ settings: this.settings });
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
        this.runner.syncNow();
      },
      id: "sync-now",
      name: "Sync now",
    });
    this.addCommand({
      callback: () => {
        this.showConflicts();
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
    if (Platform.isDesktopApp) {
      await connectAsProgram();
    }
    await this.runner.moveTo(this.identity());
  }

  override onunload() {
    window.clearTimeout(this.timer);
    window.clearTimeout(this.retrying);
    window.clearTimeout(this.settling);
    void this.runner.stop();
  }

  /**
   * What data.json holds, fresh when there is none, or `unreadable` when it is there but could not
   * be parsed or read, which is never taken for none.
   */
  private async readSaved(): Promise<SavedData | typeof unreadable> {
    try {
      const found: unknown = await this.loadData();
      const file = `${this.manifest.dir ?? ""}/data.json`;
      if (found === null && (await this.app.vault.adapter.exists(file))) {
        return unreadable;
      }
      const decoded = decodeSaved(found);
      return found !== null && decoded._tag === "None"
        ? unreadable
        : savedOrFresh(decoded);
    } catch {
      return unreadable;
    }
  }

  /** The engine's address and the device id, as one state is kept under them. */
  private identity(): Identity {
    return {
      device: this.settings.device.trim(),
      url: this.settings.url.trim().replace(TRAILING_SLASHES, ""),
    };
  }

  /**
   * Takes a settings change and saves it at once, and moves to the engine it names once the person
   * stops typing: a half-typed address or device id is never connected to or synced as.
   */
  private async update(change: Partial<Settings>) {
    this.settings = { ...this.settings, ...change };
    window.clearTimeout(this.settling);
    this.settling = window.setTimeout(() => {
      void this.runner.moveTo(this.identity());
    }, SETTLED_MS);
    try {
      await this.persist({ settings: this.settings });
    } catch {
      tell(
        "the settings could not be saved; they hold until Obsidian restarts."
      );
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

  private connect(identity: Identity) {
    if (identity.url === "") {
      this.show("set the engine's address");
      return;
    }
    this.show("connecting");
    return connectEngine({
      device: identity.device,
      onHint: () => {
        this.later(0);
      },
      onState: (state) => {
        this.show(state);
        if (state === "connected") {
          this.runner.reachable();
        }
      },
      url: identity.url,
    });
  }

  private later(delay: number) {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.runner.syncNow();
    }, delay);
  }

  /** The next try after a sync that failed, on a timer of its own: typing never puts it off. */
  private retry(delay: number) {
    window.clearTimeout(this.retrying);
    this.retrying = window.setTimeout(() => {
      this.runner.syncNow();
    }, delay);
  }

  private async syncOnce(engine: Engine) {
    this.show("syncing");
    // The identity the connection was opened with, for the whole sync: its state is kept under it.
    const { device, url } = engine;
    const { maxFileBytes, name } = this.settings;
    const key = `${url} ${device}`;
    const sync = createSync({
      again: !this.synced.has(key),
      device: { id: device, name },
      maxFileBytes,
      operation: () => `${device}-${crypto.randomUUID()}`,
      remote: engine.remote,
      store: {
        load: async () =>
          await Promise.resolve(
            stateUnder(this.saved.states, key) ?? emptyState
          ),
        save: async (state: SyncState) => {
          await this.persist({
            states: { ...this.saved.states, [key]: state },
          });
        },
      },
      vault: obsidianVault(this.app.vault),
    });
    try {
      const report = await sync.run();
      this.synced.add(key);
      const waiting =
        report.waiting > 0 ? `, ${report.waiting} waiting for you` : "";
      this.show(`synced${waiting}`);
      if (report.conflicts.length > 0) {
        tell(
          "a note was changed here and elsewhere. Both versions are kept. Run “Show waiting conflicts” to choose which one stays.",
          NOTICE_MS
        );
      }
      if (report.skipped.length > 0) {
        tell(
          `these stay on this device: ${named(report.skipped)}. Each is too large, named like another file but for case, or refused by the vault, which is asked again when it changes and after the next start.`,
          NOTICE_MS
        );
      }
      if (report.notTaken.length > 0) {
        tell(
          `these stay in the vault, not on this device: ${named(report.notTaken)}. Each is larger than this device takes, named in a way the vault or this device refuses, or could not be written here.`,
          NOTICE_MS
        );
      }
      return true;
    } catch (error) {
      // Offline or the engine is away: the files on disk are the queue, so nothing is lost.
      this.show(
        decodeNoFolder(error)._tag === "Some"
          ? "the engine has no vault folder set, will retry"
          : "offline, will retry"
      );
      return false;
    }
  }

  private showConflicts() {
    if (this.runner.connection() === undefined) {
      tell("not connected.");
      return;
    }
    const dialog = new ConflictsModal(this.app, {
      list: async () => await this.conflicts(),
      resolve: async (input) => {
        await this.resolve(input);
      },
    });
    dialog.open();
    // Turned off while it is open, nothing would answer its buttons any more.
    this.register(() => {
      dialog.close();
    });
  }

  /** What waits on the engine; null, and said so, when it does not answer. */
  private async conflicts() {
    try {
      const listed = await this.runner.connection()?.remote.conflicts();
      if (listed !== undefined) {
        return listed.conflicts;
      }
    } catch {
      // Said below, as when there is no connection.
    }
    tell("the engine did not answer. Try again once it is synced.");
    return null;
  }

  /** Settles a conflict on the engine, then syncs so this device takes what was chosen. */
  private async resolve(input: Choices) {
    try {
      await this.runner.connection()?.resolve(input);
    } catch {
      tell(
        "no word whether the choice was taken: the notes may have changed again, or the engine did not answer. The list shows what still waits."
      );
    }
    this.runner.syncNow();
  }
}
