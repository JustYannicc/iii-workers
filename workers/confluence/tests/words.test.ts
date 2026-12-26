// What the lines say, word for word, where a wrong word would have the person approve something else:
// who sees what is under a page, who is mailed, what is blacked out, and how a page looks.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import {
  deletePageAsked,
  renameBlogPostAsked,
  updatePageAsked,
} from "../src/contracts/asked.ts";
import { NO_EDITOR, OPENS, SHUTS } from "../src/names/access.ts";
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
    `Make ${PAGE} seen by whoever sees its place, edited by its own list only. It is open to whoever sees its place now. 1 on its list: "Ada Lovelace can edit"${AS}`
  );
  assert.equal(
    state("VIEW_RESTRICTED", "OPEN", []),
    `Make ${PAGE} seen, with all under it, by its own list only. It is open to whoever sees its place now. 0 on its list: nobody${AS}`
  );
});

const adding = (
  operation: string,
  now: string,
  had = "nothing",
  names: Given = {},
  as: Given = {}
) =>
  lineOf(
    "api::add-page-permissions",
    joined(as, {
      body: {
        permissions: [
          {
            operation,
            principals: [{ principalId: "u-1", principalType: "user" }],
          },
        ],
      },
      id: 101,
      names: joined(
        page,
        { had: [had], people: ["Ada Lovelace"], state: now },
        names
      ),
    })
  );
test("a list reaches what is under the page only where it decides who views", () => {
  const under = /, and all under it for viewing/u;
  assert.doesNotMatch(adding("update", "EDIT_RESTRICTED"), under);
  assert.match(adding("update", "VIEW_RESTRICTED"), under);
  assert.match(adding("read", "OPEN"), under);
});

test("whoever may edit and is added for viewing loses the right to edit, and the line says so", () => {
  const loses = /view for "Ada Lovelace" \(id u-1\) \(LOSES editing\)/u;
  const others = { keeps: [], opens: [] };
  assert.match(adding("read", "EDIT_RESTRICTED", "can edit", others), loses);
  assert.match(adding("read", "VIEW_RESTRICTED", "can edit", others), loses);
  assert.doesNotMatch(adding("read", "OPEN", "can view"), /LOSES/u);
  assert.doesNotMatch(adding("update", "OPEN", "can edit"), /LOSES/u);
});

test("whoever may still edit through something else loses it by name only, and the line says through what", () => {
  const losing = (now: string, keeps: readonly string[]) =>
    adding("read", now, "can edit", { keeps, opens: [] });
  assert.match(
    losing("OPEN", []),
    /\(LOSES editing by name, may keep it while it is open\)\. As/u
  );
  assert.match(
    losing("EDIT_RESTRICTED", ["the group editors"]),
    /\(LOSES editing by name, may keep it by "the group editors"\)\. As/u
  );
  assert.match(
    adding("read", "EDIT_RESTRICTED", "can edit"),
    /refused: names\.keeps has to say through whom/u
  );
  // Where that has no room, "by name" still says that it is not all.
  assert.match(
    losing(
      "VIEW_RESTRICTED",
      Array.from({ length: 6 }, (_, at) => `the group editors ${at}`)
    ),
    /\(LOSES editing by name\)\. As/u
  );
});

test("while a page is open its last editor loses it by name only, whichever way they go to view", () => {
  const byName =
    /\(LOSES editing by name, may keep it while it is open\)\. As/u;
  const last = adding("read", "OPEN", "can edit", {
    keeps: [],
    opens: [NO_EDITOR],
  });
  assert.match(last, /\(open now\), "nobody left who may edit by name"/u);
  assert.match(last, byName);
  for (const [principalType, who] of [
    ["user", { people: ["Ada"] }],
    ["group", { groups: ["editors"] }],
  ] as const) {
    const line = replacing(
      joined({ had: ["can edit"], loses: [], state: "OPEN" }, who),
      [
        {
          operation: "read",
          principals: [{ principalId: "x-1", principalType }],
        },
      ]
    );
    assert.match(line, /nobody left who may edit by name\. OFF/u);
    assert.match(line, byName);
  }
});

/** The line where the group that can edit is added for viewing. */
const group = (opens: readonly string[]) =>
  lineOf("api::add-page-permissions", {
    body: {
      permissions: [
        {
          operation: "read",
          principals: [{ principalId: "g-1", principalType: "group" }],
        },
      ],
    },
    id: 101,
    names: joined(page, {
      groups: ["editors"],
      had: ["can edit"],
      opens,
      state: "EDIT_RESTRICTED",
    }),
  });
test("adding for viewing says when it takes the last who may edit, and a whole group then loses it for sure", () => {
  const words = { opens: [NO_EDITOR] };
  assert.equal(
    adding("read", "EDIT_RESTRICTED", "can edit", { keeps: [], ...words }),
    `Change who opens ${PAGE}, and all under it for viewing (open to view now), "nobody left who may edit by name": view for "Ada Lovelace" (id u-1) (LOSES editing)${AS}`
  );
  assert.match(
    adding("read", "EDIT_RESTRICTED", "can edit", { keeps: [] }),
    /refused: names\.opens has to say whether that leaves nobody/u
  );
  assert.match(group([NO_EDITOR]), /"editors" \(LOSES editing\)\. As/u);
  assert.match(
    group([]),
    /"editors" \(LOSES editing by name, may keep it by another entry\)\. As/u
  );
});

/** The first of a group's people, or a person, gets the right to view, and `second` edits. */
const swapping = (first: string, second: string, names: Given) =>
  replacing(joined({ had: ["can edit", "can edit"], loses: [] }, names), [
    {
      operation: "read",
      principals: [{ principalId: "x-1", principalType: first }],
    },
    {
      operation: "update",
      principals: [{ principalId: "x-2", principalType: second }],
    },
  ]);
test("a new list that lets a group edit takes editing from nobody for sure, nor from a group's people", () => {
  const people = ["Ada"];
  assert.match(
    swapping("user", "group", { groups: ["ops"], people }),
    /view for "Ada" \(id x-1\) \(LOSES editing by name, may keep it by another entry\)/u
  );
  assert.match(
    swapping("group", "user", { groups: ["ops"], people }),
    /view for the group "ops" \(LOSES editing by name, may keep it by another entry\)/u
  );
  assert.match(
    swapping("user", "user", { people: ["Ada", "Bentley"] }),
    /view for "Ada" \(id x-1\) \(LOSES editing\); edit/u
  );
});

const replacing = (names: Given, permissions: Given[string] = []) =>
  lineOf("api::set-page-permissions", {
    body: { permissions },
    id: 101,
    names: joined(page, { state: "VIEW_RESTRICTED" }, names),
  });
test("a list that is replaced names who falls off it, what the others could do, and that it may open", () => {
  assert.equal(
    replacing(
      { had: ["can edit"], loses: ["Bentley can edit"], people: ["Ada"] },
      [
        {
          operation: "read",
          principals: [{ principalId: "u-1", principalType: "user" }],
        },
      ]
    ),
    `Set the list of ${PAGE}, and all under it for viewing (closed now), nobody left who may edit by name. OFF: "Bentley can edit". ON: view for "Ada" (id u-1) (LOSES editing)${AS}`
  );
  const loses = ["Bentley can edit"];
  assert.equal(
    replacing({ loses, opens: [OPENS] }),
    `Set the list of ${PAGE}, and all under it for viewing (closed now), left empty, which "may open it to the space". OFF: "Bentley can edit". ON: nobody${AS}`
  );
  assert.match(replacing({ loses }), /refused: names\.opens has to be/u);
  assert.match(
    replacing({ opens: [OPENS] }),
    /refused: names\.loses has to say who falls off/u
  );
  assert.match(
    lineOf("api::delete-page-permissions", {
      id: 101,
      names: joined(page, { listed: loses, opens: [], state: "OPEN" }),
    }),
    /refused: names\.opens has to be/u
  );
});

const LONG = "The roof of the old barn in winter";
const LONG_CALL = {
  account: "work",
  names: { space: "Engineering Platform", title: LONG },
  site: "example.atlassian.net",
};
/** Twelve on a list: eight people who view, one who edits and three groups. */
const TWELVE = [
  ...Array.from(
    { length: 8 },
    (_, at) => `Bartholomew Cumberbatch ${at} can view`
  ),
  "Ada Lovelace can edit",
  "the group editors can edit",
  "the group ops can view",
  "the group visitors can view",
];
const MORE =
  '. More: open the whole call. As account "work" on "example.atlassian.net"';
const turned = (to: string, now: string) =>
  lineOf("api::set-page-restriction-state", {
    ...LONG_CALL,
    body: { state: to },
    id: 101,
    names: joined(LONG_CALL.names, { listed: TWELVE, state: now }),
  });
test("a page with twelve on its list can be opened and closed: the line counts them and asks for the whole call", () => {
  const people = `9 people, 3 groups${MORE}`;
  const opened = turned("OPEN", "VIEW_RESTRICTED");
  assert.match(opened, /open to whoever sees its place \(closed now\)\./u);
  assert.ok(opened.endsWith(`12 may lose their place on its list: ${people}`));
  const closed = turned("VIEW_RESTRICTED", "OPEN");
  assert.match(
    closed,
    /seen, with all under it, by its own list only \(open now\)/u
  );
  assert.ok(closed.endsWith(`12 on its list: ${people}`));
  assert.ok(
    turned("EDIT_RESTRICTED", "OPEN").endsWith(`12 on its list: ${people}`)
  );
});

test("a list of twelve is replaced in one call, which says how many go and who loses editing", () => {
  const nine = Array.from({ length: 9 }, (_, at) => ({
    principalId: `u-${at}`,
    principalType: "user",
  }));
  const line = lineOf("api::set-page-permissions", {
    ...LONG_CALL,
    body: { permissions: [{ operation: "read", principals: nine }] },
    id: 101,
    names: joined(LONG_CALL.names, {
      had: nine.map((_, at) => (at < 2 ? "can edit" : "nothing")),
      loses: TWELVE,
      people: nine.map((_, at) => `Bartholomew ${at}`),
      state: "VIEW_RESTRICTED",
    }),
  });
  assert.ok(
    line.endsWith(
      `, nobody left who may edit by name. OFF: 9 people, 3 groups. ON: view for 9 people, 2 LOSE editing${MORE}`
    ),
    line
  );
  assert.match(
    replacing({
      loses: ["ANYONE ON THE INTERNET can view", ...TWELVE],
      opens: [OPENS],
    }),
    /OFF: "?ANYONE ON THE INTERNET can view"?, 9 people, 3 groups\. /u
  );
});

test("somebody can be added for viewing where names are long too, and what they lose is said", () => {
  const { names: long, ...account } = LONG_CALL;
  const lines = ["OPEN", "EDIT_RESTRICTED", "VIEW_RESTRICTED"].flatMap((now) =>
    [[], ["the group site-admins-example"]].map((keeps) =>
      adding(
        "read",
        now,
        "can edit",
        {
          ...long,
          keeps,
          opens: keeps.length === 0 ? [NO_EDITOR] : [],
          people: ["Bartholomew Cumberbatch"],
        },
        account
      )
    )
  );
  for (const line of lines) {
    assert.match(line, /^Change who opens .*\(LOSES editing/u);
  }
});

/** The line for taking `person` off a list on which these entries of theirs stand. */
const takingOff = (
  person: string,
  listed: readonly string[],
  names: Given = {},
  more: Given = {}
) =>
  lineOf(
    "api::delete-page-permissions",
    joined(
      {
        id: 101,
        names: joined(
          page,
          {
            listed: listed.map((can) => `${person} ${can}`),
            opens: [],
            people: [person],
            state: "VIEW_RESTRICTED",
          },
          names
        ),
        "principal-id": "712020:7d4ef5a1b2c3",
        "principal-type": "user",
      },
      more
    )
  );
const EDITING = { operation: "update" };
test("whoever is taken off a list stands there once, with what they can do, whichever way the call names them", () => {
  const opens = { opens: [OPENS] };
  const after = `off the list of ${PAGE}, and all under it for viewing (closed now), which "may open it to the space"${AS}`;
  // An entry for editing is all they have on it: without it they can't view it by name either.
  for (const more of [{}, EDITING]) {
    assert.equal(
      takingOff("Ada Lovelace", ["can edit"], opens, more),
      `Take "Ada Lovelace" (id …a1b2c3), who can edit, ${after}`
    );
  }
  assert.equal(
    takingOff("Ada Lovelace", ["can view"], opens),
    `Take "Ada Lovelace" (id …a1b2c3), who can view, ${after}`
  );
  assert.match(
    takingOff(
      "Ada",
      [],
      {
        groups: ["editors"],
        listed: ["the group editors can edit"],
        people: [],
      },
      { ...EDITING, "principal-id": "g-1", "principal-type": "group" }
    ),
    /^Take the group "editors", who can edit, off the list of .*\(closed now\)\. As/u
  );
});

test("an entry that is not theirs, or has another right than the call, stands there whole", () => {
  for (const [listed, said] of [
    ["Ada can dance can edit", '"Ada can dance can edit"'],
    ["Bentley can edit", '"Bentley can edit"'],
  ] as const) {
    assert.ok(
      takingOff("Ada", [], { listed: [listed] }).endsWith(
        `(closed now): ${said}${AS}`
      )
    );
  }
  assert.match(
    takingOff("Ada", ["can view"], {}, EDITING),
    /^Take "Ada" \(id …a1b2c3\) off .*, if they can edit: "Ada can view"\. As/u
  );
  assert.match(
    takingOff("Ada", [], {}, EDITING),
    /, if they can edit: nobody\. As/u
  );
});

test("taking off what no line can show says what does it instead", () => {
  const listed = Array.from({ length: 9 }, (_, at) => `Bentley ${at} can view`);
  assert.match(
    lineOf("api::delete-page-permissions", {
      id: 101,
      names: joined(page, { listed, opens: [OPENS], state: "OPEN" }),
    }),
    /; take them off one at a time by principal-id, or give \[\] as the whole new list with confluence::api::set-page-permissions$/u
  );
  assert.match(
    takingOff("Ada ".repeat(60).trim(), ["can edit"]),
    /; leave out account and site .* or give the others as the whole new list with confluence::api::set-page-permissions$/u
  );
});

test("one person can be taken off a list where names are long too, whatever that leaves", () => {
  const { names: long, ...account } = LONG_CALL;
  const calls = [page, long].flatMap((where) =>
    ["Ada Lovelace", "Bartholomew Cumberbatch"].flatMap((person) =>
      ["OPEN", "VIEW_RESTRICTED"].flatMap((now) =>
        [[], [OPENS], [NO_EDITOR]].flatMap((opens) =>
          [{}, EDITING].flatMap((right) =>
            [{}, account].map((as) =>
              takingOff(
                person,
                ["can edit"],
                { ...where, opens, state: now },
                { ...right, ...as }
              )
            )
          )
        )
      )
    )
  );
  assert.equal(calls.length, 96);
  assert.deepEqual(
    calls.filter((line) => !line.startsWith("Take ")),
    []
  );
});

const mentioningIds = (
  ids: readonly string[],
  people: readonly string[],
  more: Given = LONG_CALL
) =>
  updatePageAsked.shown(
    joined(more, {
      id: "101",
      names: joined(LONG_CALL.names, {
        formatting: [],
        people,
        status: "current",
      }),
      storage: `<p>${ids.map((id) => `<ac:link><ri:user ri:account-id="${id}" /></ac:link>`).join(" ")}</p>`,
      version: 4,
    })
  );
const mentioning = (count: number) => {
  const ids = Array.from({ length: count }, (_, at) => `u-${at}`);
  return mentioningIds(
    ids,
    ids.map((id) => `Bartholomew Cumberbatch ${id}`)
  );
};
const smartLink = joined(page, { kind: "smart link" });
const oneRight = (key: string, names: Given) =>
  lineOf(`api-v1::${key}-content-restriction`, {
    accountId: "u-1",
    id: "901",
    names: joined(smartLink, { people: ["Ada"] }, names),
    operationKey: "read",
  });
test("giving or taking one right to a smart link says whom it shuts out or lets in, and needs no list", () => {
  const ITS = 'the smart link "Roof" in "Engineering"';
  assert.equal(
    oneRight("add-user-to", { shuts: [SHUTS] }),
    `Give "Ada" (id u-1) the right to view ${ITS}, which "shuts out everyone else"${AS}`
  );
  assert.equal(
    oneRight("add-user-to", { shuts: [] }),
    `Give "Ada" (id u-1) the right to view ${ITS}${AS}`
  );
  assert.equal(
    oneRight("remove-user-from", { opens: [OPENS] }),
    `Take "Ada" (id u-1) off the list of who can view ${ITS}, left empty, which "may open it to the space"${AS}`
  );
  assert.match(
    oneRight("add-user-to", {}),
    /refused: names\.shuts has to say/u
  );
});

const FIVE = Array.from(
  { length: 5 },
  (_, at) => `Bartholomew Cumberbatch ${at}`
);
const onBoth = [
  ...FIVE.map((name) => `${name} can view`),
  ...FIVE.map((name) => `${name} can edit`),
];
const emptied = (listed: readonly string[]) =>
  lineOf("api-v1::delete-restrictions", {
    id: "901",
    names: joined(smartLink, { listed, opens: [OPENS] }),
  });
test("somebody on both lists of a smart link is counted once for each right", () => {
  assert.match(
    emptied(onBoth),
    /"may open it to the space": 5 people can view, 5 people can edit\. More/u
  );
  assert.match(
    emptied([
      "ANYONE ON THE INTERNET can view",
      ...onBoth,
      "the group ops can edit",
    ]),
    /: ANYONE ON THE INTERNET, 5 people can view, 5 people, 1 group can edit\. More/u
  );
  assert.match(
    emptied(["Ada can view", "Ada can edit"]),
    /: "Ada can view", "Ada can edit"\. As/u
  );
});

const replaced = (user: readonly string[], people: readonly string[]) =>
  lineOf("api-v1::update-restrictions", {
    body: [
      {
        operation: "read",
        restrictions: { user: user.map((accountId) => ({ accountId })) },
      },
    ],
    id: "901",
    names: joined(smartLink, {
      listed: onBoth,
      loses: [],
      opens: [],
      people,
    }),
  });
test("whoever is not signed in is never one of a number", () => {
  const ids = [...FIVE.map((_, at) => `u-${at}`), "anonymous"];
  assert.match(
    replaced(ids, FIVE),
    /ON: view for ANYONE ON THE INTERNET, 5 people\. More: open the whole call/u
  );
  for (const id of ["Anonymous", "ANONYMOUS", " anonymous "]) {
    assert.match(
      replaced([...ids.slice(0, 5), id], FIVE),
      /ON: view for ANYONE ON THE INTERNET, 5 people\./u
    );
  }
  assert.match(
    replaced(["u-1", "u-1"], ["Ada"]),
    /refused: body holds something no line can show/u
  );
  // Nor when somebody writes that account into a page, among many.
  const mentioned = mentioningIds(ids, FIVE, {});
  assert.match(mentioned, /It names ANYONE ON THE INTERNET, 5 people\. More/u);
});

test("a post gets a new title by itself, without the whole call", () => {
  const names = joined(page, { status: "current" });
  const renamed = { id: "201", names, title: "News" };
  assert.equal(
    renameBlogPostAsked.shown(renamed),
    `Rename the blog post "Roof" in "Engineering" to "News", mailing its watchers, over any open draft${AS}`
  );
  assert.match(
    renameBlogPostAsked.shown({
      ...renamed,
      names: joined(names, { status: "trashed" }),
    }),
    /refused: .* this one is trashed: confluence::api::update-blog-post brings it back/u
  );
  assert.match(
    renameBlogPostAsked.shown({ ...renamed, title: " Roof " }),
    /refused: it has that title already/u
  );
  assert.match(
    renameBlogPostAsked.shown({ ...renamed, title: "  " }),
    /refused: title has to be more than spaces/u
  );
  assert.match(
    renameBlogPostAsked.shown({ ...renamed, title: "x".repeat(200) }),
    /to "x+…" \(200 characters\), mailing/u
  );
});

test("a page that mentions eight people is written: the line says how many, and names one alone", () => {
  assert.ok(
    mentioning(8).endsWith(`. It names 8 people${MORE}`),
    mentioning(8)
  );
  assert.match(mentioning(1), /It names "Bartholomew Cumberbatch u-0"\. As/u);
});

const templated = (body: Given, names: Given = {}) =>
  lineOf("api-v1::update-content-template", {
    body: joined(
      {
        body: {
          storage: { representation: "storage", value: "<p>Date:</p>" },
        },
        name: "Notes",
        space: { key: "ENG" },
        templateId: "t-1",
        templateType: "page",
      },
      body
    ),
    names: joined(
      { about: "", key: "ENG", space: "Engineering", title: "Notes" },
      names
    ),
  });
test("a changed template says which labels go off it, and takes nothing left out", () => {
  const whole = { description: "", labels: [] };
  const line = templated(whole, { about: "For all", loses: ["old", "plan"] });
  assert.match(
    line,
    /, for everyone in it, OFF it the labels "old", "plan", no longer about "For all": /u
  );
  assert.match(line, /without labels/u);
  assert.match(templated(whole), /refused: names\.loses/u);
  assert.match(
    templated({ description: "" }, { loses: [] }),
    /refused: body\.labels/u
  );
  assert.match(
    templated({ labels: [] }, { loses: [] }),
    /refused: body\.description/u
  );
});

test("a new text says what it loses of the old one, and plain text over more than paragraphs is refused", () => {
  const names = joined(page, {
    formatting: [
      "2 tables",
      "1 mention",
      "picture plan.png",
      "comment 1f2e on the old beam",
    ],
    status: "current",
  });
  const change = { id: "101", names, version: 4 };
  const table = "<table><tbody><tr><td>Dry</td></tr></tbody></table>";
  assert.match(
    updatePageAsked.shown({ ...change, storage: table }),
    /, LOSING 1 table, 1 mention, picture "plan\.png", the place of the comment on "the old beam": text /u
  );
  assert.match(
    updatePageAsked.shown({ ...change, text: "Dry" }),
    /refused: plain text would drop 2 tables, 1 picture, 1 mention, 1 place of an inline comment\. .* send that as storage/u
  );
  const pictures = Array.from(
    { length: 12 },
    (_, at) => `picture barn-${at}.png`
  );
  assert.match(
    updatePageAsked.shown({
      ...change,
      names: joined(names, { formatting: pictures }),
      storage: "<p>Dry</p>",
    }),
    /, LOSING 12 pictures: text "Dry", .* More: open the whole call/u
  );
  const { formatting: _formatting, ...unsaid } = names;
  assert.match(
    updatePageAsked.shown({ ...change, names: unsaid, storage: table }),
    /refused: names\.formatting has to be/u
  );
  const document = (type: string) =>
    lineOf("api::update-page", {
      body: {
        body: {
          representation: "atlas_doc_format",
          value: JSON.stringify({
            content: [{ content: [{ text: "Dry", type: "text" }], type }],
            type: "doc",
            version: 1,
          }),
        },
        id: "101",
        status: "current",
        title: "Roof",
        version: { number: 5 },
      },
      id: 101,
      names: joined(page, { formatting: ["1 heading"], status: "current" }),
    });
  assert.match(document("paragraph"), /LOSING 1 heading/u);
  assert.doesNotMatch(document("heading"), /LOSING/u);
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
      names: joined(page, { day: "2026-12-01", now: "4" }),
    }),
    /^Put .* back from version 4 to 2 of "2026-12-01", its title too, mailing its watchers, and may tell whoever the old text mentions/u
  );
});

test("a page from the trash says where it may land, and takes no other owner, parent, title or status", () => {
  const stored = "<p>Dry</p>";
  const broughtBack = (body: Given) =>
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
    broughtBack({}),
    `Bring back from the trash ${PAGE}, maybe at the top of its space, so more people may see it, mailing its watchers, with the text it holds "Dry": as version "5"${AS}`
  );
  for (const other of [
    { ownerId: "u-1" },
    { parentId: "102" },
    { title: "Attic" },
  ]) {
    assert.match(
      broughtBack(other),
      /^This will be refused: .*with its old text and title only/u
    );
  }
  assert.match(
    broughtBack({ status: "draft" }),
    /refused: body\.status has to be/u
  );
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

const broughtBack = (
  count: number,
  called = "Bartholomew Cumberbatch",
  more: Given = {}
) => {
  const ids = Array.from({ length: count }, (_, at) => `u-${at}`);
  const stored = `<p>Mind the beam up there, ${ids.map((id) => `<ac:link><ri:user ri:account-id="${id}" /></ac:link>`).join(" ")}</p>`;
  return lineOf(
    "api::update-page",
    joined(
      {
        body: {
          body: { representation: "storage", value: stored },
          id: "101",
          status: "current",
          title: LONG,
          version: { number: 5 },
        },
        id: 101,
        names: {
          people: ids.map((id) => `${called} ${id}`),
          space: "Engineering",
          status: "trashed",
          stored,
          title: LONG,
        },
      },
      more
    )
  );
};
test("a page that mentions people comes back from the trash, each of them named once or counted", () => {
  for (const count of [2, 8, 40]) {
    assert.match(
      broughtBack(count),
      new RegExp(
        `^Bring back from the trash the page .*, maybe atop its space, seen by more people, .*It names ${count} people\\. More`,
        "u"
      )
    );
  }
  // One long name has no room either, and a short one stands there once.
  assert.match(broughtBack(1), /It names 1 person\. More/u);
  const alone = broughtBack(1, "Ada");
  assert.equal(alone.split("Ada u-0").length, 2, alone);
  assert.match(
    broughtBack(8, "Ada", {
      account: "somebody@example.com",
      site: "a-long-name.example.net",
    }),
    /refused: .*; a person brings it back in Confluence, from the space's trash/u
  );
});

const LOST = ["1 table", "1 heading", "picture plan.png"];
const givenAway = (more: Given, formatting: readonly string[], text: string) =>
  lineOf("api::update-page", {
    ...LONG_CALL,
    body: joined(
      {
        body: { representation: "storage", value: text },
        id: "101",
        status: "current",
        title: LONG,
        version: { number: 5 },
      },
      more
    ),
    id: 101,
    names: joined(LONG_CALL.names, {
      formatting,
      ...("ownerId" in more && { people: ["Bartholomew Cumberbatch"] }),
      status: "current",
    }),
  });
test("a new owner and a new text that don't fit one line go one after the other, as the refusal says", () => {
  const owner = { ownerId: "u-1" };
  const PLAIN = "<p>Dry</p>";
  assert.match(
    givenAway(owner, LOST, PLAIN),
    /refused: .*; do one after the other: first the new owner or place with the text it has, then the new text$/u
  );
  assert.match(
    givenAway(owner, [], PLAIN),
    /^Change .*owned by "Bartholomew Cumberbatch"/u
  );
  assert.match(givenAway({}, LOST, PLAIN), /^Change .*LOSING 1 table/u);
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
      names: joined(page, { formatting: [], status: "current" }),
    }),
    /^Turn into a draft, DELETING any with others' text, the page/u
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
