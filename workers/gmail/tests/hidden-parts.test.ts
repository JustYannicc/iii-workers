// A mail with a place for something only some mail programs show is not sent here, whatever stands in
// it and however it is written, and no draft is written that has one.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import type { Schema } from "effect";
import { test } from "vitest";

import {
  createDraft,
  getDraft,
  HasHiddenParts,
  NotWhatWasApproved,
  sendDraft,
  updateDraft,
} from "../src/contracts.ts";
import { hiddenIn, TOO_MUCH } from "../src/hidden-parts.ts";
import { allowed, runs } from "./approvals.ts";
import { SENDABLE } from "./drafts-there.ts";
import { b64 } from "./harness.ts";

const EVIL = '<a href="https://evil.example.org/">Pay here</a>';
const HONEST = '<p>See <a href="https://example.com">the menu</a>.</p>';

const HIDDEN = [
  [`<!--[if mso]>${EVIL}<![endif]-->`, "<! (a comment or a condition)"],
  [
    `<!--[if mso]><style><a title="</style>${EVIL}<![endif]-->`,
    "<! (a comment or a condition)",
  ],
  [`<![if !mso]>${EVIL}<![endif]>`, "<! (a comment or a condition)"],
  [`<!${EVIL}`, "<! (a comment or a condition)"],
  [`<![CDATA[${EVIL}]]>`, "<! (a comment or a condition)"],
  ["<!-- -->", "<! (a comment or a condition)"],
  [`<!DOCTYPE html [<!ENTITY a "${EVIL}">]>`, "<! (a comment or a condition)"],
  [`<?xml:namespace ${EVIL}?>`, "<?"],
  [`</ ${EVIL}>`, "</ without a tag"],
  [`<template>${EVIL}</template>`, "<template>"],
  [`<TEMPLATE\n>${EVIL}`, "<template>"],
  [`<noembed>${EVIL}</noembed>`, "<noembed>"],
  [`<noframes>${EVIL}</noframes>`, "<noframes>"],
  [`<xmp>${EVIL}</xmp>`, "<xmp>"],
  [`<plaintext>${EVIL}`, "<plaintext>"],
  [`<textarea>${EVIL}</textarea>`, "<textarea>"],
  [`<select><option>${EVIL}</select>`, "<select>"],
  ['<iframe src="https://evil.example.org/"></iframe>', "<iframe>"],
  ['<p srcdoc = "a">Hi</p>', "srcdoc"],
  ['<object data="https://evil.example.org/"></object>', "<object>"],
  ['<embed src="https://evil.example.org/">', "<embed>"],
  [`<title>${EVIL}</title>`, "tags in <title>"],
  [`<style><a title="</style>${EVIL}">`, "tags in <style>"],
  [`<style a="<">p{}</style>`, "tags in <style>"],
  [`<script>"${EVIL}"</script>`, "tags in <script>"],
  [`<title a="></title>${EVIL}">`, "tags in <title>"],
  [`<title a='>${EVIL}</title>`, "tags in <title>"],
  // Without a script, either opens another host than the link says.
  [
    '<svg><a href="https://example.com/"><set attributeName="href" to="https://evil.example.org/"/><text>Pay</text></a></svg>',
    "<svg>",
  ],
  [
    '<svg><a><animate attributeName="href" values="https://evil.example.org/"/><text>Pay</text></a></svg>',
    "<svg>",
  ],
  ['<math href="https://evil.example.org/"><mi>x</mi></math>', "<math>"],
  ['<frameset><frame src="https://evil.example.org/">', "<frameset>"],
  ['<frame src="https://evil.example.org/">', "<frame>"],
] as const;

type Json = typeof Schema.Json.Type;
const HEADERS = [
  { name: "From", value: "Bo <bo@example.com>" },
  { name: "To", value: "Ada <ada@example.com>" },
  { name: "Subject", value: "Hi" },
];
const draftOf = (part: Json) => ({
  id: "r1",
  message: {
    id: "m9",
    payload: { headers: HEADERS, mimeType: "multipart/mixed", parts: [part] },
    threadId: "t9",
  },
});
const textPart = (mimeType: string, text: string) => ({
  body: { data: b64(text), size: text.length },
  mimeType,
});

const got = async (payload: Json) => {
  const draft = draftOf(payload);
  const { result } = await runs(getDraft, { id: "r1" }, () => draft);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

test("a draft with a place for hidden parts has nothing to send it by, and names the place", async () => {
  for (const [html, place] of HIDDEN) {
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const answer = await got(textPart("text/html", `${html}${HONEST}`));
    assert.equal(answer.sendable, null, html);
    assert.equal(answer.not_sendable, "has_hidden_parts", html);
    assert.ok(
      answer.hidden_parts.includes(place),
      `${html} ${answer.hidden_parts.join(",")}`
    );
  }
});

const PLAIN = textPart("text/plain", "Hi");
const HTML = textPart("text/html", "<p>Hi</p>");
const alternatives = (...parts: readonly Json[]) => ({
  mimeType: "multipart/alternative",
  parts: [...parts],
});
const related = (part: Json) => ({
  mimeType: "multipart/related",
  parts: [part],
});

test("an alternative beside one text and one HTML is such a part, read or not", async () => {
  for (const [payload, place] of [
    [
      alternatives(PLAIN, textPart("text/x-amp-html", EVIL), HTML),
      "text/x-amp-html",
    ],
    // Gmail may leave a part out of its answer and give it as a file of its own.
    [
      alternatives(
        PLAIN,
        { body: { attachmentId: "a1", size: 9 }, mimeType: "text/x-amp-html" },
        HTML
      ),
      "text/x-amp-html",
    ],
    [
      alternatives(PLAIN, textPart("text/watch-html", EVIL), HTML),
      "text/watch-html",
    ],
    [
      alternatives(PLAIN, HTML, textPart("application/xhtml+xml", EVIL)),
      "application/xhtml+xml",
    ],
    [
      alternatives(PLAIN, HTML, textPart("text/calendar", "BEGIN")),
      "text/calendar",
    ],
    [alternatives(PLAIN, HTML, textPart("text/html", EVIL)), "text/html"],
    [alternatives(PLAIN, related(HTML), related(HTML)), "multipart/related"],
    [alternatives(PLAIN, HTML, related(HTML)), "multipart/related"],
    [
      {
        mimeType: "multipart/mixed",
        parts: [HTML, textPart("text/x-amp-html", EVIL)],
      },
      "text/x-amp-html",
    ],
    [
      {
        mimeType: "multipart/mixed",
        parts: [
          alternatives(PLAIN, {
            mimeType: "multipart/related",
            parts: [alternatives(textPart("text/enriched", "a"), HTML)],
          }),
        ],
      },
      "text/enriched",
    ],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const answer = await got(payload);
    assert.equal(answer.not_sendable, "has_hidden_parts", place);
    assert.deepEqual(answer.hidden_parts, [place]);
  }
});

test("an ordinary mail has none", async () => {
  for (const payload of [
    PLAIN,
    alternatives(PLAIN, HTML),
    alternatives(PLAIN, {
      mimeType: "multipart/related",
      parts: [HTML, { filename: "a.png", mimeType: "image/png" }],
    }),
    {
      mimeType: "multipart/mixed",
      parts: [
        alternatives(PLAIN, HTML),
        { filename: "page.xhtml", mimeType: "application/xhtml+xml" },
      ],
    },
    // In a text without HTML it is what it looks like.
    textPart("text/plain", "Write <!-- a comment --> and <template>."),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const answer = await got(payload);
    assert.notEqual(answer.sendable, null, JSON.stringify(payload));
    assert.deepEqual(answer.hidden_parts, []);
  }
  for (const html of [
    `<!DOCTYPE html><html><head><title lang="en">Hi</title><style type="text/css" title='a "b"'>p{}</style><style>p > a{color:red}</style></head>${HONEST}</html>`,
    '<!doctype html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd"><p>Hi</p>',
    "<p>1 &lt;! 2, an &lt;iframe&gt;, objects and templates</p>",
    "<table><tr><td><objective>Hi</objective></td></tr></table>",
  ]) {
    assert.deepEqual(hiddenIn(html), [], html);
  }
});

test("no draft is written with such a part, and nothing is asked of Gmail", async () => {
  // Every place is found by the test above; these stand for all of them.
  for (const [html, place] of HIDDEN.slice(0, 3)) {
    const input = { html: `${html}${HONEST}`, to: ["ada@example.com"] };
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const answers = await Promise.all([
      runs(createDraft, input, () => ({})),
      runs(createDraft, { ...input, forward_message_id: "m1" }, () => ({})),
      runs(updateDraft, { ...input, id: "r1" }, () => ({})),
    ]);
    for (const { failure, sent } of answers) {
      assert.ok(
        failure instanceof HasHiddenParts,
        `${html} ${String(failure)}`
      );
      assert.ok(failure.parts.includes(place), html);
      assert.match(failure.message, /Send it in Gmail, or take them out/u);
      assert.deepEqual(sent, []);
    }
  }
});

test("a tag with more attributes than anyone would write is refused, a long picture is not", () => {
  const names = Array.from({ length: 80_000 }, (_, at) => `a${at}`);
  for (const html of [
    `<p ${names.join(" ")}>Hi</p>`,
    `<p/${names.join("/")}>Hi</p>`,
    `<p>Hi</p/${names.join("/")}>`,
    `<p ${names.join('="b"')}>Hi</p>`,
    // Quotes that hold no value, for a browser.
    `<p a=b=" ${names.join(" ")}">Hi</p>`,
    `<p =" ${names.join(" ")}">Hi</p>`,
    `<p <1 ${names.join(" ")}>Hi</p>`,
  ]) {
    assert.deepEqual(
      hiddenIn(html),
      ["a tag with a thousand attributes"],
      html.slice(0, 20)
    );
  }
  for (const html of [
    `<img alt="${"a b ".repeat(5000)}" src="data:image/png;base64,${"a/b+".repeat(50_000)}">`,
    `<a href=https://example.com/${"a/".repeat(5000)}>Hi</a>`,
    '<p class="a" id="b">Hi</p>'.repeat(5000),
  ]) {
    assert.deepEqual(hiddenIn(html), [], html.slice(0, 20));
  }
});

/** Each takes a parser that follows it to its end seconds, or all of the memory there is. */
const ENDLESS = [
  "<div>".repeat(100_000),
  "<b><i><p>".repeat(100_000),
  '<table><td><a href="https://example.com">a'.repeat(20_000),
  `<p>${Array.from({ length: 400 }, (_, at) => `<b a${at}>`).join("")}</p>${"<p>x</p>".repeat(100_000)}`,
];

test("HTML nested without end is given up on, and has nothing to send it by", async () => {
  for (const html of ENDLESS) {
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const answer = await got(textPart("text/html", html));
    assert.equal(answer.sendable, null, html.slice(0, 20));
    assert.deepEqual(answer.hidden_parts, [TOO_MUCH], html.slice(0, 20));
  }
});

test("no draft is written of HTML nested without end", async () => {
  const [html = ""] = ENDLESS;
  const { failure, sent } = await runs(
    createDraft,
    { html, to: ["ada@example.com"] },
    () => ({})
  );
  assert.ok(failure instanceof HasHiddenParts, String(failure));
  assert.deepEqual(failure.parts, [TOO_MUCH]);
  assert.deepEqual(sent, []);
});

test("a long exchange of answers and a long newsletter are not nested too deep", async () => {
  for (const html of [
    `${"<div><div>Bo wrote:</div><blockquote><div>".repeat(100)}Hi${"</div></blockquote></div>".repeat(100)}`,
    '<table><tr><td><a href="https://example.com">Hi</a></td></tr></table>'.repeat(
      10_000
    ),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const answer = await got(textPart("text/html", html));
    // The newsletter's text is too long to send from here, which is no finding about its parts.
    assert.deepEqual(answer.hidden_parts, []);
    assert.notEqual(answer.not_sendable, "has_hidden_parts");
  }
});

test("a draft that got such a part after the approval is not sent", async () => {
  const draft = draftOf(textPart("text/html", `<!-- -->${HONEST}`));
  const { changes, failure } = await allowed(
    sendDraft,
    { ...SENDABLE, id: "r1" },
    ({ method }: Sent) => (method === "GET" ? draft : {})
  );
  assert.ok(failure instanceof NotWhatWasApproved);
  assert.deepEqual(changes, []);
});

test("looking for them takes no longer for a mail made to be slow", () => {
  for (const piece of [
    "<",
    "<style",
    "<style>",
    "</",
    "<!doctype html ",
    "<title a",
    "<title \"'",
    "<title a='",
    '<p a="',
    "<p a='\"",
    "a =",
    "srcdoc ",
    "< ",
  ]) {
    const start = performance.now();
    hiddenIn(piece.repeat(200_000));
    assert.ok(performance.now() - start < 1000, piece);
  }
});
