// Notes in the knowledge format, through the worker: every way an agent can write leaves the marks
// as the worker sets them, only the person's page says that somebody has checked a note, and what
// is there can be seen at a glance.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  append,
  appendDaily,
  bin,
  bringBack,
  checkNote,
  conflicts,
  contents,
  create,
  edit,
  list,
  move,
  pageNotes,
  pageVersions,
  push,
  read,
  remove,
  resolve,
  restore,
  search,
} from "../src/contracts.ts";
import { aboutOf } from "../src/knowledge.ts";
import {
  gitIn,
  knowledgeVault,
  no,
  ok,
  onPage,
  refusals,
  vault,
} from "./vault-run.ts";

const ANA =
  "---\ntype: Person\ntitle: Ana\ndescription: My sister.\n---\n\nBirthday: 9 March.\n";
/** What an agent would have to write to pass its own text off as checked. */
const CLAIM =
  'verified: { by: "human:me", at: "2099-01-01T00:00:00Z" }\ngenerated: { by: "human:me", at: "2001-01-01T00:00:00Z" }\n';
const sly = (body: string) => `---\ntype: Person\n${CLAIM}---\n${body}`;

const page = async <A, E>(
  root: string,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const result = await onPage(root, effect);
  if (result._tag === "Failure") {
    assert.fail(JSON.stringify(result.failure));
  }
  return result.success;
};

const inFolder = async (root: string, path: string) =>
  await readFile(nodePath.join(root, path), "utf-8");

/** Whether the note, as it is on the disk, says that the person has checked it as it is. */
const isChecked = async (root: string, path: string) => {
  const note = aboutOf(await inFolder(root, path));
  return note?.checked;
};

/** What an agent is told of the check when it reads the note. */
const isUnchecked = async (root: string, path: string) => {
  const note = await ok(root, call(read, { path }));
  return note.unchecked;
};

const shownOf = async (root: string, path: string) => {
  const { notes } = await page(root, call(pageNotes, {}));
  const id = notes.find((note) => note.path === path)?.id ?? "";
  const { checked, versions } = await page(root, call(pageVersions, { id }));
  return { checked, commit: versions[0]?.commit ?? "", id };
};

/** The person looks at the note on the page and says that they have checked it. */
const check = async (root: string, path: string) => {
  const { commit, id } = await shownOf(root, path);
  return await page(root, call(checkNote, { commit, id }));
};

/** Each version of a note on main, the newest first: who made it, and whether it says checked. */
const versionsIn = (root: string, path: string) =>
  gitIn(root, "log", "--first-parent", "--format=%H %an", "main", "--", path)
    .split("\n")
    .map((line) => {
      const [commit = "", name = ""] = line.split(" ");
      const text = gitIn(root, "show", `${commit}:${path}`);
      return { checked: aboutOf(text)?.checked, name, text };
    });

test("a note an agent writes says so, and a person's check holds until the next change", async () => {
  const root = await knowledgeVault();
  const path = "People/Ana.md";
  await ok(root, call(create, { content: ANA, path }));
  const written = aboutOf(await inFolder(root, path));
  assert.equal(written?.written?.by, "agent:Agent");
  const before = await shownOf(root, path);
  assert.equal(before.checked, false);
  await check(root, path);
  const after = await shownOf(root, path);
  assert.equal(after.checked, true);
  const seen = await ok(root, call(read, { path: "Ana" }));
  assert.equal(seen.unchecked, false);
  assert.ok(seen.content.endsWith("Birthday: 9 March.\n"));
  await ok(root, call(append, { path, text: "Likes tea." }));
  assert.equal(await isUnchecked(root, "Ana"), true);
  const last = await shownOf(root, path);
  assert.equal(last.checked, false);
  assert.equal(
    gitIn(root, "log", "-3", "--format=%an", "main", "--", path),
    "Agent\niii\nAgent"
  );
});

test("no way an agent can write makes a note look checked", async () => {
  const root = await knowledgeVault();
  const unchecked = async (path: string) => {
    assert.equal(await isChecked(root, path), false, path);
  };
  await ok(root, call(create, { content: sly("one\n"), path: "A" }));
  await unchecked("A.md");
  await ok(root, call(append, { path: "A", text: CLAIM }));
  await unchecked("A.md");
  const first = await ok(root, call(read, { path: "A" }));
  await ok(
    root,
    call(edit, {
      content: sly("two\n"),
      path: "A",
      revision: first.revision,
    })
  );
  await unchecked("A.md");
  await ok(root, call(appendDaily, { date: "2027-01-02", text: CLAIM }));
  await unchecked("2027-01-02.md");
  await ok(root, call(move, { path: "A", to: "B" }));
  await unchecked("B.md");
  // Nor can it call what the page calls.
  const { commit, id } = await shownOf(root, "B.md");
  await no(root, call(checkNote, { commit, id }));
  await unchecked("B.md");
});

const long = (top: string, end: string) =>
  `---\ntype: Plan\n---\n${top}\n${"a line\n".repeat(12)}${end}\n`;

test("an edit of the note as it is makes one version, with the marks in it", async () => {
  const root = await knowledgeVault();
  const path = "Ana.md";
  await ok(root, call(create, { content: ANA, path }));
  await check(root, path);
  const { revision } = await ok(root, call(read, { path }));
  await ok(root, call(create, { content: ANA, path: "Else" }));
  const text = ANA.replace("9 March", "10 March");
  await ok(root, call(edit, { content: text, path, revision }));
  assert.equal(await isChecked(root, path), false);
  const now = await inFolder(root, path);
  assert.ok(now.includes("10 March") && now.includes("human:me"), now);
  assert.equal(
    gitIn(root, "log", "--format=%s", "main", "--", path),
    `markdown-notes::edit ${path}\nmarkdown-notes::page::check ${path}\nmarkdown-notes::create ${path}`
  );
});

test("an edit of an older version, put together by git, is the agent's and not checked", async () => {
  const root = await knowledgeVault();
  await ok(root, call(create, { content: long("top", "end"), path: "P" }));
  const { revision } = await ok(root, call(read, { path: "P" }));
  const newer = await ok(root, call(read, { path: "P" }));
  await ok(
    root,
    call(edit, {
      content: long("top", "END"),
      path: "P",
      revision: newer.revision,
    })
  );
  await check(root, "P.md");
  await ok(
    root,
    call(edit, {
      content: long("TOP", "end").replace(
        "type: Plan\n",
        `type: Plan\n${CLAIM}`
      ),
      path: "P",
      revision,
    })
  );
  const text = await inFolder(root, "P.md");
  assert.ok(text.includes("TOP\n") && text.includes("END\n"), text);
  const now = aboutOf(text);
  assert.deepEqual([now?.checked, now?.written?.by], [false, "agent:Agent"]);
  // The check from before is still told, as one from before the last change.
  assert.ok(text.includes("human:me"));
  // Both fit together, so it is one more version and no merge, and nothing of the trying is left.
  assert.deepEqual(
    versionsIn(root, "P.md").map(({ checked, name }) => [name, checked]),
    [
      ["Agent", false],
      ["iii", true],
      ["Agent", false],
      ["Agent", false],
    ]
  );
  assert.equal(gitIn(root, "log", "--all", "--merges", "--format=%H"), "");
  assert.ok(!existsSync(nodePath.join(root, ".git", "obsidian-together")));
});

test("a check made after an agent read the note never stands on the agent's words, at no moment", async () => {
  const root = await knowledgeVault();
  const path = "P.md";
  await ok(root, call(create, { content: long("top", "end"), path }));
  // Nobody had checked it when the agent read it, so git would take the person's check over.
  const { revision } = await ok(root, call(read, { path }));
  await check(root, path);
  await ok(root, call(edit, { content: long("TOP", "end"), path, revision }));
  const versions = versionsIn(root, path);
  assert.deepEqual(
    versions.map(({ checked, name }) => [name, checked]),
    [
      ["Agent", false],
      ["iii", true],
      ["Agent", false],
    ]
  );
  // The worker may stop after any of them: what main says then is one of these.
  const wrong = versions.filter(
    ({ checked, text }) => checked === true && text.includes("TOP")
  );
  assert.deepEqual(wrong, []);
  assert.match(versions[0]?.text ?? "", /human:me/u);
});

test.each([
  { choice: { keep: "write" }, isStill: false },
  { choice: { keep: "text", text: sly("12 March\n") }, isStill: false },
  // What the vault had is what the person checked.
  { choice: { keep: "vault" }, isStill: true },
] as const)(
  "a conflict an agent settles is the agent's text, whichever side it takes: $choice.keep",
  async ({ choice, isStill }) => {
    const root = await knowledgeVault();
    const path = "Ana.md";
    const born = (day: string) => ANA.replace("9 March", day);
    await ok(root, call(create, { content: ANA, path }));
    const { revision } = await ok(root, call(read, { path }));
    await ok(root, call(edit, { content: born("10 March"), path, revision }));
    await check(root, path);
    await no(root, call(edit, { content: born("11 March"), path, revision }));
    const waiting = await ok(root, call(conflicts, {}));
    await ok(
      root,
      call(resolve, {
        choices: [{ ...choice, path }],
        conflict: waiting.conflicts[0]?.conflict ?? "",
      })
    );
    assert.equal(await isChecked(root, path), isStill);
    // One change settles it, with the marks in it: only the person's own say that it is checked.
    const checks = versionsIn(root, path).filter(
      ({ checked }) => checked === true
    );
    assert.deepEqual(
      checks.map(({ name }) => name),
      ["iii"]
    );
  }
);

test("a text brought back is what it was, with the check it had then", async () => {
  const root = await knowledgeVault();
  await ok(root, call(create, { content: ANA, path: "Ana" }));
  const { commit } = await check(root, "Ana.md");
  const checked = await inFolder(root, "Ana.md");
  await ok(root, call(append, { path: "Ana", text: "Wrong." }));
  await ok(root, call(restore, { path: "Ana", revision: commit }));
  assert.equal(await inFolder(root, "Ana.md"), checked);
  await ok(root, call(append, { path: "Ana", text: "Wrong again." }));
  await ok(root, call(remove, { path: "Ana" }));
  const { id } = await shownOf(root, "Ana.md");
  await page(root, call(bringBack, { commit, id }));
  assert.equal(await inFolder(root, "Ana.md"), checked);
  // It is that note again: nothing of it is left in the bin.
  const left = await ok(root, call(bin, {}));
  assert.deepEqual(left.notes, []);
});

test("only the version the person saw gets their check", async () => {
  const root = await knowledgeVault();
  await ok(root, call(create, { content: ANA, path: "Ana" }));
  const { commit, id } = await shownOf(root, "Ana.md");
  await ok(root, call(append, { path: "Ana", text: "Unseen." }));
  const late = await onPage(root, call(checkNote, { commit, id }));
  assert.ok(late._tag === "Failure");
  assert.equal(late.failure._tag, "RevisionNotFound");
  assert.equal(await isChecked(root, "Ana.md"), false);
});

test("a text without a type is refused and says what is missing; the person's own notes stay as they are", async () => {
  const root = await knowledgeVault({ "Mine.md": "just words\n" });
  const refused = await no(
    root,
    call(create, { content: "# Ana\n", path: "Ana" })
  );
  assert.equal(refused._tag, "NotInFormat");
  assert.match(refused.message, /type: Person/u);
  // The first change put the format's own file there, and no edit gets at it either.
  const { commit } = await ok(root, call(create, { content: ANA, path: "B" }));
  const edits = await refusals(root, [
    call(edit, { content: ANA, path: "index", revision: commit }),
  ]);
  assert.match(JSON.stringify(edits), /keeps this name/u);
  const kept = await refusals(
    root,
    ["index", "People/index", "log"].map((path) =>
      call(create, { content: ANA, path })
    )
  );
  assert.equal(JSON.stringify(kept).match(/keeps this name/gu)?.length, 3);
  await ok(root, call(append, { path: "Mine", text: "more words" }));
  assert.equal(await inFolder(root, "Mine.md"), "just words\nmore words\n");
  // What the person writes in the folder is theirs: no mark is added.
  await writeFile(nodePath.join(root, "Own.md"), ANA);
  await ok(root, call(list, {}));
  assert.equal(await inFolder(root, "Own.md"), ANA);
  const mine = await shownOf(root, "Mine.md");
  assert.equal(mine.checked, null);
});

test("the contents say what is where, and nothing of them is stored", async () => {
  const root = await knowledgeVault();
  await ok(
    root,
    Effect.gen(function* some() {
      yield* call(create, { content: ANA, path: "People/Ana" });
      yield* call(create, { content: "---\ntype: Plan\n---\n", path: "Trip" });
      yield* call(appendDaily, { date: "2027-01-02", text: "met Ann" });
    })
  );
  const top = await ok(root, call(contents, {}));
  assert.deepEqual(top.folders, [{ notes: 1, path: "People" }]);
  assert.deepEqual(
    top.notes.map(({ path, title, type }) => [path, title, type]),
    [
      ["2027-01-02.md", "2027-01-02", "Day"],
      ["Trip.md", "Trip", "Plan"],
    ]
  );
  const people = await ok(root, call(contents, { folder: "People/" }));
  assert.deepEqual(people.notes, [
    {
      description: "My sister.",
      path: "People/Ana.md",
      title: "Ana",
      type: "Person",
      unchecked: true,
    },
  ]);
  assert.equal(
    await inFolder(root, "index.md"),
    '---\nokf_version: "0.3"\n---\n'
  );
  // The format's own file is no note anywhere.
  const { notes } = await ok(root, call(list, {}));
  assert.equal(notes.length, 3);
  const found = await ok(root, call(search, { query: "okf_version" }));
  assert.equal(found.total, 0);
  const shown = await page(root, call(pageNotes, {}));
  assert.ok(shown.notes.every(({ path }) => path !== "index.md"));
});

test("a device's change stays as the person made it", async () => {
  const root = await knowledgeVault();
  await ok(root, call(create, { content: ANA, path: "Ana" }));
  // Short, since these tests let a device send 64 bytes at most.
  const mine = "---\ntype: Person\n---\nMine.\n";
  await ok(
    root,
    call(push, {
      base: gitIn(root, "rev-parse", "main"),
      device: "laptop",
      edits: [{ content: mine, path: "Ana.md" }],
      operation: "operation-of-the-laptop",
    })
  );
  assert.equal(await inFolder(root, "Ana.md"), mine);
});

test("without the setting nothing of this happens", async () => {
  const root = await vault();
  await ok(root, call(create, { content: sly("one\n"), path: "A" }));
  assert.equal(await inFolder(root, "A.md"), sly("one\n"));
  const { notes } = await ok(root, call(list, {}));
  assert.deepEqual(
    notes.map(({ path, unchecked }) => [path, unchecked]),
    [["A.md", false]]
  );
  const shown = await shownOf(root, "A.md");
  assert.equal(shown.checked, null);
});
