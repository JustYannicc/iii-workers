// Fail when something about to be public holds what points at one particular machine, network
// or person, or at how the work was organised: a tailnet or private name or address, a machine's
// host name, a home directory, a key, a credential, an email address, review talk, a plan, a
// thread link. See public-patterns.ts for the rules.
//   pnpm check:public                     every file of the commit HEAD names, and every blob a
//                                         commit since its merge base with origin/main added (CI)
//   pnpm check:public --since <ref>       the same, from the merge base with <ref>
//   pnpm check:public --commit <rev>      the same for that commit
//   pnpm check:public --since <ref> --by-hand
//                                         only a pin the merge base lacks or has changed
//   pnpm check:public --staged [<file>…] [--since <ref>]
//                                         every file of the index, or these paths, as they
//                                         would be committed (the commit hook passes its staged
//                                         files; a bare list of files means the same). A normal
//                                         file check reads with exact head pins; --by-hand reports
//                                         any pin the merge base lacks or has changed.
//   pnpm check:public --text <file|->     a text: a commit message, a pull request's description
//   pnpm check:public --commits <range>   the messages, authors and committers of the commits in a
//                                         git range
// What is private to one person (their name, their machines' names) cannot be written here without
// publishing it. It lives in a list outside the repository, one literal or /regex/ per line, read
// from the first of: the file CHECK_PUBLIC_DENY names, `.public-deny` in this checkout (ignored by
// git), and `~/.config/iii-workers/public-deny` for every checkout on the machine. A line may end
// with globs of files it does not apply to, `/regex/i !workers/one/** !docs/one.md`, for a word
// that is private in general but belongs in a few files; text (--text, --commits) is always
// checked against the whole rule. public-deny.ts has the syntax. CI runs the
// built-in rules on the files, the commit messages and the description; the private list exists
// only on a maintainer's machine, so the full check runs there before a push.
// Files are read from git's objects, never the working tree (public-sources.ts): what is checked is
// what is committed, byte for byte, under the path git records. A third-party file is read without
// the built-in rules its digest pin names (pins.ts) only while its path and bytes are exactly the
// pinned ones. The normal check uses exact head pins; --by-hand compares pins with the merge base.
// With no origin/main (and no --since) there is no merge base and no by-hand pin comparison.
// The text modes import nothing but Node, so CI's text job runs them with no install; the modules
// for files are imported only when files are read.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { PIN_BY_HAND } from "./by-hand-messages.ts";
import { denyRule } from "./public-deny.ts";
import { flaggedLines } from "./public-patterns.ts";
import type { Source } from "./public-patterns.ts";
import type { Rule } from "./public-rule.ts";
import type { Files, From } from "./public-sources.ts";
import { readings } from "./public-text.ts";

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

// git is run from the checkout's root, reached by a relative path (`../..`), so the checkout's own
// folder name is never decoded or re-encoded on the way.
const checkout = () => {
  const cdup = execFileSync("git", ["rev-parse", "--show-cdup"], {
    encoding: "utf-8",
  }).trim();
  return {
    // What a path given on the command line is relative to: the folder the check runs in.
    prefix: execFileSync("git", ["rev-parse", "--show-prefix"], {
      encoding: "utf-8",
    }).trim(),
    root: path.resolve(cdup === "" ? "." : cdup),
  };
};

const textSources = (name: string, bytes: Buffer): Source[] =>
  readings(bytes).map((lines) => ({ lines, name, text: true }));

/**
 * The messages of the commits in `range`, each split from the next at the NUL git puts there, and
 * each commit's author and committer, which GitHub shows beside it. Those are read with the
 * built-in rules alone: they name whoever made the commit, whose own name the private list holds.
 */
const commitSources = (range: string): Source[] => {
  const log = spawnSync(
    "git",
    [
      "log",
      "-z",
      "--format=%H%n%an <%ae>%n%cn <%ce>%n%B",
      "--end-of-options",
      range,
    ],
    { maxBuffer: 256 * 1024 * 1024 }
  );
  if (log.status !== 0) {
    console.error(
      `check:public: git log ${range}: ${log.stderr.toString("utf-8").trim()}`
    );
    process.exit(2);
  }
  return log.stdout
    .toString("latin1")
    .split("\0")
    .filter((entry) => entry.trim() !== "")
    .flatMap((entry) => {
      const [sha = "", author = "", committer = "", ...message] =
        entry.split("\n");
      const name = `commit ${sha.slice(0, 8)}`;
      return [
        ...textSources(name, Buffer.from(message.join("\n"), "latin1")),
        ...readings(Buffer.from(`${author}\n${committer}`, "latin1")).map(
          (lines) => ({
            builtInOnly: true,
            lines,
            name: `${name} (author, committer)`,
            text: true,
          })
        ),
      ];
    });
};

/** The commit `rev` names, or nothing when it names none. */
const resolved = (root: string, rev: string): string | undefined => {
  const run = spawnSync(
    "git",
    ["rev-parse", "--verify", "--quiet", "--end-of-options", `${rev}^{commit}`],
    { cwd: root, encoding: "utf-8" }
  );
  return run.status === 0 ? run.stdout.trim() : undefined;
};

/**
 * Where `tip` left `ref`, or `null` when there is no such place: `ref` names nothing (a clone that
 * never fetched origin), or the two share no history.
 */
const mergeBaseOf = (root: string, tip: string, ref: string): string | null => {
  const at = resolved(root, ref);
  const from = resolved(root, tip);
  if (at === undefined || from === undefined) {
    return null;
  }
  const run = spawnSync("git", ["merge-base", "--end-of-options", from, at], {
    cwd: root,
    encoding: "utf-8",
  });
  return run.status === 0 ? run.stdout.trim() : null;
};

const fileMode = async (
  from: (fromRoot: (file: string) => string) => {
    readonly from: From;
    readonly tip: string;
    readonly since?: string;
  },
  trustChangedPins: boolean
): Promise<Files> => {
  const { prefix, root } = checkout();
  /** A path given on the command line, from the checkout's root, as git names it. */
  const fromRoot = (file: string): string =>
    path.posix.normalize(
      path.isAbsolute(file)
        ? path.relative(root, file).split(path.sep).join("/")
        : `${prefix}${file.split(path.sep).join("/")}`
    );
  const chosen = from(fromRoot);
  if (
    chosen.since !== undefined &&
    resolved(root, chosen.since) === undefined
  ) {
    console.error(
      `check:public: --since ${chosen.since} names no commit. Fix: fetch it, or name another.`
    );
    process.exit(2);
  }
  const base = mergeBaseOf(root, chosen.tip, chosen.since ?? "origin/main");
  const { fileSources } = await import("./public-sources.ts");
  const files = fileSources(root, chosen.from, base, { trustChangedPins });
  console.log(
    {
      adopting: `check:public: the merge base ${base?.slice(0, 8)} has no scripts/pinned-files.json, so pins are being adopted and this change's own are read`,
      "merge base": `check:public: pins as the merge base ${base?.slice(0, 8)} has them`,
      none: "check:public: no merge base with origin/main (fetch it, or pass --since <ref>), so no pin is trusted",
    }[files.pinsFrom]
  );
  return files;
};

const sources = async (
  args: readonly string[],
  trustChangedPins: boolean
): Promise<Files> => {
  const [mode, value] = args;
  if (mode === "--text") {
    const from = value ?? "-";
    return {
      pinsFrom: "none",
      pinSuppressions: [],
      problems: [],
      sources: textSources(
        from === "-" ? "text" : from,
        readFileSync(from === "-" ? 0 : from)
      ),
    };
  }
  if (mode === "--commits") {
    return {
      pinsFrom: "none",
      pinSuppressions: [],
      problems: [],
      sources: commitSources(value ?? "origin/main..HEAD"),
    };
  }
  if (mode === "--commit") {
    const tip = value ?? "HEAD";
    return await fileMode(
      () => ({ from: { commit: tip }, tip }),
      trustChangedPins
    );
  }
  if (mode === "--since") {
    return await fileMode(
      () => ({
        from: { commit: "HEAD" },
        since: value ?? "origin/main",
        tip: "HEAD",
      }),
      trustChangedPins
    );
  }
  if (mode === "--staged") {
    // Files named on their own (the commit hook's staged files): their staged bytes.
    const sinceAt = args.indexOf("--since", 1);
    const since = sinceAt === -1 ? undefined : args[sinceAt + 1];
    if (
      sinceAt !== -1 &&
      (since === undefined || args.length !== sinceAt + 2)
    ) {
      console.error(
        "Usage: pnpm check:public --staged [<file>…] [--since <ref>]"
      );
      process.exit(2);
    }
    const paths = args.slice(1, sinceAt === -1 ? undefined : sinceAt);
    return await fileMode((fromRoot) => {
      const from: From =
        paths.length === 0
          ? { staged: true }
          : { paths: paths.map(fromRoot), staged: true };
      if (since === undefined) {
        return { from, tip: "HEAD" };
      }
      return { from, since, tip: "HEAD" };
    }, trustChangedPins);
  }
  if (args.length > 0) {
    return await fileMode(
      (fromRoot) => ({
        from: { paths: args.map(fromRoot), staged: true },
        tip: "HEAD",
      }),
      trustChangedPins
    );
  }
  return await fileMode(
    () => ({ from: { commit: "HEAD" }, tip: "HEAD" }),
    trustChangedPins
  );
};

const input = process.argv.slice(2);
const byHand = input.includes("--by-hand");
if (input.filter((arg) => arg === "--by-hand").length > 1) {
  console.error("Usage: pnpm check:public [mode] [--by-hand]");
  process.exit(2);
}
const mode = input.find((arg) => arg !== "--by-hand");
if (byHand && (mode === "--text" || mode === "--commits")) {
  console.error(
    "Usage: pnpm check:public [mode] [--by-hand] (by-hand requires a file mode)"
  );
  process.exit(2);
}
const {
  pinSuppressions,
  problems: pinned,
  sources: read,
} = await sources(
  input.filter((arg) => arg !== "--by-hand"),
  !byHand
);
const isAllowed = (name: string, line: string) =>
  allowed.some((entry) => entry.file === name && entry.line === line);
// A line read the same in two decodings is reported once.
const flagged = [
  ...new Set([
    ...pinned.filter((line) => !line.includes(PIN_BY_HAND)),
    ...read.flatMap((source) => flaggedLines(source, extra, isAllowed)),
  ]),
];
const findings = byHand
  ? [
      ...new Set([
        ...pinned.filter((line) => line.includes(PIN_BY_HAND)),
        ...pinSuppressions.flatMap(({ lintDirectives, reasons, source }) => [
          ...flaggedLines(source, [], isAllowed, reasons),
          ...lintDirectives.map(
            ({ directive, line }) =>
              `${source.name}:${line}: (lint directive: ${JSON.stringify(directive)})`
          ),
        ]),
      ]),
    ]
  : flagged;

if (findings.length > 0) {
  console.error(
    `${byHand ? "These changes need an independent read:" : "This repository is public. These lines look private:"}\n`
  );
  console.error(findings.join("\n"));
  if (!byHand) {
    console.error(
      "\nFix: reword each line so it says what the code or the change does, without the quoted words. In a commit message or a pull request's title or description, rewording is the only fix."
    );
  }
  process.exit(1);
}
