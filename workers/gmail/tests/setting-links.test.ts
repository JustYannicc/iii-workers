// Where the links of a vacation reply and of a signature lead is in the line the person reads: every one
// whose words or address say something else by name, or the call is refused, and how many others there are.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import {
  describeUpdateSendAs,
  describeUpdateVacation,
  updateSendAs,
} from "../src/contracts.ts";
import { ledToByHtml, ledToByText } from "../src/led-to.ts";
import { linksSaid } from "../src/setting-links.ts";
import { lineOf } from "./approvals.ts";

const sendAsEmail = "bo@example.com";
const FALSE_LINK =
  '<p>See <a href="https://other.example.net/x">login.example.com</a> and <a href="https://example.org">our site</a></p>';
const NOW = {
  enableAutoReply: true,
  responseSubject: "Away",
  restrictToContacts: false,
  restrictToDomain: false,
};

test("a link whose words name another place than it leads to is named first", async () => {
  assert.equal(
    await lineOf(describeUpdateSendAs, { sendAsEmail, signature: FALSE_LINK }),
    'For mail sent from "bo@example.com": signature "<p>See <a href=\\"https://other.example.net/x\\">login.exam…" (117 characters), LINKS TO other.example.net (SHOWN AS "login.example.com"), example.org. As default account'
  );
  const reply = await lineOf(describeUpdateVacation, {
    now: NOW,
    responseBodyHtml: `<a href="https://first.example.net">us</a> ${FALSE_LINK}`,
  });
  assert.match(
    reply,
    /LINKS TO other\.example\.net \(SHOWN AS "login\.example\.com"\) and 2 more, /u
  );
});

test("what stays of the reply set now leads somewhere too, and a text beside HTML nowhere", async () => {
  const line = await lineOf(describeUpdateVacation, {
    now: {
      ...NOW,
      responseBodyHtml: FALSE_LINK,
      responseBodyPlainText: "See https://unused.example.net",
    },
    responseSubject: "Gone",
  });
  assert.match(line, /LINKS TO other\.example\.net \(SHOWN AS/u);
  assert.doesNotMatch(line, /LINKS TO.*unused/u);
  assert.match(
    await lineOf(describeUpdateVacation, {
      now: NOW,
      responseBodyPlainText: `${"I am away. ".repeat(20)}Write to https://team.example.net/new, or see www.example.org.`,
    }),
    /LINKS TO team\.example\.net, www\.example\.org, /u
  );
});

/** What a line with all the room says of the links in some HTML. */
const said = (html: string) =>
  linksSaid(ledToByHtml(html), { isAmple: true, tight: 0 });

const link = (href: string, words: string) => `<a href="${href}">${words}</a>`;

test("a link is said to be shown as another place only where its words name one", () => {
  for (const [html, line] of [
    // The same host, one it belongs to, with www. or without, in capitals.
    [link("https://www.example.com/a", "example.com"), "www.example.com"],
    [link("https://mail.example.com", "www.Example.com"), "mail.example.com"],
    [
      link("https://example.com:8443/a", "https://example.com/a"),
      "example.com:8443",
    ],
    [link("https://example.com", "write to ada@example.com"), "example.com"],
    // Words that are no host.
    [link("https://example.com", "Version 3.5, see here. Now"), "example.com"],
    [
      link("https://example.com", "report.pdf, made with Node.js"),
      "example.com",
    ],
    [
      link("https://other.example.net", "example.com<br>2026"),
      'other.example.net (SHOWN AS "example.com")',
    ],
    [
      link("https://other.example.net", "<div>example.com</div>2026"),
      'other.example.net (SHOWN AS "example.com")',
    ],
    // In letters, and with a dot, that only look like those.
    [
      link("https://other.example.net", "\u{1D5BE}xample\u2024com"),
      'other.example.net (SHOWN AS "example.com")',
    ],
    [
      link("https://example.com.other.example.net", "example.com"),
      'example.com.other.example.net (SHOWN AS "example.com")',
    ],
    [
      link("https://other.example.net", "log <b>in at exam</b>ple.com!"),
      'other.example.net (SHOWN AS "example.com")',
    ],
    [
      link("https://other.example.net", "(https://example.com/login)"),
      'other.example.net (SHOWN AS "example.com")',
    ],
    [
      link("https://other.example.net", '<img src="a.png" alt="example.com">'),
      'other.example.net (SHOWN AS "example.com")',
    ],
    [
      link("https://other.example.net", "203.0.113.7"),
      'other.example.net (SHOWN AS "203.0.113.7")',
    ],
    [
      link("mailto:bo@example.com", "ada@example.com"),
      'bo@example.com (SHOWN AS "ada@example.com")',
    ],
    [
      link("https://example.com", "ex\u0430mple.com"),
      'example.com (SHOWN AS "ex\u0430mple.com")',
    ],
  ] as const) {
    assert.equal(said(html), `LINKS TO ${line}`, html);
  }
});

test("an odd address comes before a plain one, and every kind of link counts", () => {
  assert.equal(
    said(
      '<a href="https://a.example.net">a</a> <a href="https://ex\u0430mple.com">b</a>'
    ),
    'LINKS TO "xn--exmple-4nf.com" (READS AS "ex\u0430mple.com", CYRILLIC \u0430), a.example.net'
  );
  assert.equal(
    said('<a href="https://a.example.net">a</a> <a href="sms:123">b</a>'),
    "LINKS TO OPENS AN APP: sms:123, a.example.net"
  );
  assert.equal(
    said('<a href="/here">a</a><form action="https://b.example.net"></form>'),
    "LINKS TO A LINK NOBODY CAN READ, b.example.net"
  );
  assert.equal(
    said("Our page: https://a.example.net/x,https://b.example.net"),
    "LINKS TO a.example.net, b.example.net"
  );
  // Words that name another host come before both.
  assert.equal(
    said(`<a href="sms:123">b</a> ${FALSE_LINK}`),
    'LINKS TO other.example.net (SHOWN AS "login.example.com"), OPENS AN APP: sms:123, example.org'
  );
  assert.equal(said("<p>No link in here</p>"), undefined);
  assert.equal(said("<b>".repeat(600)), "LINKS TO A LINK NOBODY CAN READ");
});

test("the others are counted where they have no room, those that say something else never", () => {
  const five = "abcde"
    .split("")
    .map((each) => `<a href="https://${each}.example.net">${each}</a>`)
    .join(" ");
  const led = ledToByHtml(`${five} ${FALSE_LINK}`);
  const lines = [
    { isAmple: true, tight: 0 },
    { isAmple: false, tight: 0 },
    { isAmple: false, tight: 1 },
    { isAmple: false, tight: 3 },
  ].map((room) => linksSaid(led, room));
  const FIRST = 'LINKS TO other.example.net (SHOWN AS "login.example.com")';
  assert.deepEqual(lines, [
    `${FIRST}, a.example.net, b.example.net and 4 more`,
    `${FIRST}, a.example.net and 5 more`,
    `${FIRST} and 6 more`,
    `${FIRST} and 6 more`,
  ]);
  assert.equal(
    linksSaid(ledToByHtml(five), { isAmple: false, tight: 3 }),
    "5 LINKS"
  );
});

test("a call whose line has no room for such a link is refused, and says so", async () => {
  const signature = Array.from(
    { length: 6 },
    (_, at) =>
      `<a href="https://other${at}.example.net">login.example${at}.com</a>`
  ).join(" ");
  assert.match(
    await lineOf(describeUpdateSendAs, { sendAsEmail, signature }),
    /^This will be REFUSED, whatever is answered: where its links lead has no room in one line/u
  );
  const take = Schema.decodeUnknownResult(updateSendAs.input);
  assert.equal(take({ sendAsEmail, signature })._tag, "Failure");
  assert.equal(take({ sendAsEmail, signature: FALSE_LINK })._tag, "Success");
});

test("HTML with parts only some mail programs show is said to have them", async () => {
  const signature =
    '<!--[if mso]><a href="https://other.example.net">x</a><![endif]--><p>Bo</p>';
  assert.match(
    await lineOf(describeUpdateSendAs, { sendAsEmail, signature }),
    /, with PARTS ONLY SOME PROGRAMS SHOW\. As/u
  );
});

test("a text without an end to its words is read all the same", () => {
  const long = `${"a.".repeat(200_000)} https://a.example.net ${"www.".repeat(100_000)}`;
  assert.deepEqual(ledToByText(long)[0], { place: "a.example.net" });
  assert.equal(
    ledToByHtml(
      `<a href="https://a.example.net">${"a.".repeat(200_000)}</a>`
    )[0]?.place,
    "a.example.net"
  );
});
