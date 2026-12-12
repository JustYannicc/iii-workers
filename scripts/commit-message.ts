// The commit-msg hook's public check, on the message as git will record it. The prepare-commit-msg
// hook records where the message came from (git passes that to it alone): from `-m` or `-F` the
// message is kept whole, `#` lines included; through an editor git drops its comment lines, and
// everything below the scissors line of `git commit -v` is the diff, not the message. When the
// record is missing, or git is set to comment or clean up differently, the whole message is
// checked as written.
//   node scripts/commit-message.ts record <source>    (prepare-commit-msg)
//   node scripts/commit-message.ts check <file>       (commit-msg)
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const SCISSORS = /^# -+ >8 -+$/u;
/** The first line of the comment git writes into a message it opens in the editor. */
const EDITOR_COMMENT = "# Please enter the commit message for your changes.";
/** Sources from which git opens the editor and drops comment lines; `message` is -m or -F. */
const EDITED = new Set(["none", "template", "commit", "merge", "squash"]);

const git = (args: readonly string[]) =>
  spawnSync("git", args, { encoding: "utf-8" });

/** Where the source of the commit being made is kept: this worktree's own git directory. */
const sourceFile = () =>
  path.join(
    execFileSync("git", ["rev-parse", "--git-dir"], {
      encoding: "utf-8",
    }).trim(),
    "commit-message-source"
  );

/** What lefthook passes when git gives no source: nothing, or its own placeholder. */
export const sourceOf = (argument: string): string =>
  argument === "" || argument === "{2}" ? "none" : argument;

/** Git's settings that change what it drops from a message. */
export interface Cleanup {
  /** `core.commentChar`, empty when unset. */
  readonly commentChar: string;
  /** `commit.cleanup`, empty when unset. */
  readonly cleanup: string;
}

/** Both settings unset: git's defaults. */
const UNSET: Cleanup = { cleanup: "", commentChar: "" };

/**
 * The message git will record, from the file it hands commit-msg, where the message came from
 * (undefined when nothing was recorded) and git's cleanup settings.
 */
export const recorded = (
  text: string,
  source: string | undefined,
  settings: Cleanup = UNSET
): string => {
  const defaults =
    (settings.commentChar === "" || settings.commentChar === "#") &&
    (settings.cleanup === "" ||
      settings.cleanup === "default" ||
      settings.cleanup === "strip");
  if (!defaults || source === undefined) {
    return text;
  }
  const lines = text.split("\n");
  const scissors = lines.findIndex((line) => SCISSORS.test(line));
  const kept = scissors === -1 ? lines : lines.slice(0, scissors);
  const edited = EDITED.has(source) || lines.includes(EDITOR_COMMENT);
  return (edited ? kept.filter((line) => !line.startsWith("#")) : kept).join(
    "\n"
  );
};

if (import.meta.main) {
  const [command, argument = ""] = process.argv.slice(2);
  if (command === "record") {
    writeFileSync(sourceFile(), sourceOf(argument));
  } else if (command === "check") {
    const where = sourceFile();
    const source = existsSync(where) ? readFileSync(where, "utf-8") : undefined;
    // Read once: a later commit records its own source and never sees this one's.
    rmSync(where, { force: true });
    const settings = {
      cleanup: git(["config", "--get", "commit.cleanup"]).stdout.trim(),
      commentChar: git(["config", "--get", "core.commentChar"]).stdout.trim(),
    };
    const checked = spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "check-public.ts"), "--text", "-"],
      {
        input: recorded(readFileSync(argument, "utf-8"), source, settings),
        stdio: ["pipe", "inherit", "inherit"],
      }
    );
    process.exit(checked.status ?? 1);
  }
}
