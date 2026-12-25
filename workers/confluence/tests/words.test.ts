// What the lines say, word for word, where a wrong word would have the person approve something else:
// who sees what is under a page, who is mailed, what is blacked out, and how a page looks.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { deletePageAsked } from "../src/contracts/asked.ts";
import { FIELD, joined, OPTION, PICTURE, ROW } from "./examples.ts";

const AS = ". As default account";
const page = { space: "Engineering", title: "Roof" };
const PAGE = 'the page "Roof" in "Engineering"';
const lineOf = (key: string, call: Given) =>
  functions.lineOf(`confluence::${key}`, call) ?? assert.fail(key);

const state = (to: string, now: string, listed: readonly string[]) =>
  lineOf("api::set-page-restriction-state", {
    body: { state: to },
    id: 101,
    names: joined(page, { listed, state: now }),
  });

test("closing editing says nothing of what is under a page, closing viewing does, and both name the list", () => {
  assert.equal(
    state("EDIT_RESTRICTED", "OPEN", ["Ada Lovelace can edit"]),
    `Make ${PAGE} seen by whoever sees its place, edited by its own list only. It is open to whoever sees its place now. On its list: "Ada Lovelace can edit"${AS}`
  );
  assert.equal(
    state("VIEW_RESTRICTED", "OPEN", []),
    `Make ${PAGE} seen, with all under it, by its own list only. It is open to whoever sees its place now. On its list: nobody${AS}`
  );
});

const adding = (operation: string, now: string) =>
  lineOf("api::add-page-permissions", {
    body: {
      permissions: [
        {
          operation,
          principals: [{ principalId: "u-1", principalType: "user" }],
        },
      ],
    },
    id: 101,
    names: joined(page, {
      had: ["nothing"],
      people: ["Ada Lovelace"],
      state: now,
    }),
  });
test("a list reaches what is under the page only where it decides who views", () => {
  const under = /, and all under it for viewing/u;
  assert.doesNotMatch(adding("update", "EDIT_RESTRICTED"), under);
  assert.match(adding("update", "VIEW_RESTRICTED"), under);
  assert.match(adding("read", "OPEN"), under);
});

test("a list of six people can be replaced: the line says how many leave it", () => {
  const six = Array.from(
    { length: 6 },
    (_, at) => `Bartholomew Cumberbatch ${at} can view`
  );
  const line = lineOf("api::set-page-permissions", {
    body: { permissions: [] },
    id: 101,
    names: joined(page, { listed: six, state: "VIEW_RESTRICTED" }),
  });
  assert.match(line, /^Take ALL 6 ENTRIES \(read the list first\) off/u);
});

test("whoever is mailed by an archive or a deletion stands in the line", () => {
  assert.match(
    lineOf("api-v1::archive-pages", {
      body: { pages: [{ id: 101 }] },
      names: { spaces: ["Engineering"], titles: ["Roof"], under: ["0"] },
    }),
    /^Archive "Roof" in "Engineering", mailing who made them\./u
  );
  const trashed = { id: 101, names: joined(page, { under: "0" }) };
  const moved = `Move ${PAGE} to the trash, mailing its watchers${AS}`;
  assert.equal(lineOf("api::delete-page", trashed), moved);
  assert.equal(deletePageAsked.shown({ ...trashed, id: "101" }), moved);
  assert.match(
    lineOf("api-v1::delete-page-tree", {
      id: "101",
      names: joined(page, { below: "2" }),
    }),
    /to the trash, mailing its watchers\./u
  );
});

const ALL_ALONG = {
  copyAttachments: true,
  copyCustomContents: true,
  copyLabels: true,
  copyPermissions: true,
  copyProperties: true,
};
const placed = (here: string, there: string) => {
  const names = {
    below: "more than 250",
    space: here,
    target: "The plan of the whole roof",
    targetSpace: there,
    title: "The roof of the old barn",
  };
  const copying = {
    body: { copyDescendants: true, destinationPageId: "102" },
    id: "101",
    names,
  };
  const { below: _below, ...alone } = names;
  const move = { pageId: "101", position: "append", targetId: "102" };
  return {
    copy: lineOf("api-v1::copy-page", {
      body: { destination: { type: "parent_page", value: "102" } },
      id: "101",
      names: alone,
    }),
    everything: lineOf(
      "api-v1::copy-page-hierarchy",
      joined(copying, { body: joined(ALL_ALONG, copying.body) })
    ),
    move: lineOf("api-v1::move-page", { ...move, names }),
    tree: lineOf("api-v1::copy-page-hierarchy", copying),
  };
};
const ELSEWHERE = /; may mail watchers and people with tasks/u;
test("whom a copy or a move into another space can mail stands in every line, or the call is refused", () => {
  const [here, there] = ["E".repeat(30), "D".repeat(30)];
  for (const line of Object.values(placed(here, there))) {
    assert.ok(line.includes(here) && line.includes(there), line);
    assert.match(line, ELSEWHERE);
  }
  const { move, ...copies } = placed("E".repeat(50), "D".repeat(50));
  assert.match(move, ELSEWHERE);
  // Two such names leave a copy no room for whom it mails, and that is never what is left out.
  for (const line of Object.values(copies)) {
    assert.match(line, /^This will be refused: the person could not read all/u);
  }
  for (const line of Object.values(placed(here, "the same space"))) {
    assert.match(line, /in the same space/u);
    assert.doesNotMatch(line, ELSEWHERE);
  }
  const { copy } = placed(here, "the same space");
  assert.match(copy, /mailing whoever it mentions\. As/u);
  assert.match(
    lineOf("api-v1::copy-page", {
      body: { destination: { type: "space", value: "DOCS" } },
      id: "101",
      names: joined(page, { target: "Documentation" }),
    }),
    /to the space "Documentation", .*mailing whoever it mentions; may mail watchers and people with tasks\. As/u
  );
});

const passage = (from: number, to: number) => ({
  from,
  pointer: "/content/0/content/0/text",
  to,
});
const blackingOut = (body: Given) =>
  lineOf("api::post-redact-page", {
    body: joined({ createdAt: "2026-12-24T10:00:00.000Z" }, body),
    id: 101,
    names: page,
  });
test("blacking out says how many passages and how long, never their words, and what stays in old versions", () => {
  const redactions = [passage(0, 12), passage(20, 28), passage(40, 60)];
  assert.match(
    blackingOut({ body: { redactions }, cleanHistory: true }),
    /^Black out 3 passages in the text \(12, 8 and 20 characters\) of the page "Roof" in "Engineering", as of "2026-12-24T10:00:00\.000Z" \(mark [0-9a-f]{8}\), and DELETE FOR GOOD every old version that holds them\./u
  );
  assert.match(
    blackingOut({ body: { redactions: [passage(0, 12)] } }),
    /1 passage in the text \(12 characters\) .* but not in old versions/u
  );
  for (const body of [
    {},
    { body: { redactions: [] } },
    { body: { redactions: [{ pointer: "/content/0" }] } },
    { body: { redactions: [passage(12, 12)] } },
    { body: { redactions: [{ ...passage(0, 3), words: "secret" }] } },
  ]) {
    assert.match(blackingOut(body), /^This will be refused/u);
  }
});

const looking = (key: string, value: Given[string], names: Given = {}) =>
  lineOf("api::create-page-property", {
    body: { key, value },
    names: joined(page, names),
    "page-id": 101,
  });
const change = (what: string, to: string) =>
  `Change the ${what} of ${PAGE}, for everyone who reads it, to ${to}${AS}`;
test("a page's emoji, width and header image are said in words, and any other property is refused by its key", () => {
  assert.equal(
    looking("emoji-title-published", "1f3e0"),
    change("title emoji", "\u{1F3E0} (1f3e0)")
  );
  assert.equal(
    looking("content-appearance-published", "full-width"),
    change("width", "as wide as the window (full-width)")
  );
  const header = JSON.stringify({ id: PICTURE, position: 50 });
  assert.equal(
    looking("cover-picture-id-published", header, { picture: "roof.png" }),
    change("header image", 'the file "roof.png", 50% down')
  );
  assert.match(
    looking("emoji-title-draft", "1f3e0"),
    /the title emoji of the open draft of the page/u
  );
  assert.match(
    looking("our-app-flags", "1f3e0"),
    /refused: .*"our-app-flags"/u
  );
  for (const [key, value] of [
    ["emoji-title-published", "41-42"],
    ["emoji-title-published", { id: "1f3e0" }],
    ["content-appearance-published", "sideways"],
    ["cover-picture-id-published", { id: "https://example.com/pixel.png" }],
    [
      "cover-picture-id-published",
      { id: "https://images.unsplash.com/roof", onload: "x" },
    ],
  ] as const) {
    assert.match(looking(key, value), /refused: body\.value has to be/u);
  }
});

const renaming = (status: string, now: string) =>
  lineOf("api::update-page-title", {
    body: { status, title: "Attic" },
    id: 101,
    names: joined(page, { status: now }),
  });
test("a draft's title alone never publishes it", () => {
  assert.match(renaming("current", "draft"), /refused: it is draft now/u);
  assert.match(renaming("current", "trashed"), /refused: it is trashed now/u);
  assert.match(renaming("draft", "draft"), /^Rename the draft of/u);
});

test("an old version put back says that its text may tell people", () => {
  assert.match(
    lineOf("api-v1::restore-content-version", {
      body: {
        operationKey: "restore",
        params: { message: "Better", restoreTitle: true, versionNumber: 2 },
      },
      id: "101",
      names: joined(page, { day: "2026-12-01" }),
    }),
    /mailing its watchers, and may tell whoever the old text mentions/u
  );
});

test("a page from the trash says where it may land, and takes no other owner, parent, title or status", () => {
  const stored = "<p>Dry</p>";
  const back = (body: Given) =>
    lineOf("api::update-page", {
      body: joined(
        {
          body: { representation: "storage", value: stored },
          id: "101",
          status: "current",
          title: "Roof",
          version: { number: 5 },
        },
        body
      ),
      id: 101,
      names: joined(page, { status: "trashed", stored }),
    });
  assert.equal(
    back({}),
    `Bring back from the trash ${PAGE}, maybe at the top of its space, so more people may see it, mailing its watchers, with the text it holds "Dry": as version "5"${AS}`
  );
  for (const other of [
    { ownerId: "u-1" },
    { parentId: "102" },
    { title: "Attic" },
  ]) {
    assert.match(
      back(other),
      /^This will be refused: .*with its old text and title only/u
    );
  }
  assert.match(back({ status: "draft" }), /refused: body\.status has to be/u);
  const post = lineOf("api::update-blog-post", {
    body: {
      body: { representation: "storage", value: stored },
      id: "201",
      status: "current",
      title: "Roof",
      version: { number: 5 },
    },
    id: 201,
    names: joined(page, { status: "trashed", stored }),
  });
  assert.match(post, /^Bring back from the trash/u);
  assert.doesNotMatch(post, /top of its space/u);
});

test("turning a page into a draft says that unpublished text of others goes", () => {
  assert.match(
    lineOf("api::update-page", {
      body: {
        body: { representation: "storage", value: "<p>Dry</p>" },
        id: "101",
        status: "draft",
        title: "Roof",
        version: { number: 1 },
      },
      id: 101,
      names: joined(page, { status: "current" }),
    }),
    /^Turn into a draft, in place of its open one with colleagues' text, the page/u
  );
});

const row = { space: "Engineering", title: "Repairs" };
const REPAIRS = 'the database "Repairs" in "Engineering"';
const task = (plain: string | null) => ({
  [FIELD.task]: { plain, type: "text" },
});
test("rows of a database say each field, what it was and what it gets, and that a new row stays", () => {
  assert.equal(
    lineOf("api::create-database-entries", {
      body: {
        entries: [
          {
            values: {
              ...task("Fix the roof"),
              [FIELD.state]: { type: "select", value: [{ id: OPTION.wet }] },
            },
          },
          { values: task(null) },
        ],
      },
      id: "401",
      names: joined(row, { fields: ["Task", "State"], options: ["Wet"] }),
    }),
    `Add 2 rows to ${REPAIRS}, for everyone who sees it; only a person can remove them: "Task" "Fix the roof", "State" "Wet"; "Task" nothing. Fields left out may get defaults${AS}`
  );
  const changing = (plain: string | null, was: string, name: string) =>
    lineOf("api::update-database-entries", {
      body: { entries: [{ id: ROW, values: task(plain) }] },
      id: "401",
      names: joined(row, { fields: ["Task"], rows: [name], was: [was] }),
    });
  assert.equal(
    changing("Mend", "Fix (formatted)", "Fix (formatted)"),
    `Change 1 row of ${REPAIRS}, for everyone who sees it: in "Fix (formatted)" "Task" from "Fix (formatted)" to "Mend"${AS}`
  );
  assert.match(changing(null, "", ""), /in the row "00000000-[0-9a-f-]+"/u);
});

const withRows = (
  entries: Given[string],
  fields: readonly string[] = ["Task"]
) =>
  lineOf("api::create-database-entries", {
    body: { entries },
    id: "401",
    names: joined(row, { fields }),
  });
test("many rows are said by their number and their fields, and a value nobody could say is refused", () => {
  const line = withRows(
    Array.from({ length: 40 }, (_, at) => ({
      values: task(`Look at the beam number ${at}`),
    }))
  );
  assert.match(
    line,
    /^Add 40 rows .*: 40 cells in "Task" \(content [0-9a-f]{12}\): read them in the call first\. Fields left out may get defaults\. As/u
  );
  for (const entries of [
    [],
    [{ values: {} }],
    [{ values: { [FIELD.task]: { plain: "x", rich: {}, type: "text" } } }],
    [{ values: { [FIELD.task]: { type: "user", value: "u-1" } } }],
    [{ id: ROW, values: task("x") }],
  ]) {
    assert.match(withRows(entries), /^This will be refused/u);
  }
});

const archiving = (suppressNotifications: boolean | null) =>
  lineOf("api-v1::archive-pages", {
    body: { pages: [{ id: 101 }], suppressNotifications },
    names: { spaces: ["Engineering"], titles: ["Roof"], under: ["0"] },
  });
test("an archive says whether it mails", () => {
  assert.match(archiving(true), /"Engineering", with no mail\./u);
  for (const mails of [false, null]) {
    assert.match(archiving(mails), /"Engineering", mailing who made them\./u);
  }
});
