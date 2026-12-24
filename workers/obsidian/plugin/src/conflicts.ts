// Where a person settles what changed on two sides: each waiting change with its notes, and for
// each note whose version to keep. Nothing is lost by a choice: both versions stay in the vault's
// history, and the version not chosen can be brought back from there.
import { Modal, Setting } from "obsidian";
import type { App } from "obsidian";

import type { Choices, Waiting } from "./types.ts";

type Keep = Choices["choices"][number]["keep"];

/** A note that met a folder of its name goes by `Plan.md~<commit>`; a person knows it as `Plan.md`. */
const named = (path: string) => path.replace(/~[0-9a-f]{40}$/u, "");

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

  private show({ author, conflict, missing, paths, time }: Waiting) {
    const { contentEl } = this;
    const theirs = `${author}, ${when(time)}`;
    const keep = new Map<string, Keep>(paths.map((path) => [path, "vault"]));
    const group = contentEl.createDiv();
    new Setting(group).setName(`Change by ${theirs}`).setHeading();
    if (paths.length === 0) {
      group.createEl("p", { text: "Nothing in it clashes any more." });
    }
    for (const path of paths) {
      new Setting(group).setName(named(path)).addDropdown((choice) =>
        choice
          .addOptions({
            vault: missing.vault.includes(path)
              ? "Without the note, as in the vault"
              : "Keep the vault's version",
            write: missing.write.includes(path)
              ? `Without the note, as ${author} has it`
              : `Keep the version by ${author}`,
          })
          .setValue("vault")
          .onChange((value) => {
            keep.set(path, value === "write" ? "write" : "vault");
          })
      );
    }
    new Setting(group).addButton((button) =>
      button
        .setButtonText(paths.length === 0 ? "Take it" : "Keep these")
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
