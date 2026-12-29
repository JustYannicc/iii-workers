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
  /** What waits now; null when the engine did not answer, which it says itself. */
  readonly list: () => Promise<readonly Waiting[] | null>;
  /** Settles one conflict; it says itself when there is no word that it went through. */
  readonly resolve: (input: Choices) => Promise<void>;
}

export class ConflictsModal extends Modal {
  private readonly owner: ConflictsOwner;
  /** What the person picked, kept while the list is drawn again: by conflict and path. */
  private readonly picked = new Map<string, Keep>();

  constructor(app: App, owner: ConflictsOwner) {
    super(app);
    this.owner = owner;
  }

  override async onOpen() {
    this.setTitle("Notes changed on two sides");
    await this.draw();
  }

  /** Draws the list as it is now: settling one change can alter what another is about. */
  private async draw(chosen = false) {
    const waiting = await this.owner.list();
    if (waiting === null || (chosen && waiting.length === 0)) {
      this.close();
      return;
    }
    this.contentEl.empty();
    this.contentEl.createEl("p", {
      text:
        waiting.length === 0
          ? "Nothing waits."
          : "Choose which version of each note stays. The other one is kept in the vault's history.",
    });
    for (const each of waiting) {
      this.show(each);
    }
  }

  private show({ author, conflict, missing, paths, time }: Waiting) {
    const group = this.contentEl.createDiv();
    const picked = (path: string) => `${conflict} ${path}`;
    new Setting(group)
      .setName(`Change by ${author}, ${when(time)}`)
      .setHeading();
    if (paths.length === 0) {
      group.createEl("p", { text: "It clashes with nothing any more." });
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
          .setValue(this.picked.get(picked(path)) ?? "vault")
          .onChange((value) => {
            this.picked.set(
              picked(path),
              value === "write" ? "write" : "vault"
            );
          })
      );
    }
    new Setting(group).addButton((button) =>
      button
        .setButtonText(paths.length === 0 ? "Take it" : "Keep these")
        .setCta()
        .onClick(async () => {
          button.setDisabled(true);
          await this.owner.resolve({
            choices: paths.map((path) => ({
              keep: this.picked.get(picked(path)) ?? "vault",
              path,
            })),
            conflict,
          });
          await this.draw(true);
        })
    );
  }
}
