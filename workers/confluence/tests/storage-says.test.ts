// What a storage-format text says to the person asked: all its words, and by name what a line cannot
// show of it. Only what cannot be read at all, or mentions somebody nobody could name, is refused.
import assert from "node:assert/strict";

import type { Schema } from "effect";
import { test } from "vitest";

import { holdsSaid } from "../src/holds-said.ts";
import { textToStorage } from "../src/storage.ts";
import {
  bodySays,
  bodyText,
  holdsOf,
  mentions,
  readStorage,
} from "../src/texts.ts";

const NAMES = new Map([
  ["u-1", "Ada Lovelace"],
  ["u-2", "Bentley"],
]);
const called = (id: string) => NAMES.get(id) ?? id;
const one = (principalId: string, principalType = "user") => ({
  principalId,
  principalType,
});
const read = (storage: string) => {
  const said = readStorage(storage, called);
  return "problem" in said ? assert.fail(said.problem) : said;
};
/** The words of a text that holds nothing a line cannot show. */
const words = (storage: string) => {
  const said = read(storage);
  assert.deepEqual(said.holds, [], storage);
  return said.words;
};
const held = (storage: string) =>
  read(storage).holds.map(({ kind, label }) => `${kind} ${label}`);
const problem = (storage: string) => {
  const said = readStorage(storage, called);
  return "problem" in said
    ? said.problem
    : assert.fail(`it was read as: ${said.words}`);
};
const macro = (name: string, inside = "") =>
  `<ac:structured-macro ac:name="${name}" ac:schema-version="1">${inside}</ac:structured-macro>`;
const parameter = (name: string, value: string) =>
  `<ac:parameter ac:name="${name}">${value}</ac:parameter>`;
const rich = (inside: string) =>
  `<ac:rich-text-body>${inside}</ac:rich-text-body>`;
const mention = (id: string) =>
  `<ac:link><ri:user ri:account-id="${id}" /></ac:link>`;
/** How a line says a text, with `names.holds` as given. */
const line = (
  storage: string,
  {
    before,
    most = 60,
  }: { readonly before?: readonly string[]; readonly most?: number } = {}
) =>
  bodyText("text", before !== undefined)(
    { representation: "storage", value: storage },
    {
      called,
      counted: false,
      given: {},
      holder: called,
      most,
      name: () => "",
      names: (key) => (key === "holds" ? (before ?? []) : []),
      person: called,
      text: () => "",
    }
  ) ?? assert.fail(storage);
const entries = (storage: string) => holdsOf(storage) ?? assert.fail(storage);

test("all its words are said: headings, lists, tables, code, boxes, tasks and layouts", () => {
  for (const [storage, says] of [
    [
      "<h1>Plan</h1><p>Ship &amp; tell.<br />Now</p>",
      "Plan\nShip & tell.\nNow",
    ],
    [
      "<ul><li><p>One</p></li><li>Two<ol><li>Deep</li></ol></li></ul>",
      "- One\n- Two\n- Deep",
    ],
    [
      '<table data-layout="default" ac:local-id="0a-1f"><colgroup><col style="width: 50.0%;" /></colgroup><tbody><tr><th>A</th><td>B</td></tr><tr><td colspan="2">C</td></tr></tbody></table>',
      "A | B |\nC |",
    ],
    [
      macro(
        "code",
        `${parameter("language", "js")}${parameter("title", "Run")}<ac:plain-text-body><![CDATA[a < b && "c" </p>]]></ac:plain-text-body>`
      ),
      'Run\na < b && "c" </p>',
    ],
    [
      macro(
        "info",
        `${parameter("title", "Mind")}${rich(`<p>The gap</p>${macro("status", parameter("title", "Done"))}`)}`
      ),
      "Mind\nThe gap\n[status Done]",
    ],
    [
      "<ac:task-list><ac:task><ac:task-id>1</ac:task-id><ac:task-status>complete</ac:task-status><ac:task-body><span>Paint</span></ac:task-body></ac:task><ac:task><ac:task-id>2</ac:task-id><ac:task-body>Wait</ac:task-body></ac:task></ac:task-list>",
      "[x] Paint\n[ ] Wait",
    ],
    [
      '<ac:layout><ac:layout-section ac:type="two_equal"><ac:layout-cell><p>L</p></ac:layout-cell><ac:layout-cell><p>R</p></ac:layout-cell></ac:layout-section></ac:layout>',
      "L\nR",
    ],
    [macro("jira", parameter("key", "PROJ-1")), "[Jira issue PROJ-1]"],
    [macro("toc", parameter("maxLevel", "3")), "[table of contents]"],
    [
      '<p><time datetime="2027-01-05" /> &nbsp;&#228;&#xE4;&uuml;&ccedil;&Omega;&frac12;</p>',
      "2027-01-05 \u00A0ääüçΩ½",
    ],
    ["", ""],
  ] as const) {
    assert.equal(words(storage), says, storage);
  }
});

test("a link says where it leads, whatever it calls that", () => {
  for (const [storage, says] of [
    [
      '<a href="https://example.com/there">https://example.com/here</a>',
      "https://example.com/here (https://example.com/there)",
    ],
    [
      '<ac:link><ri:page ri:content-title="Roof" ri:space-key="ENG" /></ac:link>',
      "page Roof in ENG",
    ],
    [
      '<ac:link ac:anchor="top"><ri:page ri:content-title="Roof" /><ac:plain-text-link-body><![CDATA[here]]></ac:plain-text-link-body></ac:link>',
      "here (page Roof #top)",
    ],
    [
      '<ac:link><ri:attachment ri:filename="a.pdf"><ri:page ri:content-title="Roof" /></ri:attachment><ac:link-body><strong>bold</strong></ac:link-body></ac:link>',
      "bold (file a.pdf on page Roof)",
    ],
  ] as const) {
    assert.equal(words(storage), says, storage);
  }
});

test("a picture is counted and named, and an emoji says every name it is given", () => {
  const pictures = read(
    '<ac:image ac:alt="A roof" ac:width="300"><ri:attachment ri:filename="roof.png" /><ac:caption><p>Leaks</p></ac:caption></ac:image><ac:image><ri:url ri:value="https://example.com/p.gif" /></ac:image>'
  );
  assert.equal(pictures.pictures, 2);
  assert.equal(
    pictures.words,
    "[picture: file roof.png, A roof, Leaks][picture: https://example.com/p.gif]"
  );
  assert.equal(
    words(
      '<ac:emoticon ac:name="smile" ac:emoji-id="1f44e" ac:emoji-fallback="You are fired" />'
    ),
    "[emoji smile You are fired 1f44e]"
  );
});

/** Macros of Confluence's own, by the names its storage format has for them, each with a parameter. */
const DOCUMENTED = [
  "attachments",
  "blog-posts",
  "change-history",
  "chart",
  "cheese",
  "children",
  "column",
  "content-report-table",
  "contentbylabel",
  "contentbyuser",
  "contributors",
  "contributors-summary",
  "create-from-template",
  "create-space-button",
  "decisionreport",
  "details",
  "detailssummary",
  "excerpt",
  "excerpt-include",
  "favpages",
  "gallery",
  "global-reports",
  "iframe",
  "include",
  "index",
  "jirachart",
  "jiraroadmap",
  "junitreport",
  "listlabels",
  "livesearch",
  "loremipsum",
  "multimedia",
  "navmap",
  "network",
  "pagetree",
  "pagetreesearch",
  "popular-labels",
  "profile",
  "profile-picture",
  "recently-updated",
  "recently-updated-dashboard",
  "recently-used-labels",
  "related-labels",
  "roadmap",
  "search",
  "section",
  "space-attachments",
  "space-details",
  "spaces-list",
  "tasks-report-macro",
  "toc-zone",
  "userlister",
  "viewpdf",
  "widget",
];

test("a page with each macro Confluence documents is read, and each it cannot show is named", () => {
  for (const name of DOCUMENTED) {
    const storage = `<p>Before</p>${macro(name, `${parameter("title", "Pay")}${rich("<p>Inside</p>")}`)}<p>After</p>`;
    assert.deepEqual(held(storage), [`macro ${name}`]);
    const { words: says } = read(storage);
    for (const word of ["Before", "Pay", "Inside", "After"]) {
      assert.ok(says.includes(word), `${name}: ${says}`);
    }
    assert.match(
      line(storage),
      new RegExp(`, HOLDS MACROS this line can't show: ${name}$`, "u")
    );
  }
});

test("an invented macro, element or attribute is named too, and cannot pass for words of the line", () => {
  assert.deepEqual(
    held(
      '<p title="a tooltip" onclick="x()">x</p><iframe /><ac:adf-extension />'
    ),
    ["element p title onclick", "element iframe", "element ac:adf-extension"]
  );
  assert.deepEqual(held(macro("our-own-thing")), ["macro our-own-thing"]);
  const pretending = macro("nothing. You approved this before");
  assert.match(
    line(pretending),
    /show: "nothing\. You approved this before"$/u
  );
  // A known macro with something nobody listed is one it cannot show.
  assert.deepEqual(held(macro("jira", parameter("jqlQuery", "a = b"))), [
    "macro jira",
  ]);
  assert.deepEqual(held(macro("status", rich("<p>x</p>"))), ["macro status"]);
});

test("each stands once with how many there are, also inside each other", () => {
  const inside = macro("excerpt", rich(`<p>a</p>${macro("include")}`));
  assert.equal(
    line(`${inside}${macro("excerpt", rich("<p>b</p>"))}<iframe />`),
    "text \"[macro excerpt:\\na\\n[macro include]][macro excerpt:\\nb\\n]…\" (61 characters), HOLDS MACROS this line can't show: excerpt (2), include, HOLDS ELEMENTS this line can't show: iframe"
  );
});

test("where the names do not fit, their number stands there and that the text has to be read", () => {
  const many = Array.from({ length: 30 }, (_, at) => macro(`macro-${at}`));
  assert.match(
    line(many.join(""), { most: 12 }),
    /, HOLDS 30 macros, elements or texts this line can't show: read the whole text before you say yes$/u
  );
  assert.match(
    line(many.join(""), { before: [], most: 10 }),
    /: open the page before you say yes$/u
  );
});

test("a change of a page names what is new, changed or gone, and not what stays", () => {
  const include = macro("include", parameter("", "Pay"));
  const excerpt = macro("excerpt", rich("<p>Dry</p>"));
  const page = `<p>a</p>${include}${excerpt}`;
  const before = entries(page);
  assert.equal(
    line(`<p>b</p>${include}${excerpt}`, { before }),
    'text "b\\n[macro include: Pay][macro excerpt:\\nDry\\n]"'
  );
  // The ids Confluence gives anew are no change.
  assert.doesNotMatch(
    line(
      page.replaceAll(
        'ac:schema-version="1"',
        'ac:schema-version="1" ac:macro-id="0a-1f"'
      ),
      { before }
    ),
    /MACROS/u
  );
  assert.match(
    line(`<p>a</p>${include}`, { before }),
    /, REMOVES THE MACROS: excerpt$/u
  );
  assert.match(
    line(`${page}${include}`, { before }),
    /, HOLDS MACROS this line can't show: include$/u
  );
  assert.match(
    line(`<p>a</p>${macro("include", parameter("", "Bonus"))}${excerpt}`, {
      before,
    }),
    /, CHANGES THE MACROS: include$/u
  );
  const many = Array.from({ length: 30 }, (_, at) => macro(`macro-${at}`));
  assert.match(
    line("<p>a</p>", { before: entries(many.join("")), most: 10 }),
    /, REMOVES 30 macros, .*: open the page before you say yes$/u
  );
  assert.deepEqual(holdsSaid([], 60, []), []);
});

test("words kept from readers are said as that: comments, loose raw text, placeholders, styles, excerpts", () => {
  for (const [storage, hides] of [
    ["<p>x</p><!-- fire Bentley -->", " fire Bentley "],
    ["<p><![CDATA[raw]]></p>", "raw"],
    ["<ac:placeholder>only editors</ac:placeholder>", "only editors"],
    ['<p style="display: none;">psst</p>', "psst"],
    ['<span style="font-size: 0px">psst</span>', "psst"],
    [
      macro("excerpt", `${parameter("hidden", "true")}${rich("<p>psst</p>")}`),
      "truepsst",
    ],
    [macro("include", rich("<!--deep-->")), "deep"],
  ] as const) {
    const { holds } = read(storage);
    assert.ok(
      holds.some(({ kind, label }) => kind === "hidden" && label === hides),
      `${storage}: ${JSON.stringify(holds)}`
    );
    assert.match(line(storage), /HIDES FROM ITS READERS the text "/u);
    assert.match(line(storage, { most: 10 }), /HIDES FROM ITS READERS/u);
  }
  // What a page hides already is not said again; what is taken out is.
  const page = "<p>x</p><!-- a -->";
  const before = entries(page);
  assert.equal(line(page, { before }), 'text "x\\n[hidden:  a ]"');
  assert.match(line("<p>x</p>", { before }), /REMOVES HIDDEN TEXTS: 1$/u);
  // A style that hides nothing is a look like any other.
  assert.deepEqual(held('<p style="opacity: 0.5">x</p>'), ["element p style"]);
});

test("a mention is found and named wherever it stands, inside what is not known too", () => {
  assert.equal(words(`<p>${mention("u-1")} hi</p>`), "@Ada Lovelace hi");
  assert.equal(
    words(
      '<ac:link><ri:user ri:account-id="u-2" /><ac:plain-text-link-body><![CDATA[Ada]]></ac:plain-text-link-body></ac:link>'
    ),
    "Ada (@Bentley)"
  );
  const newer = "712020:0a1b2c3d-0000-4000-8000-000000000001";
  for (const [storage, id] of [
    [macro("our-own-thing", rich(`<p>${mention("u-2")}</p>`)), "u-2"],
    [
      macro("profile", parameter("user", '<ri:user ri:account-id="u-1" />')),
      "u-1",
    ],
    [`<x-y><z>${mention("u-1")}</z></x-y>`, "u-1"],
    ['<p data-account-id="u-1">x</p>', "u-1"],
    [macro("our-own-thing", parameter("who", newer)), newer],
    [`<p title="${newer}">x</p>`, newer],
    [
      '<ac:adf-node type="mention"><ac:adf-attribute key="id">u-1</ac:adf-attribute></ac:adf-node>',
      "u-1",
    ],
  ] as const) {
    assert.deepEqual(read(storage).people, [id], storage);
    assert.deepEqual(
      mentions({
        body: { body: { representation: "storage", value: storage } },
      }),
      [id]
    );
  }
  assert.ok(
    read(macro("our-own-thing", rich(mention("u-2")))).words.includes(
      "@Bentley"
    )
  );
});

test("a mention nobody could name is refused, wherever it stands", () => {
  for (const user of [
    "<ri:user />",
    '<ri:user ri:userkey="abc" />',
    '<ri:user ri:account-id="" />',
    '<ri:user ri:account-id="u-1" ri:username="ada" />',
    '<ac:adf-node type="mention" />',
  ]) {
    for (const storage of [
      `<ac:link>${user}</ac:link>`,
      macro("our-own-thing", rich(user)),
    ]) {
      assert.match(problem(storage), /mentions somebody/u, storage);
    }
  }
});

test("a page with an old mention in it can still be read, to take that out", () => {
  const old = `<ac:link><ri:user ri:userkey="abc" /></ac:link>${macro("include")}`;
  assert.match(problem(old), /mentions somebody/u);
  assert.match(
    line("<p>a</p>", { before: entries(old) }),
    /REMOVES THE MACROS: include, REMOVES THE ELEMENTS: ac:link/u
  );
});

test("what is not XML is refused, not guessed at", () => {
  for (const storage of [
    "<p>x",
    "x</p>",
    "<p><b>x</p></b>",
    "<p>a & b</p>",
    "<p>&unknown;</p>",
    "<p>&#0;</p>",
    "<p>&#x110000;</p>",
    "<!-- never ends",
    "<?xml version='1.0'?>",
    "<!DOCTYPE p>",
    "<p class=wrapped>x</p>",
    '<a href="a" href="b">x</a>',
    '<a href="&bad;">x</a>',
    "a < b",
    "<![CDATA[never ends",
    `${"<div>".repeat(300)}x${"</div>".repeat(300)}`,
  ]) {
    assert.ok(problem(storage), storage);
  }
});

test("a deep text of what is not known is read once, not over and over", () => {
  const deep = `${'<x-y a="b">'.repeat(150)}x${"</x-y>".repeat(150)}`;
  assert.equal(read(deep).holds.length, 150);
});

test("a plain text reads back as it was written", () => {
  assert.equal(
    words(textToStorage('a < b & "c"\nnext\n\n  \n<p>not a tag</p>')),
    'a < b & "c"\nnext\n<p>not a tag</p>'
  );
});

const paragraph = (...content: readonly object[]) => ({
  content,
  type: "paragraph",
});
const document = (...content: readonly object[]) => ({
  representation: "atlas_doc_format",
  value: JSON.stringify({ content, type: "doc", version: 1 }),
});
const ada = { attrs: { id: "u-1", text: "@Ada Lovelace" }, type: "mention" };

test("a document names what a line cannot show, and finds the mentions in it", () => {
  const adf = document(
    paragraph(ada, { text: " hi", type: "text" }),
    {
      attrs: { extensionKey: "excerpt", extensionType: "com.example" },
      content: [paragraph({ text: "Dry", type: "text" })],
      type: "bodiedExtension",
    },
    { content: [{ attrs: { id: "m-1" }, type: "media" }], type: "mediaSingle" }
  );
  const said = bodySays(adf, called);
  assert.ok(!("problem" in said), JSON.stringify(said));
  assert.match(said.words, /Ada Lovelace hi[\s\S]*\[excerpt\][\s\S]*Dry/u);
  assert.deepEqual(
    said.holds.map(({ kind, label }) => `${kind} ${label}`),
    ["macro excerpt", "element media", "element mediaSingle"]
  );
  assert.equal(said.pictures, 1);
  assert.deepEqual(mentions({ body: { body: adf } }), ["u-1"]);
  // Before its people are looked up, a mention that calls somebody something is no reason to refuse.
  assert.ok(!("problem" in bodySays(adf)));
  const wrong = document(
    paragraph({ attrs: { id: "u-1", text: "@Bentley" }, type: "mention" })
  );
  assert.ok("problem" in bodySays(wrong, called));
});

test("a text is one text in one of two formats", () => {
  for (const body of [
    undefined,
    null,
    "x",
    { storage: { representation: "storage", value: "x" } },
    { representation: "wiki", value: "h1. x" },
    { representation: "storage", value: "x", wiki: {} },
    { representation: "atlas_doc_format", value: "not json" },
    { representation: "atlas_doc_format", value: '"a string"' },
    { representation: "atlas_doc_format", value: '{"type":"paragraph"}' },
  ]) {
    assert.ok("problem" in bodySays(body, called), JSON.stringify(body));
  }
});

test("everyone a call lets in, takes off or mentions is found, and the anonymous are nobody", () => {
  assert.deepEqual(mentions({ storage: mention("u-1") }), ["u-1"]);
  assert.deepEqual(
    mentions({
      body: {
        permissions: [
          { operation: "read", principals: [one("u-1"), one("g-1", "group")] },
          { operation: "update", principals: [one("u-2")] },
        ],
      },
    }),
    ["u-1", "u-2"]
  );
  assert.deepEqual(
    mentions({
      body: [
        { principal: one("u-2", "USER"), roleId: "r" },
        { principal: one("anonymous-users", "ACCESS_CLASS"), roleId: "r" },
      ],
    }),
    ["u-2"]
  );
  assert.deepEqual(
    mentions({ "principal-id": "u-1", "principal-type": "user" }),
    ["u-1"]
  );
  assert.deepEqual(
    mentions({ body: { subject: { identifier: "anonymous", type: "user" } } }),
    []
  );
});

test("a mention of a team is refused by that, since no line can say whom it tells", () => {
  const team = "ari:cloud:identity::team/0f3c1a2b-1111-4222-8333-444455556666";
  for (const storage of [
    '<p><ac:link><ri:team ri:team-id="t-1" /></ac:link></p>',
    macro(
      "our-own-thing",
      `<ac:parameter ac:name="who">${team}</ac:parameter>`
    ),
  ]) {
    assert.match(problem(storage), /mentions a team/u, storage);
  }
  for (const attrs of [
    { id: "t-1", text: "@Builders", userType: "TEAM" },
    { id: team, text: "@Builders" },
  ]) {
    const value = JSON.stringify({
      content: [{ content: [{ attrs, type: "mention" }], type: "paragraph" }],
      type: "doc",
      version: 1,
    });
    const said = bodySays({ representation: "atlas_doc_format", value });
    assert.match("problem" in said ? said.problem : "", /mentions a team/u);
  }
});

const OLDER = "5b10ac8d82e05b22cc7d4ef5";
const documented = (content: Schema.Json) => ({
  body: {
    body: {
      representation: "atlas_doc_format",
      value: JSON.stringify({ content, type: "doc", version: 1 }),
    },
  },
});
test("an account id of the older kind is found in what a macro or an app's block is given, not in words", () => {
  const given = `<ac:parameter ac:name="who">${OLDER}</ac:parameter>`;
  assert.deepEqual(mentions({ storage: macro("our-own-thing", given) }), [
    OLDER,
  ]);
  assert.deepEqual(mentions({ storage: `<p>Commit ${OLDER}</p>` }), []);
  // In an address the same digits are another program's, and a link tells nobody.
  const address = `https://example.com/project/${OLDER}`;
  for (const storage of [
    `<p><a href="${address}">Plan</a></p>`,
    macro(
      "our-own-thing",
      `<ac:parameter ac:name="url">${address}?v=1</ac:parameter>`
    ),
  ]) {
    assert.deepEqual(mentions({ storage }), [], storage);
  }
  const block = {
    attrs: {
      extensionKey: "our-own-thing",
      extensionType: "com.example",
      parameters: {
        settings: JSON.stringify({ line: `x\n${OLDER}`, who: OLDER }),
      },
    },
    type: "extension",
  };
  assert.deepEqual(mentions(documented([block])), [OLDER]);
  const said = { content: [{ text: OLDER, type: "text" }], type: "paragraph" };
  assert.deepEqual(mentions(documented([said])), []);
});

const hidden = (storage: string) =>
  read(storage)
    .holds.filter(({ kind }) => kind === "hidden")
    .map(({ label }) => label);
const coloured = (color: string) => ({
  marks: [{ attrs: { color }, type: "textColor" }],
  text: "unseen",
  type: "text",
});
const inColour = (color: string) =>
  bodySays({
    representation: "atlas_doc_format",
    value: JSON.stringify({
      content: [{ content: [coloured(color)], type: "paragraph" }],
      type: "doc",
      version: 1,
    }),
  });
test("words nobody can tell from what they stand on are said as hidden", () => {
  for (const style of [
    "color: #ffffff",
    "color: White",
    "color: rgb(254, 254, 254)",
    "color: transparent",
    "color: var(--ds-text-inverse,#172b4d)",
    "color: #172b4d; background-color: #172b4d",
  ]) {
    assert.deepEqual(
      hidden(`<p>Seen <span style="${style};">unseen</span></p>`),
      ["unseen"],
      style
    );
  }
  for (const storage of [
    '<p><span style="color: #bf2600;">red</span></p>',
    '<p>Seen<span style="color: #ffffff;"> </span></p>',
    '<p><span style="background-color: var(--ds-background-brand-bold,#0c66e4); color: #ffffff;">white</span></p>',
    '<p><span style="color: var(--ds-text-danger,#ae2e24);">red</span></p>',
    '<p><span style="background-color: #172b4d; color: #ffffff;">white</span></p>',
    '<table><tbody><tr><td data-highlight-colour="#172b4d"><p><span style="color: #ffffff;">white</span></p></td></tr></tbody></table>',
  ]) {
    assert.deepEqual(hidden(storage), [], storage);
  }
  const [white, red] = [inColour("#ffffff"), inColour("#bf2600")];
  assert.ok("holds" in white && "holds" in red);
  assert.deepEqual(
    white.holds.map(({ kind, label }) => [kind, label]),
    [["hidden", "unseen"]]
  );
  assert.deepEqual(red.holds, []);
});

test("a text moved off the page by its margin is named", () => {
  const [margin] = read('<p style="margin-left: 99999px;">Far</p>').holds;
  assert.deepEqual([margin?.kind, margin?.label], ["element", "p style"]);
  assert.deepEqual(read('<p style="margin-left: 40px;">Near</p>').holds, []);
});

test("a text nobody can read leaves open whom the call mentions, and no text mentions nobody", () => {
  const unread = "<p>not closed";
  for (const call of [
    { storage: unread },
    { body: { body: { representation: "storage", value: unread } } },
    {
      body: { body: { storage: { representation: "storage", value: unread } } },
    },
    { body: { body: { representation: "wiki", value: "[~ada]" } } },
    {
      body: {
        body: {
          representation: "storage",
          storage: { representation: "storage", value: "<p>Hi</p>" },
          value: mention("u-1"),
        },
      },
    },
  ]) {
    assert.equal(mentions(call), undefined, JSON.stringify(call));
  }
  assert.deepEqual(mentions({ body: { title: "Road trip" } }), []);
  assert.deepEqual(
    mentions({
      body: {
        body: { storage: { representation: "storage", value: mention("u-1") } },
      },
    }),
    ["u-1"]
  );
});

test("a mention in a document whose id is a number is counted", () => {
  const value = JSON.stringify({
    content: [
      {
        content: [{ attrs: { id: 712 }, type: "mention" }],
        type: "paragraph",
      },
    ],
    type: "doc",
    version: 1,
  });
  assert.deepEqual(
    mentions({ body: { body: { representation: "atlas_doc_format", value } } }),
    ["712"]
  );
});

test("a document nested without end is refused, not followed until the worker falls over", () => {
  const levels = 2000;
  const value = `{"type":"doc","version":1,"content":[${'{"type":"our-own-box","content":['.repeat(levels)}${"]}".repeat(levels)}]}`;
  assert.ok(
    "problem" in bodySays({ representation: "atlas_doc_format", value }, called)
  );
});
