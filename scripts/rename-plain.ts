// Drop the old `signalbox-` prefix from every worker name in the repository: packages, manifests,
// skills, READMEs, imports, settings entries, test fixtures. Safe to run again: it only changes
// what still carries the prefix, so a worker that lands later with an old name is renamed the
// same way.
//   node scripts/rename-plain.ts            # rename, then relink and format
//   node scripts/rename-plain.ts --check    # list what would change; exit 1 if anything would
// (Through node rather than pnpm: on a tree that still depends on signalbox-<x>, pnpm's check of
// the workspace fails before the script runs.)
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const check = process.argv.includes("--check");

// Names whose plain word is too vague or taken get another plain word: the folder moves too.
const RENAMED: Readonly<Record<string, string>> = { door: "mcp-apps" };

// What keeps the old word on purpose: the earlier image names, which a host may still hold and
// retag rather than rebuild (1.4 GB); the media image itself is media:1. The scripts that refuse
// or rewrite the prefix are skipped whole.
// An image's tag follows one colon (`:1`, `:latest`); `::` is a function id and is renamed.
const KEEP = [
  /signalbox-media(?=:(?!:))/gu,
  /signalbox-reader-media/gu,
] as const;
const SKIP_FILES = new Set([
  "scripts/rename-plain.ts",
  "scripts/scaffold.ts",
  "pnpm-lock.yaml",
]);

// Made-up workers in tests and examples (a shop that pays, a probe), renamed like real ones.
const FIXTURES = [
  "broken",
  "chat",
  "nobody",
  "notes",
  "pay",
  "pricing",
  "probe",
  "shop",
  "test",
  "vault",
];

const parked = (index: number) => `@@rename-plain-keep-${index}@@`;

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: root, encoding: "utf-8" });

// Folders first: `workers/door` becomes `workers/mcp-apps`.
const moves = Object.entries(RENAMED).filter(([from]) =>
  existsSync(path.join(root, "workers", from, "package.json"))
);
for (const [from, to] of moves) {
  console.log(`workers/${from} -> workers/${to}`);
  // git mv into an existing folder would nest it; a stale folder holds only node_modules.
  if (existsSync(path.join(root, "workers", to))) {
    console.error(
      `workers/${to} exists already: remove it (rm -rf workers/${to}, if it holds only node_modules) and run again`
    );
    process.exit(1);
  }
  if (!check) {
    git("mv", `workers/${from}`, `workers/${to}`);
  }
}

const rules: [RegExp, string][] = [
  // Prose that read fine with a prefixed name and not with a bare one.
  [
    /connected through signalbox-connect(?<end>[.,"])/gu,
    "connected through the connect worker$<end>",
  ],
  ...Object.entries(RENAMED).flatMap(([from, to]) => [
    [new RegExp(String.raw`signalbox-${from}\b`, "gu"), to] as [RegExp, string],
    [new RegExp(String.raw`workers/${from}\b`, "gu"), `workers/${to}`] as [
      RegExp,
      string,
    ],
    [new RegExp(String.raw`\.\./${from}\b`, "gu"), `../${to}`] as [
      RegExp,
      string,
    ],
    [new RegExp(String.raw`(?<![\w-])${from}::`, "gu"), `${to}::`] as [
      RegExp,
      string,
    ],
  ]),
];

// Everything else: signalbox-<x> is <x>, for x a worker of this repository (its folder, or its
// package name without the prefix). Only whole names, not part of another word, so
// an x-signalbox-* header stays.
const workerNames = readdirSync(path.join(root, "workers"), {
  withFileTypes: true,
}).flatMap((entry) => {
  if (!entry.isDirectory()) {
    return [];
  }
  const manifest = path.join(root, "workers", entry.name, "package.json");
  const parsed: unknown = existsSync(manifest)
    ? JSON.parse(readFileSync(manifest, "utf-8"))
    : undefined;
  const packageName =
    typeof parsed === "object" && parsed !== null && "name" in parsed
      ? parsed.name
      : undefined;
  return [
    entry.name,
    ...(typeof packageName === "string"
      ? [packageName.replace(/^signalbox-/u, "")]
      : []),
  ];
});
const names = [...new Set(workerNames)]
  .filter((name) => /^[a-z0-9-]+$/u.test(name))
  .toSorted((a, b) => b.length - a.length);
rules.push(
  [
    new RegExp(
      String.raw`(?<![\w-])signalbox-(?=(?:${names.join("|")})(?![\w]))`,
      "gu"
    ),
    "",
  ],
  // The names tests and examples give to made-up workers.
  [
    new RegExp(
      String.raw`(?<![\w-])signalbox-(?=(?:${FIXTURES.join("|")})\b)`,
      "gu"
    ),
    "",
  ]
);

// Every text file git knows or would add, so a worker not yet added is renamed too.
const files = git(
  "ls-files",
  "-z",
  "--cached",
  "--others",
  "--exclude-standard"
)
  .split("\0")
  .filter((file) => {
    const full = path.join(root, file);
    return (
      file !== "" &&
      !SKIP_FILES.has(file) &&
      !file.includes("node_modules/") &&
      existsSync(full) &&
      statSync(full).isFile() &&
      statSync(full).size < 2_000_000 &&
      !readFileSync(full).includes(0)
    );
  });
let changed = 0;
for (const file of files) {
  const full = path.join(root, file);
  const before = readFileSync(full, "utf-8");
  // Park what must stay, rename, then put it back.
  const kept: string[] = [];
  let text = before;
  for (const pattern of KEEP) {
    text = text.replace(pattern, (match) => {
      kept.push(match);
      return parked(kept.length - 1);
    });
  }
  for (const [from, to] of rules) {
    text = text.replace(from, to);
  }
  if (file.endsWith("iii.worker.yaml")) {
    text = text.replace(
      /^tags:\n(?<rest>(?:  - .*\n)*)/mu,
      (block, ...args) => {
        const groups: unknown = args.at(-1);
        const rest =
          typeof groups === "object" && groups !== null && "rest" in groups
            ? String(groups.rest)
            : "";
        const tags = rest
          .split("\n")
          .filter((line) => line !== "" && line !== "  - signalbox");
        if (!rest.split("\n").includes("  - signalbox")) {
          return block;
        }
        const own = /^name:\s*(?<name>\S+)/mu.exec(text)?.groups?.name ?? "";
        return `tags:\n${(tags.length > 0 ? tags : [`  - ${own}`]).join("\n")}\n`;
      }
    );
  }
  for (const [index, match] of kept.entries()) {
    text = text.replace(parked(index), () => match);
  }
  if (text !== before) {
    changed += 1;
    console.log(file);
    if (!check) {
      writeFileSync(full, text);
    }
  }
}

const leftovers = () => {
  try {
    return git(
      "grep",
      "-n",
      "--untracked",
      "signalbox-",
      "--",
      ".",
      ":!pnpm-lock.yaml",
      ":!scripts/rename-plain.ts",
      ":!scripts/scaffold.ts"
    );
  } catch {
    return "(nothing)\n";
  }
};
// `connect/...` sorts before `effect`, where `signalbox-connect/...` sorted after it: the
// formatter then puts that import above a file's leading comments, and an oxlint-disable comment
// is only read at the top. Put such an import back below the leading comments (stable under the
// formatter). Answers how many files had one.
const isComment = (line: string) =>
  /^\s*(?:\/\/|\/\*|\*)/u.test(line) || line.trim() === "";
const liftImports = (write: boolean): number => {
  let lifted = 0;
  for (const file of files.filter((each) => each.endsWith(".ts"))) {
    const full = path.join(root, file);
    const lines = readFileSync(full, "utf-8").split("\n");
    const imports = lines.findIndex((line) => !line.startsWith("import "));
    if (
      imports > 0 &&
      /^\s*(?:\/\*|\/\/) ?oxlint-disable/u.test(lines[imports] ?? "")
    ) {
      const moved = lines.splice(0, imports);
      const at = lines.findIndex((line) => !isComment(line));
      lines.splice(at === -1 ? lines.length : at, 0, ...moved);
      lifted += 1;
      if (write) {
        writeFileSync(full, lines.join("\n"));
      }
    }
  }
  return lifted;
};

if (check) {
  console.log(
    `${changed} files and ${moves.length} folders would change. Left for a person to read (images, links, names of no worker here):\n${leftovers()}`
  );
  const lifted = liftImports(false);
  if (lifted > 0) {
    console.log(
      `${lifted} files have an import above their oxlint-disable comment`
    );
  }
  process.exit(changed > 0 || moves.length > 0 || lifted > 0 ? 1 : 0);
}
if (changed > 0 || moves.length > 0) {
  execFileSync("pnpm", ["install", "--offline", "--reporter=silent"], {
    cwd: root,
    stdio: "inherit",
  });
  execFileSync("pnpm", ["exec", "oxfmt", "."], { cwd: root, stdio: "inherit" });
}
liftImports(true);
