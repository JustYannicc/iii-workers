// check:public on git's objects with digest pins: what a pin lets through, and everything it does
// not. Samples are assembled at run time, so this file holds none.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, test } from "vitest";

import { Link, repo } from "./gate-fixtures.ts";
import type { Change, Repo } from "./gate-fixtures.ts";
import { PINS_FILE, readPins, sha256 } from "./pins.ts";
import { denyRule } from "./public-deny.ts";
import { BUILT_IN_REASONS, flaggedLines } from "./public-patterns.ts";
import type { Rule } from "./public-rule.ts";
import { fileSources } from "./public-sources.ts";
import type { From } from "./public-sources.ts";

const j = (...parts: string[]) => parts.join("");
const AMARA = j("amara", "@", "acme.com");
const HOST = j("api", ".internal");
// The paths main skipped whole folders of, so each case below also shows what a folder let by.
const FORMS =
  "packages/console-blocks/src/generated/dashboardblocks/forms/forms-01.tsx";
const DIALOG =
  "packages/ui-sdk-effect/upstream/packages/core/src/components/dialog/dialog-parts.ts";
const FORMS_TEXT = `export const placeholder = "${AMARA}";\n`;
const DIALOG_TEXT = `const { listbox } = ${HOST};\n`;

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

const PINNED = {
  [DIALOG]: DIALOG_TEXT,
  [FORMS]: FORMS_TEXT,
  [PINS_FILE]: pinsOf({
    [DIALOG]: [DIALOG_TEXT, ["local network name"]],
    [FORMS]: [FORMS_TEXT, ["email address"]],
  }),
} satisfies Record<string, Change>;

const made: Repo[] = [];
afterAll(() => {
  for (const each of made) {
    each.remove();
  }
});

/** A repository with the two pinned files, then `change` on top; the two commits. */
const withPins = (change: Record<string, Change> = {}, folder = "repo") => {
  const made_ = repo(folder);
  made.push(made_);
  const base = made_.commit(PINNED);
  const head = made_.commit(change);
  return { base, head, repo: made_ };
};

/** Every finding check:public has for `from` in `root`: pin problems, then flagged lines. */
const findings = (
  root: string,
  from: From,
  base: string | null,
  extra: readonly Rule[] = []
): string[] => {
  const { problems, sources } = fileSources(root, from, base);
  return [
    ...problems,
    ...sources.flatMap((source) => flaggedLines(source, extra)),
  ];
};

const has = (found: readonly string[], words: string) =>
  found.some((line) => line.includes(words));

const pinned = withPins();
const neighbours = withPins({
  [DIALOG]: `${DIALOG_TEXT}${j("const a = ", "prod-api", ".internal")};\n${j("const b = ", "prod.", HOST)};\n`,
  [FORMS]: `${FORMS_TEXT}${j('"s', AMARA, '"')}\n${j('"', AMARA, '.au"')}\n${j("\"d'", AMARA, '"')}\n`,
});

test("a pinned file with its pinned bytes passes, read without the rules its pin names", () => {
  assert.deepEqual(
    findings(pinned.repo.root, { commit: pinned.head }, pinned.base),
    []
  );
});

const changedPinnedBytes = withPins({
  [FORMS]: `${FORMS_TEXT}export const host = "${HOST}";\n`,
});

test("changed bytes lose a pin in both the regular and by-hand source scans", () => {
  for (const trustChangedPins of [false, true]) {
    const { sources } = fileSources(
      changedPinnedBytes.repo.root,
      { commit: changedPinnedBytes.head },
      changedPinnedBytes.base,
      { trustChangedPins }
    );
    const form = sources.find((source) => source.name === FORMS);
    assert.ok(form, "the changed pinned file is read");
    assert.deepEqual(form.skipping, []);
    assert.ok(
      flaggedLines(form).some((line) =>
        line.includes(`email address: "${AMARA}"`)
      )
    );
  }
});

test("a deleted pin file cannot be adopted again after it is re-added", () => {
  const cycle = repo("pin-cycle");
  made.push(cycle);
  const file = "vendor/contacts.ts";
  const text = FORMS_TEXT;
  cycle.commit({ [file]: text });
  cycle.commit({ [PINS_FILE]: pinsOf({ [file]: [text, ["email address"]] }) });
  const deleted = cycle.commit({ [PINS_FILE]: null });
  const readded = cycle.commit({
    [PINS_FILE]: pinsOf({ [file]: [text, ["email address"]] }),
  });
  const found = findings(cycle.root, { commit: readded }, deleted);
  assert.ok(
    has(found, `${PINS_FILE} gained or changed an entry for ${file}`),
    found.join("\n")
  );
  assert.ok(has(found, `${file}:1: (email address`), found.join("\n"));
});

test("cases 1 and 3: an address beside a pinned one is flagged whole, and the pin no longer applies", () => {
  const found = findings(
    neighbours.repo.root,
    { commit: neighbours.head },
    neighbours.base
  );
  assert.ok(has(found, `email address: "s${AMARA}"`), found.join("\n"));
  assert.ok(has(found, `email address: "${AMARA}.au"`), found.join("\n"));
  assert.ok(has(found, `email address: "d'${AMARA}"`), found.join("\n"));
  // The file's own address is read again, and the pin is reported as not fitting.
  assert.ok(has(found, `${FORMS}:1: (email address: "${AMARA}")`));
  assert.ok(has(found, `${FORMS}: pinned, but its bytes are not the ones`));
});

test("cases 2 and 4: a host beside a pinned one is flagged whole, every label of it", () => {
  const found = findings(
    neighbours.repo.root,
    { commit: neighbours.head },
    neighbours.base
  );
  assert.ok(
    has(found, j('local network name: "prod-api', '.internal"')),
    found.join("\n")
  );
  assert.ok(has(found, j('local network name: "prod.', HOST, '"')));
  assert.ok(has(found, `${DIALOG}: pinned, but its bytes are not the ones`));
});

const backslash = withPins({
  [FORMS.replace("forms/forms-01", "forms\\forms-01")]: FORMS_TEXT,
});

test("case 5: the pinned bytes under a name with a backslash for a slash are an unlisted file", () => {
  const found = findings(
    backslash.repo.root,
    { commit: backslash.head },
    backslash.base
  );
  assert.deepEqual(found, [
    `${FORMS.replace("forms/forms-01", "forms\\forms-01")}:1: (email address: "${AMARA}") ${FORMS_TEXT.trim()}`,
  ]);
});

const birds = withPins({
  "workers/birds/a.md": "A plover-box.\n",
  "workers\\birds/a.md": "A plover-box.\n",
});

test("case 6: a private rule's exemption matches the exact path git records, `\\` never read as `/`", () => {
  const rule = [denyRule("plover-box !workers/birds/**")];
  assert.deepEqual(
    findings(birds.repo.root, { commit: birds.head }, birds.base, rule),
    [
      'workers\\birds/a.md:1: (on the local deny list: "plover-box") A plover-box.',
    ]
  );
});

test("a submodule gitlink's path is checked even though it has no blob here", () => {
  const submodule = repo("submodule-path");
  made.push(submodule);
  const base = submodule.commit({ "README.md": "Safe.\n" });
  const commit = submodule.git("rev-parse", "HEAD").trim();
  const file = ["vendor/build-box", "example", "ts", "net"].join(".");
  submodule.git(
    "update-index",
    "--add",
    "--cacheinfo",
    `160000,${commit},${file}`
  );
  submodule.git("commit", "--quiet", "-m", "add submodule");
  const head = submodule.git("rev-parse", "HEAD").trim();
  const found = findings(submodule.root, { commit: head }, base);
  assert.ok(
    has(found, `${file} (its path):1: (tailnet name`),
    found.join("\n")
  );
});

const linked = withPins({
  "alias.tsx": new Link(FORMS),
  "notes.md": new Link(j("/Us", "ers/someone/notes.md")),
});

test("case 7: a link is read as its own blob, its target's text, never followed and never given its target's pin", () => {
  const { sources } = fileSources(
    linked.repo.root,
    { commit: linked.head },
    linked.base
  );
  const alias = sources.find((source) => source.name === "alias.tsx");
  assert.deepEqual(alias?.lines, [FORMS]);
  assert.deepEqual(alias?.skipping, []);
  // A link out of the repository publishes where it points: main followed it, found nothing there,
  // and read nothing.
  assert.ok(
    has(
      findings(linked.repo.root, { commit: linked.head }, linked.base),
      j('notes.md:1: (home or machine directory: "/Us', 'ers/s")')
    )
  );
});

const changed = withPins({
  [FORMS]: FORMS_TEXT.replace("const", "Const"),
  [FORMS.replace("forms-01", "forms-03")]: FORMS_TEXT,
  "src/form.tsx": FORMS_TEXT,
});

test("case 8: one byte changed, another path, or an unlisted file gets no exemption", () => {
  const found = findings(
    changed.repo.root,
    { commit: changed.head },
    changed.base
  );
  for (const file of [
    FORMS,
    FORMS.replace("forms-01", "forms-03"),
    "src/form.tsx",
  ]) {
    assert.ok(has(found, `${file}:1: (email address: "${AMARA}")`), file);
  }
});

// Pins main has that are no longer right: one for a file that is gone, one naming a rule that finds
// nothing in its file.
const unneeded = repo();
made.push(unneeded);
const unneededBase = unneeded.commit({
  ...PINNED,
  [PINS_FILE]: pinsOf({
    [DIALOG]: [DIALOG_TEXT, ["local network name", "email address"]],
    [FORMS]: [FORMS_TEXT, ["email address"]],
    "gone.tsx": [FORMS_TEXT, ["email address"]],
  }),
});

test("a pin for a file that is not there, or for a rule that finds nothing in it, fails", () => {
  const found = findings(unneeded.root, { commit: unneededBase }, unneededBase);
  assert.ok(has(found, "gone.tsx: pinned in scripts/pinned-files.json"));
  assert.ok(
    has(found, `${DIALOG}: pinned to be read without "email address"`),
    found.join("\n")
  );
});

const pinJson = (skips: readonly string[]) =>
  JSON.stringify({ a: { sha256: "0".repeat(64), skips } });

test("a pin may name built-in rules and lint directives only, never the private list", () => {
  assert.equal(
    readPins(pinJson(["email address", "lint directives"]), BUILT_IN_REASONS)
      .size,
    1
  );
  for (const skips of [[], ["on the local deny list"], ["email"]]) {
    assert.throws(() => readPins(pinJson(skips), BUILT_IN_REASONS));
  }
  assert.throws(() =>
    readPins(
      JSON.stringify({ a: { sha256: "x", skips: ["email address"] } }),
      BUILT_IN_REASONS
    )
  );
});

const staged = withPins({ "README.md": "Nothing here.\n" });
writeFileSync(path.join(staged.repo.root, "README.md"), `${AMARA}\n`);
writeFileSync(path.join(staged.repo.root, "new.md"), `${AMARA}\n`);

test("files are their committed or staged bytes, never the working tree's", () => {
  const { base } = staged;
  assert.deepEqual(findings(staged.repo.root, { commit: "HEAD" }, base), []);
  assert.deepEqual(findings(staged.repo.root, { staged: true }, base), []);
  staged.repo.git("add", "README.md");
  assert.ok(
    has(
      findings(staged.repo.root, { staged: true }, base),
      "README.md:1: (email"
    )
  );
  // Asked for a file the index does not have, it says so rather than passing it.
  assert.ok(
    has(
      findings(staged.repo.root, { paths: ["new.md"], staged: true }, base),
      "new.md: not in the index"
    )
  );
});

const lockfile = withPins({
  "pnpm-lock.yaml": `${AMARA}\nA plover-box.\n`,
});

test("the lockfile is read with every rule, the private list too", () => {
  assert.deepEqual(
    findings(lockfile.repo.root, { commit: lockfile.head }, lockfile.base, [
      denyRule("plover-box"),
    ]),
    [
      `pnpm-lock.yaml:1: (email address: "${AMARA}") ${AMARA}`,
      'pnpm-lock.yaml:2: (on the local deny list: "plover-box") A plover-box.',
    ]
  );
});

const demo = withPins({ "src/a.md": `${AMARA}\n` }, "démo");

test("a checkout in a folder named beyond ASCII reads the same", () => {
  assert.ok(
    has(
      findings(demo.repo.root, { commit: demo.head }, demo.base),
      "src/a.md:1: (email"
    )
  );
  assert.equal(
    findings(demo.repo.root, { commit: demo.base }, demo.base).length,
    0
  );
});
