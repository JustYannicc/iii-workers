// A mail's HTML is plain only as paragraphs, lists and links; anything that could make it look
// otherwise than its text calls it formatted, without a guess at how it looks.
import assert from "node:assert/strict";

import { test } from "vitest";

import { readHtml } from "../src/html-text.ts";

const PLAIN = [
  ["<p>Pay 900</p>", "Pay 900"],
  ["Pay 900", "Pay 900"],
  [
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title></title></head><body><h1>Hi</h1><p>Pay <b>900</b></p></body></html>',
    "Hi\n\nPay 900",
  ],
  [
    "<ol><li>One</li><li>Two<ul><li>Dash</li></ul></li><li>Three</li></ol>",
    "1. One\n2. Two\n\n- Dash\n\n3. Three",
  ],
  ['<div dir="ltr">Pay<br>900</div>', "Pay\n900"],
  ["<pre>a  b</pre>", "a  b"],
  ["<!-- --><p>Pay 900</p>", "Pay 900"],
  [
    '<a href="https://example.com/a">https://example.com/a</a>',
    "https://example.com/a",
  ],
  ['<a href="mailto:ada@example.com">ada@example.com</a>', "ada@example.com"],
  [
    '<a href="https://example.com">https://example.com/a</a>',
    "https://example.com/a (https://example.com)",
  ],
  ['<a href="#pay">Pay</a>', "Pay (#pay)"],
] as const;

const LINKS = new Map([
  ['<a href="https://example.com">https://example.com/a</a>', ["example.com"]],
  [
    '<a href="https://example.com/a">https://example.com/a</a>',
    ["example.com"],
  ],
  ['<a href="mailto:ada@example.com">ada@example.com</a>', ["ada@example.com"]],
]);

test("paragraphs, lists and links are plain, and read as they are shown", () => {
  for (const [html, text] of PLAIN) {
    assert.deepEqual(
      readHtml(html),
      {
        isFormatted: false,
        isTooMuch: false,
        links: LINKS.get(html) ?? [],
        pictures: 0,
        text,
      },
      html
    );
  }
});

const ATTRIBUTES = [
  'style=""',
  'style="color:white"',
  'style="tomorrow:1"',
  'class="a"',
  'id="a"',
  'bgcolor="white"',
  'color="white"',
  'align="left"',
  'title="Pay"',
  'onclick="a()"',
  'data-a="1"',
  'start="900"',
  'value="900"',
  'tomorrow="1"',
  "hidden",
  "popover",
] as const;

test("any other attribute, on any tag, is formatted", () => {
  for (const attribute of ATTRIBUTES) {
    for (const tag of ["a", "div", "li", "ol", "p", "span"]) {
      const html = `<${tag} ${attribute}>Pay 900</${tag}>`;
      assert.equal(readHtml(html).isFormatted, true, html);
    }
  }
  assert.equal(readHtml('<p href="a">Pay</p>').isFormatted, true);
});

test("any other tag, and text beside the mail's, is formatted", () => {
  for (const html of [
    "<table><tr><td>Pay 900</td></tr></table>",
    "<font>Pay 900</font>",
    "<small>Pay 900</small>",
    "<s>Pay 900</s>",
    "<x-tomorrow>Pay 900</x-tomorrow>",
    "<svg><text>Pay 900</text></svg>",
    '<img src="cid:1">',
    "<template>Pay 900</template>",
    "<title>Pay 900</title><p>Hi</p>",
    "<style>p{color:white}</style><p>Hi</p>",
    "<style media=print></style><p>Hi</p>",
    "<script>a()</script><p>Hi</p>",
    "<!--[if mso]><p>Pay 900</p><![endif]--><p>Hi</p>",
    '<meta http-equiv="refresh" content="0"><p>Hi</p>',
    '<meta charset="utf-7"><p>Hi</p>',
    '<link rel="stylesheet" href="https://example.com/a.css"><p>Hi</p>',
  ]) {
    assert.equal(readHtml(html).isFormatted, true, html);
  }
});

test("HTML with a mistake in it is formatted, since programs may read it in other ways", () => {
  for (const html of [
    "<p>Hi</p><!-- Pay 900",
    '<p>Hi</p><a href="Pay 900',
    "<![CDATA[><p>Pay 900</p>]]>",
    "<!-- a --!><p>Pay 900</p><!-- -->",
    '<a href="https://example.com/a" href="https://example.com/b">Pay</a>',
  ]) {
    assert.equal(readHtml(html).isFormatted, true, html);
  }
});

test("a text the other way round is formatted, since its figures may be read in another order", () => {
  for (const dir of ["rtl", "auto", ""]) {
    assert.equal(readHtml(`<p dir="${dir}">1 900</p>`).isFormatted, true);
  }
  assert.equal(readHtml('<p dir="LTR">1 900</p>').isFormatted, false);
});

test("a mail with more tags side by side than a call takes arguments still reads", () => {
  assert.equal(readHtml(`a${"<br>".repeat(200_000)}b`).text, "a\n\nb");
  assert.match(
    readHtml(`<a href="https://example.com">${"<b>a</b>".repeat(200_000)}</a>`)
      .text,
    /a \(https:\/\/example\.com\)$/u
  );
});

test("a link says where it leads, in a formatted mail too, whatever is hidden in it", () => {
  assert.match(
    readHtml(
      '<a href="https://example.com/pay"><title>https://example.com/pay</title><b class="a">the menu</b></a>'
    ).text,
    /the menu \(https:\/\/example\.com\/pay\)/u
  );
});
