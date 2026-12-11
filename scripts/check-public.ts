// Fail when something about to be public holds what points at one particular machine, network
// or person, or at how the work was organised: a tailnet or private name or address, a machine's
// host name, a home directory, a key, a credential, an email address, review talk, a plan, a
// thread link. See public-patterns.ts for the rules.
//   pnpm check:public                     every file git does not ignore
//   pnpm check:public <file>…             these files only (a commit hook passes the staged ones)
//   pnpm check:public --text <file|->     a text: a commit message, a pull request's description
//   pnpm check:public --commits <range>   the messages of the commits in a git range
// What is private to one person (their name, their machines' names) cannot be written here without
// publishing it. It lives in a list outside the repository, one literal or /regex/ per line, read
// from the first of: the file CHECK_PUBLIC_DENY names, `.public-deny` in this checkout (ignored by
// git), and `~/.config/iii-workers/public-deny` for every checkout on the machine. A line may end
// with globs of files it does not apply to, `/regex/i !workers/one/** !docs/one.md`, for a word
// that is private in general but belongs in a few files; text (--text, --commits) is always
// checked against the whole rule. public-deny.ts has the syntax. CI runs the
// built-in rules on the files, the commit messages and the description; the private list exists
// only on a maintainer's machine, so the full check runs there before a push.
import { isUtf8 } from "node:buffer";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { denyRule } from "./public-deny.ts";
import { flaggedLines } from "./public-patterns.ts";
import type { Source } from "./public-patterns.ts";
import type { Rule } from "./public-rule.ts";

// Lines that match on purpose: the exact line, and why it is harmless.
const allowed = [
  {
    file: "AGENTS.md",
    // check-public: allow-next-line the allowed line itself, quoted
    line: "On the maintainer's machine they are in `~/Desktop/Personal_Projects/iii-private`; read its `AGENTS.md` first when it exists.",
    why: "a folder under some home directory, not whose; nothing in it is reachable from here",
  },
];

const DENY_LISTS = [
  ...(process.env.CHECK_PUBLIC_DENY === undefined
    ? []
    : [{ file: process.env.CHECK_PUBLIC_DENY, shown: "CHECK_PUBLIC_DENY" }]),
  { file: ".public-deny", shown: ".public-deny" },
  {
    file: path.join(homedir(), ".config/iii-workers/public-deny"),
    shown: "~/.config/iii-workers/public-deny",
  },
];
// A list named on purpose that is not there is a mistake, not a reason to read another one.
if (
  process.env.CHECK_PUBLIC_DENY !== undefined &&
  !existsSync(process.env.CHECK_PUBLIC_DENY)
) {
  console.error(
    `check:public: CHECK_PUBLIC_DENY names ${process.env.CHECK_PUBLIC_DENY}, which does not exist. Fix: point it at the private list, or unset it.`
  );
  process.exit(2);
}
const denyList = DENY_LISTS.find(({ file }) => existsSync(file));
const extra: Rule[] = [];
const unreadable: string[] = [];
for (const [index, line] of (denyList === undefined
  ? []
  : readFileSync(denyList.file, "utf-8").split("\n")
).entries()) {
  const entry = line.trim();
  if (entry === "" || entry.startsWith("#")) {
    continue;
  }
  try {
    extra.push(denyRule(entry));
  } catch (error) {
    unreadable.push(
      `check:public: ${denyList?.shown}:${index + 1}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}
// A rule that cannot be read must not pass as a wider allow, or as no rule at all.
if (unreadable.length > 0) {
  console.error(`${unreadable.join("\n")}\nFix: correct these lines.`);
  process.exit(2);
}
// One line saying which private list was read, so a run without it is visible.
console.log(
  denyList === undefined
    ? "check:public: no private list (CHECK_PUBLIC_DENY, .public-deny or ~/.config/iii-workers/public-deny); built-in rules only"
    : `check:public: private list from ${denyList.shown}, ${extra.length} rules`
);

// Files are named from the checkout root, wherever the check runs, as exemptions are written.
const root = (() => {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return process.cwd();
  }
})();

// The lockfile holds registry URLs and hashes only.
const skipped = new Set(["pnpm-lock.yaml"]);

const fileSource = (file: string): Source | undefined => {
  try {
    // Text as UTF-8, so a rule with letters beyond ASCII matches; anything else as latin1, which
    // reads any bytes, so a binary file is searched for text in it too.
    const bytes = readFileSync(file);
    return {
      lines: bytes.toString(isUtf8(bytes) ? "utf-8" : "latin1").split(/\n|\0/u),
      name: path
        .relative(realpathSync(root), realpathSync(file))
        .replaceAll("\\", "/"),
      text: false,
    };
  } catch {
    // Listed but gone from the working tree (deleted, not yet committed).
    return undefined;
  }
};

const textSource = (name: string, content: string): Source => ({
  lines: content.split("\n"),
  name,
  text: true,
});

const commitSources = (range: string): Source[] =>
  execFileSync("git", ["log", "--format=%H%x00%B%x01", range], {
    encoding: "utf-8",
  })
    .split("\u0001")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map((entry) => {
      const [sha = "", message = ""] = entry.split("\0");
      return textSource(`commit ${sha.slice(0, 8)}`, message);
    });

const sources = (args: readonly string[]): Source[] => {
  const [mode, value] = args;
  if (mode === "--text") {
    const from = value ?? "-";
    return [
      textSource(
        from === "-" ? "text" : from,
        readFileSync(from === "-" ? 0 : from, "utf-8")
      ),
    ];
  }
  if (mode === "--commits") {
    return commitSources(value ?? "origin/main..HEAD");
  }
  // Tracked files and the ones about to be added: everything git does not ignore.
  const files =
    args.length > 0
      ? [...args]
      : execFileSync(
          "git",
          ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
          { encoding: "utf-8" }
        ).split("\0");
  return files
    .filter((file) => file !== "" && !skipped.has(file))
    .flatMap((file) => fileSource(file) ?? []);
};

const flagged = sources(process.argv.slice(2)).flatMap((source) =>
  flaggedLines(source, extra, (name, line) =>
    allowed.some((entry) => entry.file === name && entry.line === line)
  )
);

if (flagged.length > 0) {
  console.error("This repository is public. These lines look private:\n");
  console.error(flagged.join("\n"));
  console.error(
    "\nFix: reword each line so it says what the code or the change does, without the quoted words. In a commit message or a pull request's title or description, rewording is the only fix."
  );
  process.exit(1);
}
