// Pin a third-party file someone has vetted, so the checks read it without what its authors' code
// trips: `node scripts/pinned-files.ts --pin <path>…`. It reads the file's staged bytes (stage the
// vetted version first), records their SHA-256 in scripts/pinned-files.json with the built-in
// check:public rules the file trips and, when it has disable comments of landmines' or a counted
// preset's rules, `lint directives`; and it prints every line the pin lets through, so whoever
// pins it sees what they are vouching for. pins.ts says what a pin does: the checks trust a pin only
// once it is on main, so this is an integrator's step after review, as `pnpm lint:counts --adopt` is.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { GITLINK, indexEntries, readBlobs } from "./git-objects.ts";
import { blessableRuleNames, directivesIn } from "./oxlint-directives.ts";
import { LINT_DIRECTIVES, PINS_FILE, readPins, sha256 } from "./pins.ts";
import type { Pin } from "./pins.ts";
import { BUILT_IN_REASONS, problems } from "./public-patterns.ts";
import { readings } from "./public-text.ts";

const fail = (message: string): never => {
  console.error(message);
  process.exit(2);
};

const [mode, ...files] = process.argv.slice(2);
if (mode !== "--pin" || files.length === 0) {
  fail("Usage: node scripts/pinned-files.ts --pin <path>…");
}

const cdup = execFileSync("git", ["rev-parse", "--show-cdup"], {
  encoding: "utf-8",
}).trim();
const root = path.resolve(cdup === "" ? "." : cdup);
const prefix = execFileSync("git", ["rev-parse", "--show-prefix"], {
  encoding: "utf-8",
}).trim();
const pinsPath = path.join(root, PINS_FILE);
const pins = new Map<string, Pin>(
  readPins(
    existsSync(pinsPath) ? readFileSync(pinsPath, "utf-8") : "",
    BUILT_IN_REASONS
  )
);
const names = await blessableRuleNames(root);
const entries = indexEntries(root);

for (const file of files) {
  const name = path.posix.normalize(`${prefix}${file}`);
  const entry =
    entries.find((each) => each.path.equals(Buffer.from(name, "utf-8"))) ??
    fail(`${name}: not in the index. Fix: stage the vetted file first.`);
  if (entry.mode === GITLINK) {
    fail(`${name}: a submodule has no file bytes to pin.`);
  }
  const bytes = readBlobs(root, [entry.oid]).get(entry.oid) ?? Buffer.alloc(0);
  const onDisk = path.join(root, name);
  if (existsSync(onDisk) && !readFileSync(onDisk).equals(bytes)) {
    fail(
      `${name}: the working tree differs from what is staged. Fix: stage the vetted bytes, then pin.`
    );
  }
  const text = bytes.toString("utf-8");
  // Every decoding check:public reads, each line once.
  const flagged = [
    ...new Map(
      readings(bytes)
        .flatMap((lines) =>
          lines.flatMap((line, index) =>
            problems(line).map((found) => ({ found, index, line }))
          )
        )
        .map((each) => [`${each.index}\0${each.found}`, each])
    ).values(),
  ];
  const skips = BUILT_IN_REASONS.filter((reason) =>
    flagged.some(({ found }) => found.startsWith(`${reason}: "`))
  );
  const blessing = directivesIn(name, text).filter(
    (directive) =>
      directive.kind === "disable" &&
      directive.rules.some((rule) => rule === "*" || names.has(rule))
  );
  if (blessing.length > 0) {
    skips.push(LINT_DIRECTIVES);
  }
  if (skips.length === 0) {
    fail(`${name}: no check stops on it, so it needs no pin.`);
  }
  for (const { found, index, line } of flagged) {
    console.log(`${name}:${index + 1}: (${found}) ${line.trim()}`);
  }
  for (const directive of blessing) {
    console.log(
      `${name}:${directive.line}: (${LINT_DIRECTIVES}) turns ${directive.rules.join(", ")} off`
    );
  }
  pins.set(name, { sha256: sha256(bytes), skips });
  console.log(`${name}: pinned, read without ${skips.join(", ")}`);
}

const sorted = Object.fromEntries(
  [...pins].toSorted(([a], [b]) => (a < b ? -1 : 1))
);
writeFileSync(pinsPath, `${JSON.stringify(sorted, null, 2)}\n`);
// As the formatter writes JSON, so the file is the same whoever touches it next.
execFileSync(path.join(root, "node_modules/.bin/oxfmt"), [pinsPath]);
