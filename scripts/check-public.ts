// Fail when a tracked file holds something that points at one particular machine, network or
// person: a tailnet or private name or address, a machine's host name, a home directory, a key,
// a credential, an email address. See public-patterns.ts for the rules.
//   pnpm check:public
// The maintainer's own host names cannot be written here without publishing them: put them, one
// literal or /regex/ per line, in the untracked file CHECK_PUBLIC_DENY names (default
// `.public-deny`, which .gitignore covers).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

import { allowedByMarker, denyRule, problems } from "./public-patterns.ts";

// Lines that match on purpose: the exact line, and why it is harmless.
const allowed = [
  {
    file: "AGENTS.md",
    // check-public: allow-next-line the allowed line itself, quoted
    line: "On the maintainer's machine they are in `~/Desktop/Personal_Projects/iii-private`; read its `AGENTS.md` first when it exists.",
    why: "a folder under some home directory, not whose; nothing in it is reachable from here",
  },
];

const denyFile = process.env.CHECK_PUBLIC_DENY ?? ".public-deny";
const extra = existsSync(denyFile)
  ? readFileSync(denyFile, "utf-8")
      .split("\n")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== "" && !entry.startsWith("#"))
      .map(denyRule)
  : [];

// The lockfile holds registry URLs and hashes only.
const skipped = new Set(["pnpm-lock.yaml"]);
// Tracked files and the ones about to be added: everything git does not ignore.
const files = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  { encoding: "utf-8" }
)
  .split("\0")
  .filter((file) => file !== "" && !skipped.has(file));

const flagged: string[] = [];
for (const file of files) {
  let text: string;
  try {
    // latin1 reads any bytes: a binary file is searched for text in it too.
    text = readFileSync(file, "latin1");
  } catch {
    // Listed but gone from the working tree (deleted, not yet committed).
    continue;
  }
  const lines = text.split(/\n|\0/u);
  for (const [index, line] of lines.entries()) {
    if (
      allowedByMarker(lines, index) ||
      allowed.some((entry) => entry.file === file && entry.line === line.trim())
    ) {
      continue;
    }
    const why = problems(line, extra);
    if (why.length > 0) {
      flagged.push(`${file}:${index + 1}: (${why.join(", ")}) ${line.trim()}`);
    }
  }
}

if (flagged.length > 0) {
  console.error("This repository is public. These lines look private:\n");
  console.error(flagged.join("\n"));
  console.error(
    "\nIf a line is public after all (a real service's public address, say), mark it with a reason:\n  `check-public: allow <reason>` at the end of the line, or\n  `check-public: allow-next-line <reason>` in a comment on the line before."
  );
  process.exit(1);
}
