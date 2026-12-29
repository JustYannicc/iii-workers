// The plugin's settings page: where the engine is, and how this device is named in the vault.
import { PluginSettingTab, Setting } from "obsidian";
import type { App, Plugin } from "obsidian";

export interface Settings {
  /** The engine's address, such as wss://engine.example.com/. */
  readonly url: string;
  readonly device: string;
  readonly name: string;
  readonly maxFileBytes: number;
}

/** What a device id may be: the vault's own rule for it. */
export const DEVICE = /^[a-z0-9][a-z0-9-]{0,39}$/u;

export interface SettingsOwner {
  /** The current settings, read each time the page is drawn. */
  readonly settings: () => Settings;
  readonly update: (change: Partial<Settings>) => Promise<void>;
}

export class SyncSettings extends PluginSettingTab {
  private readonly owner: SettingsOwner;

  constructor(app: App, plugin: Plugin, owner: SettingsOwner) {
    super(app, plugin);
    this.owner = owner;
  }

  override display() {
    const { containerEl, owner } = this;
    containerEl.empty();
    const settings = owner.settings();
    const address = new Setting(containerEl)
      .setName("Engine address")
      .setDesc("The engine's address, such as wss://engine.example.com/.");
    address.addText((text) =>
      text.setValue(settings.url).onChange(async (url) => {
        await owner.update({ url: url.trim() });
      })
    );
    const name = new Setting(containerEl)
      .setName("Device name")
      .setDesc(
        "How this device appears in the vault's history and device list."
      );
    name.addText((text) =>
      text.setValue(settings.name).onChange(async (value) => {
        await owner.update({ name: value.trim() || settings.name });
      })
    );
    const id = new Setting(containerEl)
      .setName("Device id")
      .setDesc(
        "Lowercase letters, digits and dashes. Change it only to set this device up again."
      );
    id.addText((text) =>
      text.setValue(settings.device).onChange(async (device) => {
        if (DEVICE.test(device)) {
          await owner.update({ device });
        }
      })
    );
  }
}
