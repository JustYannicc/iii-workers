// Proves on a real Obsidian that a note erased for good stays away: two made-up vaults in one
// Obsidian without a screen, each with the built plugin, and the worker as a process that is killed
// in the middle of the erasing and started again. Never point it at a real vault.
//   pnpm engine; pnpm --filter obsidian build:plugin; then, with OBSIDIAN naming the program:
//   node --import ../../scripts/engine-check.ts --env-file=../../.env live/real-app.ts
import { execFileSync, spawn } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { Schema } from "effect";
import { registerWorker } from "iii-browser-sdk";

import { until, windowsOf } from "./obsidian-window.ts";
import type { ObsidianWindow } from "./obsidian-window.ts";

const url = process.env.III_URL ?? "";
const obsidian = process.env.OBSIDIAN ?? "";
const PORT = 9333;
const PLUGIN = "iii-vault-sync";

const base = mkdtempSync(nodePath.join(tmpdir(), "real-obsidian-"));
const at = (...names: string[]) => nodePath.join(base, ...names);
const textAt = (vault: string, path: string) =>
  existsSync(at(vault, path)) ? readFileSync(at(vault, path), "utf-8") : null;

const report: string[] = [];
const check = (what: string, isSo: boolean) => {
  report.push(`${isSo ? "OK  " : "FAIL"} ${what}`);
};

// Two vaults, as two devices: each has the plugin, and the plugin the engine's address.
for (const vault of ["laptop", "phone"]) {
  const plugin = at(vault, ".obsidian", "plugins", PLUGIN);
  mkdirSync(plugin, { recursive: true });
  cpSync("plugin/dist", plugin, { recursive: true });
  writeFileSync(
    nodePath.join(plugin, "data.json"),
    JSON.stringify({ settings: { device: vault, name: vault, url } })
  );
  writeFileSync(
    at(vault, ".obsidian", "community-plugins.json"),
    JSON.stringify([PLUGIN])
  );
  writeFileSync(
    at(vault, ".obsidian", "app.json"),
    JSON.stringify({ trashOption: "local" })
  );
}
mkdirSync(at("profile"));
mkdirSync(at("server"));
writeFileSync(
  at("profile", "obsidian.json"),
  JSON.stringify({
    vaults: {
      aaaaaaaaaaaaaaaa: { open: true, path: at("laptop"), ts: 1 },
      bbbbbbbbbbbbbbbb: { open: true, path: at("phone"), ts: 2 },
    },
  })
);

const logged = (name: string) => {
  const file = openSync(at(`${name}.log`), "a");
  return ["ignore", file, file] as const;
};
const startWorker = () =>
  spawn(
    process.execPath,
    ["--import", "../../scripts/engine-check.ts", "src/index.ts"],
    { stdio: [...logged("worker")] }
  );

const git = (...args: string[]) =>
  execFileSync("git", ["-C", at("server"), ...args], { encoding: "utf-8" });
/** The ids of every text in the repository that holds the made-up password. */
const holding = () =>
  git(
    "cat-file",
    "--batch-all-objects",
    "--batch-check=%(objecttype) %(objectname)"
  )
    .split("\n")
    .flatMap((line) => (line.startsWith("blob ") ? [line.slice(5)] : []))
    .filter((id) => git("cat-file", "blob", id).includes("hunter"));

const sdk = registerWorker(url, { workerName: "real-app-proof" });
const Bin = Schema.Struct({
  notes: Schema.Array(
    Schema.Struct({
      by: Schema.String,
      goes: Schema.NullOr(Schema.String),
      path: Schema.String,
      versions: Schema.Int,
    })
  ),
});
const binNow = async () =>
  Schema.decodeUnknownSync(Bin)(
    await sdk.call({ function_id: "obsidian::bin::list", payload: {} })
  ).notes;

const quoted = (value: string) => JSON.stringify(value);
const create = async (shown: ObsidianWindow, path: string, text: string) => {
  await shown.run(`app.vault.create(${quoted(path)}, ${quoted(text)})`);
};
const edit = async (shown: ObsidianWindow, path: string, text: string) => {
  await shown.run(
    `app.vault.modify(app.vault.getAbstractFileByPath(${quoted(path)}), ${quoted(text)})`
  );
};
/** Answers the question whether the vault's author is trusted, until the plugin runs. */
const pluginRuns = async (shown: ObsidianWindow) => {
  await until(
    "the plugin to run",
    async () =>
      await shown.ask(
        Schema.Boolean,
        `(() => {
          [...document.querySelectorAll(".modal button")]
            .find((button) => /trust author/i.test(button.innerText))?.click();
          return Boolean(app.plugins?.plugins?.[${quoted(PLUGIN)}]);
        })()`
      ),
    60
  );
};

let worker = startWorker();
/** The worker, gone without a word. */
const stopped = async () => {
  worker.kill("SIGKILL");
  await until("the worker to be dead", () => worker.signalCode !== null);
};
const app = spawn(
  obsidian,
  [
    "--no-sandbox",
    "--ozone-platform=headless",
    "--disable-gpu",
    `--user-data-dir=${at("profile")}`,
    "--remote-debugging-address=127.0.0.1",
    `--remote-debugging-port=${PORT}`,
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
  ],
  { stdio: [...logged("obsidian")] }
);

try {
  await until("the settings entry", async () => {
    try {
      await sdk.call({
        function_id: "configuration::set",
        payload: { id: "obsidian", value: { folder: at("server") } },
      });
      return true;
    } catch {
      // Not there before the worker has started.
      return false;
    }
  });
  let windows = new Map<string, ObsidianWindow>();
  await until(
    "both windows",
    async () => {
      try {
        windows = await windowsOf(PORT);
      } catch {
        // Obsidian is still starting.
        return false;
      }
      return windows.has("laptop") && windows.has("phone");
    },
    60
  );
  const laptop = windows.get("laptop");
  const phone = windows.get("phone");
  if (laptop === undefined || phone === undefined) {
    throw new Error("a window is missing");
  }
  await pluginRuns(laptop);
  await pluginRuns(phone);

  // A note with two versions, on both devices and in the vault.
  await create(laptop, "Secret.md", "password hunter-1\n");
  await until(
    "the note on the phone",
    () => textAt("phone", "Secret.md") !== null,
    60
  );
  await edit(laptop, "Secret.md", "password hunter-2\n");
  await until(
    "its second version on the phone",
    () => textAt("phone", "Secret.md") === "password hunter-2\n"
  );
  check("a note goes from one Obsidian to the other", true);

  // The phone is away. The note changes in the folder itself, and the worker dies between recording
  // that and landing it: main is put back to where it was then.
  await phone.run(`app.plugins.disablePlugin(${quoted(PLUGIN)})`);
  const landed = git("rev-parse", "main").trim();
  writeFileSync(at("server", "Secret.md"), "password hunter-3\n");
  await until(
    "the change made in the folder to be a version",
    () => git("rev-parse", "main").trim() !== landed
  );
  await stopped();
  git("update-ref", "refs/heads/main", landed);
  worker = startWorker();
  await until(
    "the recorded change on the laptop",
    () => textAt("laptop", "Secret.md") === "password hunter-3\n",
    90
  );
  check("a change recorded and not landed lands after the start", true);

  // The person deletes the note in Obsidian on the laptop.
  await laptop.run(
    `app.fileManager.trashFile(app.vault.getAbstractFileByPath("Secret.md"))`
  );
  await until(
    "the note to leave the vault",
    () => textAt("server", "Secret.md") === null
  );
  const [row] = await binNow();
  check(
    "deleted in Obsidian it is in the bin, by the device, and goes by itself",
    row?.path === "Secret.md" &&
      row.by === "device" &&
      row.goes !== null &&
      row.versions === 3
  );

  // The erasing is cut short: its list is written, and the worker dies before a text is gone.
  const time = new Date().toISOString();
  appendFileSync(
    at("server", ".git", "obsidian-erased"),
    holding()
      .map((id) => `${id} ${time}\n`)
      .join("")
  );
  await stopped();
  check(
    "killed in the middle, the texts are still there",
    holding().length === 3
  );
  writeFileSync(at("server", "By hand.md"), "written while it was dead\n");
  worker = startWorker();
  await until("the texts to go", () => holding().length === 0, 60);
  check("started again, the worker erases them by itself", true);
  await until(
    "the note written by hand on the laptop",
    () => textAt("laptop", "By hand.md") !== null,
    90
  );
  check("a note written while the worker was dead arrives in Obsidian", true);

  // The phone comes back with the erased note and one of its own.
  await create(phone, "From the phone.md", "made while away\n");
  await phone.run(`app.plugins.enablePlugin(${quoted(PLUGIN)})`);
  await until(
    "the phone's own note on the laptop",
    () => textAt("laptop", "From the phone.md") !== null,
    90
  );
  await until(
    "the erased note to leave the phone",
    () => textAt("phone", "Secret.md") === null,
    60
  );
  check(
    "the phone that was away does not bring the erased note back",
    holding().length === 0 &&
      textAt("server", "Secret.md") === null &&
      textAt("laptop", "Secret.md") === null
  );
  check(
    "it is in the phone's own bin, which only the person empties",
    readdirSync(at("phone", ".trash")).some((name) => name.includes("Secret"))
  );
  const left = await binNow();
  check("the vault's bin is empty", left.length === 0);
  await edit(laptop, "From the phone.md", "changed after all that\n");
  await until(
    "a later change on the phone",
    () => textAt("phone", "From the phone.md") === "changed after all that\n"
  );
  check("and everything goes on as before", true);
} catch (error) {
  check(
    error instanceof Error ? error.message : "something else failed",
    false
  );
  for (const name of ["worker", "obsidian"]) {
    report.push(readFileSync(at(`${name}.log`), "utf-8").slice(-2500));
  }
} finally {
  worker.kill();
  app.kill();
  await sdk.shutdown();
}
process.stdout.write(`${report.join("\n")}\n`);
rmSync(base, { force: true, recursive: true });
process.exit(report.some((line) => line.startsWith("FAIL")) ? 1 : 0);
