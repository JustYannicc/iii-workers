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
// git), and `~/.config/iii-workers/public-deny` for every checkout on the machine. CI runs the
// built-in rules on the files, the commit messages and the description; the private list exists
// only on a maintainer's machine, so the full check runs there before a push.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { denyRule, flaggedLines } from "./public-patterns.ts";
import type { Source } from "./public-patterns.ts";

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
const extra =
  denyList === undefined
    ? []
    : readFileSync(denyList.file, "utf-8")
        .split("\n")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "" && !entry.startsWith("#"))
        .map(denyRule);
// One line saying which private list was read, so a run without it is visible.
console.log(
  denyList === undefined
    ? "check:public: no private list (CHECK_PUBLIC_DENY, .public-deny or ~/.config/iii-workers/public-deny); built-in rules only"
    : `check:public: private list from ${denyList.shown}, ${extra.length} rules`
);

// The lockfile holds registry URLs and hashes only.
const skipped = new Set(["pnpm-lock.yaml"]);

const fileSource = (file: string): Source | undefined => {
  try {
    // latin1 reads any bytes: a binary file is searched for text in it too.
    return {
      lines: readFileSync(file, "latin1").split(/\n|\0/u),
      name: file,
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
