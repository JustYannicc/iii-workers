// check:public run as CI and the commit hook run it, on throwaway repositories: where its pins come
// from, which commits it reads, how it decodes a file, and that its text modes need no install.
// Every run happens while the file loads, so no test body starts a process. Samples are assembled
// at run time, so this file holds none.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, test } from "vitest";

import { repo } from "./gate-fixtures.ts";
import type { Change, Repo } from "./gate-fixtures.ts";
import { PINS_FILE, sha256 } from "./pins.ts";

const j = (...parts: string[]) => parts.join("");
const AMARA = j("amara", "@", "acme.com");
const CHECK = path.join(import.meta.dirname, "check-public.ts");

const made: Repo[] = [];
const folders: string[] = [];
afterAll(() => {
  for (const each of made) {
    each.remove();
  }
  for (const folder of folders) {
    rmSync(folder, { force: true, recursive: true });
  }
});

const scratch = (prefix: string) => {
  const folder = mkdtempSync(path.join(tmpdir(), prefix));
  folders.push(folder);
  return folder;
};

// A private list of its own, so the machine's is never read.
const DENY = path.join(scratch("deny-"), "deny");
writeFileSync(DENY, "plover-box !workers/one/**\n/plöver/i\n");

interface Run {
  readonly status: number | null;
  readonly out: string;
}

const check = (
  cwd: string,
  args: readonly string[],
  {
    input,
    script = CHECK,
  }: { readonly input?: string; readonly script?: string } = {}
): Run => {
  const run = spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: "utf-8",
    env: { ...process.env, CHECK_PUBLIC_DENY: DENY },
    input,
  });
  return { out: `${run.stdout}\n${run.stderr}`, status: run.status };
};

const fresh = () => {
  const made_ = repo();
  made.push(made_);
  return made_;
};

/** origin/main at the repository's main, as a clone that fetched has it. */
const publish = (at: Repo) => {
  at.git("update-ref", "refs/remotes/origin/main", "main");
};

const pinsOf = (pins: Record<string, readonly [string, readonly string[]]>) =>
  `${JSON.stringify(
    Object.fromEntries(
      Object.entries(pins).map(([file, [text, skips]]) => [
        file,
        { sha256: sha256(Buffer.from(text)), skips },
      ])
    ),
    null,
    2
  )}\n`;

const A = "vendor/a.ts";
const A_TEXT = `export const a = "${AMARA}";\n`;
const B = "vendor/b.ts";
const B_TEXT = `export const b = "${AMARA}";\n`;
const B_WITH_HOST = `${B_TEXT}export const host = "${j("db", ".internal")}";\n`;
const LINTED = "vendor/new.tsx";
const LINT_DIRECTIVE =
  "// oxlint-disable-next-line jsx-a11y/no-autofocus -- theirs";
const LINT_ENABLE = "// oxlint-enable jsx-a11y/no-autofocus";
const LINTED_TEXT = [
  "export const a = 1;",
  "export const b = 2;",
  LINT_DIRECTIVE,
  LINT_ENABLE,
  "export const field = <input autoFocus />;",
  "",
].join("\n");
const MAIN = {
  [A]: A_TEXT,
  [PINS_FILE]: pinsOf({ [A]: [A_TEXT, ["email address"]] }),
} satisfies Record<string, Change>;

/** A main with `onMain`, published as origin/main, and a branch on it that makes `change`. */
const branch = (
  change: Record<string, Change>,
  onMain: Record<string, Change> = MAIN
) => {
  const at = fresh();
  at.commit(onMain);
  publish(at);
  at.git("switch", "--quiet", "-c", "branch");
  at.commit(change);
  return at;
};

// A changed pin is reported only by the separate by-hand mode. The normal mode uses its exact head
// bytes so that the pin finding is the only expected failure.
const addsPin = branch({
  [B]: B_TEXT,
  [PINS_FILE]: pinsOf({
    [A]: [A_TEXT, ["email address"]],
    [B]: [B_TEXT, ["email address"]],
  }),
});
const addsPinRun = check(addsPin.root, []);
const addsPinByHandRun = check(addsPin.root, ["--since", "main", "--by-hand"]);
const addsLintDirectivePin = branch({
  [LINTED]: LINTED_TEXT,
  [PINS_FILE]: pinsOf({
    [A]: [A_TEXT, ["email address"]],
    [LINTED]: [LINTED_TEXT, ["lint directives"]],
  }),
});
const addsLintDirectivePinRun = check(addsLintDirectivePin.root, [
  "--since",
  "main",
  "--by-hand",
]);
const addsPinWithUnskippedMatch = branch({
  [B]: B_WITH_HOST,
  [PINS_FILE]: pinsOf({
    [A]: [A_TEXT, ["email address"]],
    [B]: [B_WITH_HOST, ["email address"]],
  }),
});
const addsPinWithUnskippedMatchRun = check(addsPinWithUnskippedMatch.root, []);
const addsPinWithUnskippedMatchByHandRun = check(
  addsPinWithUnskippedMatch.root,
  ["--by-hand"]
);
const repinned = branch({
  [A]: `${A_TEXT}// more\n`,
  [PINS_FILE]: pinsOf({ [A]: [`${A_TEXT}// more\n`, ["email address"]] }),
});
const repinnedRun = check(repinned.root, []);
const repinnedByHandRun = check(repinned.root, ["--by-hand"]);
const stagedPin = fresh();
stagedPin.commit(MAIN);
publish(stagedPin);
writeFileSync(path.join(stagedPin.root, B), B_TEXT);
writeFileSync(
  path.join(stagedPin.root, PINS_FILE),
  pinsOf({
    [A]: [A_TEXT, ["email address"]],
    [B]: [B_TEXT, ["email address"]],
  })
);
stagedPin.git("add", "--all");
const stagedPinRun = check(stagedPin.root, ["--staged", B, PINS_FILE]);
const stagedPinByHandRun = check(stagedPin.root, [
  "--staged",
  B,
  PINS_FILE,
  "--since",
  "HEAD",
  "--by-hand",
]);
const stagedTemplate = fresh();
stagedTemplate.commit(MAIN);
writeFileSync(path.join(stagedTemplate.root, "README.md"), "Template copy.\n");
stagedTemplate.git("add", "README.md");
const stagedFromHeadRun = check(stagedTemplate.root, [
  "--staged",
  "--since",
  "HEAD",
]);
const stagedTemplatePin = fresh();
stagedTemplatePin.commit(MAIN);
writeFileSync(path.join(stagedTemplatePin.root, B), B_TEXT);
writeFileSync(
  path.join(stagedTemplatePin.root, PINS_FILE),
  pinsOf({
    [A]: [A_TEXT, ["email address"]],
    [B]: [B_TEXT, ["email address"]],
  })
);
stagedTemplatePin.git("add", "--all");
const stagedPinFromHeadRun = check(stagedTemplatePin.root, [
  "--staged",
  "--since",
  "HEAD",
]);
const stagedPinByHandFromHeadRun = check(stagedTemplatePin.root, [
  "--staged",
  "--since",
  "HEAD",
  "--by-hand",
]);
const onMain = fresh();
onMain.commit(MAIN);
publish(onMain);
const onMainRun = check(onMain.root, []);
const noBase = fresh();
noBase.commit(MAIN);
const noBaseRun = check(noBase.root, []);
const ordinaryFinding = branch({ "ordinary.md": `${AMARA}\n` });
const ordinaryFindingRun = check(ordinaryFinding.root, []);
const ordinaryFindingByHandRun = check(ordinaryFinding.root, ["--by-hand"]);
const ordinaryChange = branch({ "README.md": "An ordinary change.\n" });
const ordinaryChangeRun = check(ordinaryChange.root, []);
const ordinaryChangeByHandRun = check(ordinaryChange.root, ["--by-hand"]);
const byHandTextModeRun = check(
  ordinaryChange.root,
  ["--text", "-", "--by-hand"],
  {
    input: AMARA,
  }
);
const byHandCommitsModeRun = check(ordinaryChange.root, [
  "--commits",
  "main..HEAD",
  "--by-hand",
]);

test("a pin change reports its suppressed email in by-hand mode", () => {
  assert.equal(addsPinRun.status, 0, addsPinRun.out);
  assert.equal(addsPinByHandRun.status, 1, addsPinByHandRun.out);
  assert.ok(
    addsPinByHandRun.out.includes(`${B}:1: (email address: "${AMARA}")`),
    addsPinByHandRun.out
  );
  assert.ok(
    addsPinByHandRun.out.includes(
      "this pull request adds or changes a pin: send its number and head for an independent read; it is merged by hand (AGENTS.md)"
    ),
    addsPinByHandRun.out
  );
  assert.equal(repinnedRun.status, 0, repinnedRun.out);
  assert.equal(repinnedByHandRun.status, 1, repinnedByHandRun.out);
});

test("a new pin reports each suppressed lint directive with its file and line", () => {
  assert.equal(addsLintDirectivePinRun.status, 1, addsLintDirectivePinRun.out);
  assert.ok(
    addsLintDirectivePinRun.out.includes(
      `${LINTED}:3: (lint directive: ${JSON.stringify(LINT_DIRECTIVE)})`
    ),
    addsLintDirectivePinRun.out
  );
  assert.ok(
    addsLintDirectivePinRun.out.includes(
      `${LINTED}:4: (lint directive: ${JSON.stringify(LINT_ENABLE)})`
    ),
    addsLintDirectivePinRun.out
  );
});

test("a new pin does not hide an unskipped rule from static", () => {
  assert.equal(
    addsPinWithUnskippedMatchRun.status,
    1,
    addsPinWithUnskippedMatchRun.out
  );
  assert.match(
    addsPinWithUnskippedMatchRun.out,
    /vendor\/b\.ts:2: \(local network name: "db\.internal"\)/u
  );
  assert.equal(
    addsPinWithUnskippedMatchByHandRun.status,
    1,
    addsPinWithUnskippedMatchByHandRun.out
  );
  assert.match(
    addsPinWithUnskippedMatchByHandRun.out,
    /vendor\/b\.ts:1: \(email address:/u
  );
  assert.doesNotMatch(
    addsPinWithUnskippedMatchByHandRun.out,
    /vendor\/b\.ts:2: \(local network name:/u
  );
});

test("ordinary findings stay in static and ordinary changes pass both modes", () => {
  assert.equal(ordinaryFindingRun.status, 1, ordinaryFindingRun.out);
  assert.equal(
    ordinaryFindingByHandRun.status,
    0,
    ordinaryFindingByHandRun.out
  );
  assert.equal(ordinaryChangeRun.status, 0, ordinaryChangeRun.out);
  assert.equal(ordinaryChangeByHandRun.status, 0, ordinaryChangeByHandRun.out);
});

test("--by-hand refuses text and commit modes with a usage error", () => {
  for (const run of [byHandTextModeRun, byHandCommitsModeRun]) {
    assert.equal(run.status, 2, run.out);
    assert.match(run.out, /Usage: pnpm check:public/u);
  }
});

test("the staged check reads a changed pin for static; by-hand mode still reports it", () => {
  assert.equal(stagedPinRun.status, 0, stagedPinRun.out);
  assert.equal(stagedPinByHandRun.status, 1, stagedPinByHandRun.out);
});

test("finding 2: staged copies use source pins when the checkout has no origin/main", () => {
  assert.equal(stagedFromHeadRun.status, 0, stagedFromHeadRun.out);
  assert.match(stagedFromHeadRun.out, /pins as the merge base/u);
  assert.doesNotMatch(stagedFromHeadRun.out, /no merge base/u);
  assert.equal(stagedPinFromHeadRun.status, 0, stagedPinFromHeadRun.out);
  assert.equal(
    stagedPinByHandFromHeadRun.status,
    1,
    stagedPinByHandFromHeadRun.out
  );
});

test("finding 2: on main, main's pins hold", () => {
  assert.equal(onMainRun.status, 0, onMainRun.out);
});

test("finding 2: with no origin/main to find a merge base, no pin is trusted", () => {
  assert.equal(noBaseRun.status, 1, noBaseRun.out);
  assert.match(noBaseRun.out, /vendor\/a\.ts:1: \(email address/u);
  assert.match(noBaseRun.out, /no merge base/u);
});

// Finding 6: what a commit before the last one added is published too.
const NOTES = "notes.md";
const between = fresh();
between.commit({ "README.md": "Hello.\n" });
publish(between);
between.git("switch", "--quiet", "-c", "branch");
// The line check-public.ts allows in AGENTS.md, which an earlier commit's copy may hold too.
const ALLOWED = j(
  "On the maintainer's machine they are in `~/",
  "Desktop/Personal_Projects/iii-private`; read its `AGENTS.md` first when it exists."
);
between.commit({
  "AGENTS.md": `${ALLOWED}\n`,
  [NOTES]: `Ask ${AMARA}.\n`,
});
between.commit({
  "AGENTS.md": `Hello.\n${ALLOWED}\n`,
  [NOTES]: "Ask the team.\n",
});
const betweenRun = check(between.root, []);
const betweenSince = check(between.root, ["--since", "main"]);

test("finding 6: a blob an earlier commit of the branch added is checked, though the head no longer has it", () => {
  for (const run of [betweenRun, betweenSince]) {
    assert.equal(run.status, 1, run.out);
    assert.match(run.out, /notes\.md \(at [0-9a-f]{8}\):1: \(email address/u);
    // A line allowed in a file is allowed in an earlier commit's copy of it.
    assert.doesNotMatch(run.out, /AGENTS\.md/u);
  }
});

// Finding 7: a \x01 in a commit message hides nothing from --commits.
const marked = fresh();
marked.commit({ "README.md": "Hello.\n" });
marked.git("switch", "--quiet", "-c", "branch");
marked.git(
  "commit",
  "--quiet",
  "--allow-empty",
  "-m",
  `Tidy up\u0001 and write to ${AMARA}`
);
const markedRun = check(marked.root, ["--commits", "main..HEAD"]);

test("finding 7: a \\x01 in a commit message does not hide the text after it", () => {
  assert.equal(markedRun.status, 1, markedRun.out);
  assert.match(markedRun.out, /commit [0-9a-f]{8}:1: \(email address/u);
});

// Finding 8: encodings, and every line ending a reader takes.
const utf16 = (text: string, bigEndian: boolean) => {
  const little = Buffer.from(text, "utf16le");
  if (bigEndian) {
    little.swap16();
  }
  return Buffer.concat([
    Buffer.from(bigEndian ? [0xfe, 0xff] : [0xff, 0xfe]),
    little,
  ]);
};
const encoded = fresh();
encoded.commit({
  "cr.md": `// check-public: allow a sample\r${AMARA}\r`,
  "ls.md": `check-public: allow a sample\u2028${AMARA}\n`,
  "mixed.md": Buffer.concat([
    Buffer.from("The Plöver.\n"),
    Buffer.from([0xff, 0x0a]),
  ]),
  "utf16be.md": utf16(`Mail ${AMARA}.\n`, true),
  "utf16le.md": utf16(`Mail ${AMARA}.\n`, false),
  // No byte order mark: ASCII as UTF-16 or UTF-32 is valid UTF-8 with NULs between characters.
  "bare16be.md": utf16(`Mail ${AMARA}.\n`, true).subarray(2),
  "bare16le.md": utf16(`Mail ${AMARA}.\n`, false).subarray(2),
  "bare32le.md": Buffer.from(
    [...Buffer.from(`Mail ${AMARA}.\n`, "latin1")].flatMap((byte) => [
      byte,
      0,
      0,
      0,
    ])
  ),
});
const encodedRun = check(encoded.root, ["--commit", "HEAD"]);

test("finding 8: UTF-16 is read by its byte order mark", () => {
  assert.match(encodedRun.out, /utf16le\.md:1: \(email address/u);
  assert.match(encodedRun.out, /utf16be\.md:1: \(email address/u);
});

test("nit: UTF-16 and UTF-32 with no byte order mark are read too", () => {
  for (const file of ["bare16le", "bare16be", "bare32le"]) {
    assert.match(
      encodedRun.out,
      new RegExp(`${file}\\.md:\\d+: \\(email address`, "u")
    );
  }
});

test("finding 8: a file that is not UTF-8 is read as UTF-8 as far as it goes, and as latin1", () => {
  assert.match(encodedRun.out, /mixed\.md:1: \(on the local deny list/u);
});

test("finding 8: a carriage return or a line separator ends a line, so one marker allows one line", () => {
  assert.match(encodedRun.out, /cr\.md:2: \(email address/u);
  assert.match(encodedRun.out, /ls\.md:2: \(email address/u);
});

// Finding 9 and the nits: the lockfile, a backslash in a path, a Git LFS pointer.
const nits = fresh();
nits.commit({
  "big.bin": j(
    "version https://git-lfs.github.com/spec/v1\noid sha256:",
    "0".repeat(64),
    "\nsize 12\n"
  ),
  "pnpm-lock.yaml": `  resolution: {tarball: ${AMARA}}\n`,
  "workers\\one/a.md": "A plover-box.\n",
  "workers/one/a.md": "A plover-box.\n",
  // Names: a path is published as much as the bytes.
  [`docs/${AMARA}.md`]: "Nothing here.\n",
  "docs/plover-box.md": "Nothing here.\n",
  "workers/one/plover-box.md": "Nothing here.\n",
});
const nitsRun = check(nits.root, ["--commit", "HEAD"]);

test("finding 9: the lockfile is read with every rule", () => {
  assert.match(nitsRun.out, /pnpm-lock\.yaml:1: \(email address/u);
});

test("nit: a private rule's exemption matches the path git records, `\\` not read as `/`", () => {
  assert.match(nitsRun.out, /workers\\one\/a\.md:1: \(on the local deny list/u);
  assert.doesNotMatch(nitsRun.out, /workers\/one\/a\.md:1:/u);
});

test("nit: a file's path is read as a line of its own, with a private rule's exemptions", () => {
  assert.match(
    nitsRun.out,
    /docs\/amara@acme\.com\.md \(its path\):1: \(email address/u
  );
  assert.match(
    nitsRun.out,
    /docs\/plover-box\.md \(its path\):1: \(on the local deny list/u
  );
  assert.doesNotMatch(
    nitsRun.out,
    /workers\/one\/plover-box\.md \(its path\)/u
  );
});

// Nit: a commit's author and committer are public beside its message.
const authored = fresh();
authored.commit({ "a.md": "A.\n" });
authored.git("switch", "--quiet", "-c", "branch");
authored.git(
  "-c",
  `user.email=${AMARA}`,
  "-c",
  "user.name=plover-box",
  "commit",
  "--quiet",
  "--allow-empty",
  "-m",
  "Says what it does."
);
const authoredRun = check(authored.root, ["--commits", "main..HEAD"]);

test("nit: --commits reads each commit's author and committer, with the built-in rules alone", () => {
  assert.equal(authoredRun.status, 1, authoredRun.out);
  assert.match(
    authoredRun.out,
    /commit [0-9a-f]{8} \(author, committer\):1: \(email address/u
  );
  assert.match(
    authoredRun.out,
    /commit [0-9a-f]{8} \(author, committer\):2: \(email address/u
  );
  // The private list names whoever commits, so it is not read there.
  assert.doesNotMatch(authoredRun.out, /on the local deny list/u);
});

test("nit: a Git LFS pointer fails, since GitHub serves what it points to", () => {
  assert.match(nitsRun.out, /big\.bin: a Git LFS pointer/u);
});

// Finding 1: the text modes run on plain Node, from a copy with no node_modules anywhere above it.
const bare = scratch("bare-");
mkdirSync(path.join(bare, "scripts"));
for (const file of readdirSync(import.meta.dirname)) {
  if (file.endsWith(".ts") || file.endsWith(".json")) {
    copyFileSync(
      path.join(import.meta.dirname, file),
      path.join(bare, "scripts", file)
    );
  }
}
spawnSync("git", ["init", "--quiet", "--initial-branch=main"], { cwd: bare });
const bareScript = path.join(bare, "scripts/check-public.ts");
const bareText = check(bare, ["--text", "-"], {
  input: `Mail ${AMARA}.\n`,
  script: bareScript,
});
const bareClean = check(bare, ["--text", "-"], {
  input: "Nothing here.\n",
  script: bareScript,
});
for (const args of [
  ["config", "user.email", "test@example.com"],
  ["config", "user.name", "test"],
  ["commit", "--quiet", "--allow-empty", "-m", `Mail ${AMARA}.`],
]) {
  spawnSync("git", args, { cwd: bare });
}
const bareCommits = check(bare, ["--commits", "HEAD"], { script: bareScript });

test("finding 1: --text and --commits run with no install, and still find what they should", () => {
  assert.equal(bareClean.status, 0, bareClean.out);
  assert.equal(bareText.status, 1, bareText.out);
  assert.match(bareText.out, /text:1: \(email address/u);
  assert.equal(bareCommits.status, 1, bareCommits.out);
  assert.match(bareCommits.out, /commit [0-9a-f]{8}:1: \(email address/u);
});
