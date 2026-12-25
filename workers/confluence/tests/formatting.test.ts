// What a text has beside plain paragraphs, counted alike in storage format and in Atlassian's document
// format, and what a new one no longer has of it.
import assert from "node:assert/strict";

import type { Schema } from "effect";
import { test } from "vitest";

import {
  formattingOf,
  formattingOfDocument,
  isFormatting,
  losing,
  lost,
  summed,
} from "../src/formatting.ts";

const place = (id: string, words: string) =>
  `<ac:inline-comment-marker ac:ref="${id}">${words}</ac:inline-comment-marker>`;

test("tables, pictures, mentions and the places of inline comments are counted, each once", () => {
  const cells = "<tr><th>Who</th><td><p>Ada</p></td></tr>";
  assert.deepEqual(
    formattingOf(
      [
        `<table><colgroup><col /></colgroup><tbody>${cells}</tbody></table>`,
        `<table><tbody>${cells}</tbody></table>`,
        '<ac:image ac:width="60"><ri:attachment ri:filename="roof.png" /></ac:image>',
        `<p>${place("a", "It ")}<em>${place("a", "drips")}</em>, ${place("b", "badly")}</p>`,
        '<p><ac:link><ri:user ri:account-id="u-1" /></ac:link> <a href="https://example.com">there</a></p>',
        '<ac:structured-macro ac:name="info"><ac:rich-text-body><p>Dry</p></ac:rich-text-body></ac:structured-macro>',
      ].join("")
    ),
    [
      "2 tables",
      "1 mention",
      "1 macro",
      "1 link",
      "1 styled passage",
      "picture roof.png",
      "comment a on It drips",
      "comment b on badly",
    ]
  );
});

test("paragraphs and line breaks alone are nothing, and what cannot be read is not nothing", () => {
  assert.deepEqual(formattingOf("<p>It drips.<br />Badly.</p><p></p>"), []);
  assert.deepEqual(formattingOf(""), []);
  assert.equal(formattingOf("<p>never ends"), undefined);
});

const text = (words: string, ...marks: Schema.JsonObject[]) => ({
  marks,
  text: words,
  type: "text",
});
test("a document is counted by its nodes and its marks", () => {
  const comment = { attrs: { id: "a" }, type: "annotation" };
  const link = { attrs: { href: "https://example.com" }, type: "link" };
  assert.deepEqual(
    formattingOfDocument({
      content: [
        { content: [text("Plan")], type: "heading" },
        {
          content: [
            text("It ", comment),
            text("drips", comment, { type: "em" }),
            text("over", link),
            text(" there", link, { type: "strong" }),
            { attrs: { id: "u-1" }, type: "mention" },
          ],
          type: "paragraph",
        },
      ],
      type: "doc",
    }),
    [
      "1 mention",
      "1 heading",
      "1 link",
      "2 styled passages",
      "comment a on It drips",
    ]
  );
});

/** What a line says is lost, with room for every name. */
const said = (before: readonly string[], after: readonly string[]) =>
  losing(lost(before, after), { counted: false, most: 60 });

test("what a new text loses is the difference, and how styles are cut up is none", () => {
  assert.deepEqual(
    said(
      ["3 tables", "2 mentions", "4 styled passages"],
      ["1 table", "2 mentions", "1 styled passage"]
    ),
    ["2 tables"]
  );
  assert.deepEqual(said(["1 styled passage"], []), ["1 styled passage"]);
  assert.deepEqual(said([], ["1 table"]), []);
  assert.ok(isFormatting(["1 table", "2 emoji", "picture 2 tables"]));
  for (const none of ["a table", "1 excerpt", "picture ", "comment on it"]) {
    assert.ok(!isFormatting([none]), none);
  }
});

const link = (name: string) =>
  `<p><ac:link><ri:attachment ri:filename="${name}" /></ac:link></p>`;
const picture = (inside: string) => `<ac:image>${inside}</ac:image>`;
const file = (name: string) => `<ri:attachment ri:filename="${name}" />`;
test("another picture, file or comment is not the one that was there, whatever their number", () => {
  const shown = `<ac:structured-macro ac:name="view-file"><ac:parameter ac:name="name">${file("plan.pdf")}</ac:parameter></ac:structured-macro>`;
  const before = formattingOf(
    `${picture(file("plan.png"))}${link("notes.pdf")}${shown}<p>${place("a", "Dry")}</p>`
  );
  const after = formattingOf(
    `${picture(file("cat.png"))}${link("other.pdf")}<p>${place("b", "Dry")}</p>`
  );
  assert.deepEqual(before, [
    "1 macro",
    "picture plan.png",
    "file notes.pdf",
    "file plan.pdf",
    "comment a on Dry",
  ]);
  const gone = lost(before, after ?? []);
  assert.deepEqual(losing(gone, { counted: false, most: 60 }), [
    "1 macro",
    'picture "plan.png"',
    'file "notes.pdf"',
    'file "plan.pdf"',
    'the place of the comment on "Dry"',
  ]);
  assert.deepEqual(losing(gone, { counted: true, most: 60 }), [
    "1 picture",
    "1 macro",
    "2 attached files",
    "1 place of an inline comment",
  ]);
  // The same comment on other words keeps its place.
  assert.deepEqual(said(["comment a on Dry"], ["comment a on Wet"]), []);
  assert.deepEqual(
    formattingOf(
      picture('<ri:url ri:value="https://images.unsplash.com/barn" />')
    ),
    ["picture https://images.unsplash.com/barn"]
  );
  // Atlassian's document format names no file, so as many as it has can be the same.
  assert.deepEqual(
    said(["picture plan.png", "picture cat.png"], ["1 picture"]),
    ['picture "cat.png"']
  );
  assert.deepEqual(
    summed(["picture plan.png", "picture cat.png", "comment a on x"]),
    ["2 pictures", "1 place of an inline comment"]
  );
});

test("a picture without a name is not the one that had one, and never hides that it went", () => {
  assert.deepEqual(formattingOf(picture("")), ["picture ?"]);
  assert.deepEqual(formattingOf(picture(file(""))), ["picture ?"]);
  assert.deepEqual(said(["picture plan.png"], ["picture ?"]), [
    'picture "plan.png"',
  ]);
  assert.deepEqual(said(["picture plan.png", "picture ?"], ["picture ?"]), [
    'picture "plan.png"',
  ]);
  assert.deepEqual(said(["picture ?"], []), ["1 picture without a name"]);
});

test("the words a comment is on are cut between characters, never inside one", () => {
  const roof = "\u{1F3E0}";
  const [entry = ""] =
    formattingOf(`<p>${place("a", `${"x".repeat(59)}${roof}${roof}`)}</p>`) ??
    [];
  assert.equal(entry, `comment a on ${"x".repeat(59)}${roof}`);
  assert.ok(entry.isWellFormed());
});
