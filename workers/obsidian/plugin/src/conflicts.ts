// Where a person settles what changed on two sides: each waiting change with its notes, and for
// each note whose version to keep. Nothing is lost by a choice: both versions stay in the vault's
// history, and the version not chosen can be brought back from there.
import { Modal, Setting } from "obsidian";
import type { App } from "obsidian";

import type { Choices, Waiting } from "./types.ts";

type Keep = Choices["choices"][number]["keep"];

/** `2026-12-24T18:05:14+01:00` as the device writes a time. */
const when = (time: string) => new Date(time).toLocaleString();

export interface ConflictsOwner {
  readonly waiting: readonly Waiting[];
  /** Settles one conflict; it says itself when that failed, and answers whether it went through. */
  readonly resolve: (input: Choices) => Promise<boolean>;
}

export class ConflictsModal extends Modal {
  private readonly owner: ConflictsOwner;

  constructor(app: App, owner: ConflictsOwner) {
    super(app);
    this.owner = owner;
  }

  override onOpen() {
    this.setTitle("Notes changed on two sides");
    if (this.owner.waiting.length === 0) {
      this.contentEl.createEl("p", { text: "Nothing waits." });
      return;
    }
    this.contentEl.createEl("p", {
      text: "Choose which version of each note stays. The other one is kept in the vault's history.",
    });
    for (const waiting of this.owner.waiting) {
      this.show(waiting);
    }
  }

  private show({ author, conflict, paths, time }: Waiting) {
    const { contentEl } = this;
    const theirs = `${author}, ${when(time)}`;
    const keep = new Map<string, Keep>(paths.map((path) => [path, "vault"]));
    const group = contentEl.createDiv();
    new Setting(group).setName(`Change by ${theirs}`).setHeading();
    for (const path of paths) {
      new Setting(group).setName(path).addDropdown((choice) =>
        choice
          .addOptions({
            vault: "Keep the vault's version",
            write: `Keep the version by ${author}`,
          })
          .setValue("vault")
          .onChange((value) => {
            keep.set(path, value === "write" ? "write" : "vault");
          })
      );
    }
    new Setting(group).addButton((button) =>
      button
        .setButtonText("Keep these")
        .setCta()
        .onClick(async () => {
          button.setDisabled(true);
          const settled = await this.owner.resolve({
            choices: [...keep].map(([path, chosen]) => ({
              keep: chosen,
              path,
            })),
            conflict,
          });
          button.setDisabled(false);
          if (settled) {
            group.remove();
          }
          if (contentEl.querySelector("button") === null) {
            this.close();
          }
        })
    );
  }
}
