// Where the links of a vacation reply and of a signature lead is in the line the person reads: every one
// whose words or address say something else by name, or the call is refused, and how many others there are.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { ledToByHtml, ledToByText } from "google-suite/led-to";
import { test } from "vitest";

import {
  describeUpdateSendAs,
  describeUpdateVacation,
  updateSendAs,
} from "../src/contracts.ts";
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
    [link("https://example.com", "mail.example.com"), "example.com"],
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

const links = (many: number, host: (at: number) => string) =>
  Array.from({ length: many }, (_, at) =>
    link(`https://${host(at)}/${at}`, `login.example${at}.com`)
  ).join(" ");

test("a call is refused only where not even the places have room, and says so", async () => {
  // One host behind them all, as a newsletter has it.
  const counted = links(40, () => "click.example.net");
  assert.match(
    await lineOf(describeUpdateSendAs, { sendAsEmail, signature: counted }),
    /LINKS TO click\.example\.net \(SHOWN AS 40 OTHER ADDRESSES\)\. As/u
  );
  // Up to three are said one by one where there is room.
  assert.equal(
    said(links(3, () => "click.example.net")),
    'LINKS TO click.example.net (SHOWN AS "login.example0.com", "login.example1.com", "login.example2.com")'
  );
  assert.equal(
    said(links(4, () => "click.example.net")),
    "LINKS TO click.example.net (SHOWN AS 4 OTHER ADDRESSES)"
  );
  const signature = links(
    9,
    (at) => `a-long-name-of-a-place-${at}.example.net`
  );
  assert.match(
    await lineOf(describeUpdateSendAs, { sendAsEmail, signature }),
    /^This will be REFUSED, whatever is answered: where its links lead has no room in one line/u
  );
  const take = Schema.decodeUnknownResult(updateSendAs.input);
  assert.equal(take({ sendAsEmail, signature })._tag, "Failure");
  assert.equal(take({ sendAsEmail, signature: counted })._tag, "Success");
});

const WWW = "https://www.example.com";
/** What people have in a signature, and in a vacation reply. */
const SIGNATURES = {
  "a file": link(`${WWW}/terms`, "AGB.pdf"),
  "a phone": `${link("tel:+41441234567", "044.123.45.67")} ${link("mailto:ada@example.com", "ada@example.com")} ${link(WWW, "www.example.com")}`,
  "a whole card in one link": link(
    WWW,
    "<div>Example AG</div><div>example.com</div><div>Old Mill 3</div>"
  ),
  "mail and website": `${link("mailto:ada@example.com", "ada@example.com")} ${link(WWW, "www.example.com")}`,
  "social links": `${link(WWW, "example.com")} ${["a", "b", "c", "d"].map((at) => link(`https://${at}.example.org/example`, at.toUpperCase())).join(" ")}`,
  "titles and places": `${link(WWW, "M.Sc., Dr.med. in St.Gallen")} ${link("tel:+41441234567", "+41 44 123 45 67")}`,
  "two phones, social links and a file": `${link("tel:+41441234567", "Phone")} ${link("tel:+41791234567", "Mobile")} ${link("mailto:ada@example.com", "ada@example.com")} ${link(WWW, "example.com")} ${link("https://a.example.org/example", "A")} ${link("https://b.example.org/example", "B")} ${link(`${WWW}/terms`, "AGB.pdf")}`,
};

test("what people have in a signature and in a vacation reply is never refused for its links", async () => {
  const dates = { endTime: "1799204400000", startTime: "1798599600000" };
  for (const [what, signature] of Object.entries(SIGNATURES)) {
    const html = `<p>Ada Lovelace</p><p>${signature}</p>`;
    const reply = {
      account: "work",
      now: { ...NOW, responseSubject: "Away until January, back after it" },
      responseBodyHtml: html,
    };
    // oxlint-disable-next-line no-await-in-loop -- one signature after the other.
    const lines = await Promise.all([
      lineOf(describeUpdateSendAs, { sendAsEmail, signature: html }),
      lineOf(describeUpdateVacation, reply),
      lineOf(describeUpdateVacation, { ...reply, ...dates }),
      lineOf(describeUpdateVacation, {
        ...reply,
        ...dates,
        now: { ...reply.now, responseBodyPlainText: "I am away. ".repeat(20) },
        restrictToContacts: true,
      }),
    ]);
    for (const line of lines) {
      assert.ok(line.length <= 256, line);
      assert.match(line, /LINK/u, what);
      assert.doesNotMatch(line, /REFUSED|NOWHERE|READS AS/u, what);
    }
  }
});

test("a phone number is no odd place, and comes after the hosts", () => {
  assert.equal(
    said(
      `${link("tel:+41441234567", "044.123.45.67")} ${link(WWW, "here")} ${link("mailto:", "mail")}`
    ),
    "LINKS TO www.example.com, mailto:, tel:+41441234567"
  );
});

test("what nobody sees in the words of a link hides no other host", () => {
  for (const words of [
    "example&#8203;.com",
    "exam&shy;ple.com",
    "example.&#8288;com",
    "example.c&#8205;om",
    "example\u2024com",
    "example\uFE52com",
    "example\u200A.com",
    "example&nbsp;.com",
    "ex&zwnj;ample &#8203;.com",
    // After the dot too, and what stands unseen between two letters.
    "example.<x></x>com",
    "example.<del></del>com",
    "example.<label></label>com",
    'example.<img src="t.png" width="0">com',
    "example.\u200Acom",
    "example.\u2009com",
    "example\u2800.com",
    "example.\u2800com",
    "example.\u0332com",
  ]) {
    assert.equal(
      said(link("https://other.example.net", words)),
      'LINKS TO other.example.net (SHOWN AS "example.com")',
      words
    );
  }
  assert.equal(
    said(link("https://other.example.net", "mu\u0308nchen.de")),
    'LINKS TO other.example.net (SHOWN AS "m\u00FCnchen.de")'
  );
});

/** As one gets a link by copying it from a page of Google's. */
const wrapped = (target: string) =>
  `https://www.google.com/url?sa=D&q=${encodeURIComponent(target)}`;
test("a link wrapped by Google's own pages leads where it sends on to", () => {
  const meeting = "https://meet.example.net/j/1";
  for (const [html, line] of [
    [link(wrapped(meeting), "meet.example.net/j/1"), "meet.example.net"],
    [
      link(wrapped("https://other.example.org/"), "meet.example.net/j/1"),
      'other.example.org (SHOWN AS "meet.example.net")',
    ],
    [
      link(wrapped("https://other.example.org/"), "google.com"),
      'other.example.org (SHOWN AS "google.com")',
    ],
    [
      link(
        `https://www.google.com/url?q=&url=${encodeURIComponent(meeting)}`,
        "meet.example.net/j/1"
      ),
      "meet.example.net",
    ],
    // With two targets nobody can say which it is.
    ...[
      `q=${meeting}&url=https://other.example.org`,
      `url=${meeting}&q=https://other.example.org`,
      `q=${meeting}&q=https://other.example.org`,
    ].map(
      (query) =>
        [
          link(`https://www.google.com/url?${query}`, "meet.example.net"),
          'www.google.com (SHOWN AS "meet.example.net")',
        ] as const
    ),
    // What it does not send on to, and any other page of theirs.
    [link(wrapped("ftp://files.example.net/a"), "here"), "www.google.com"],
    [
      link(`https://www.google.com/search?q=${meeting}`, "here"),
      "www.google.com",
    ],
  ] as const) {
    assert.equal(said(html), `LINKS TO ${line}`, html);
  }
});

test("many people in one mail link beside many in its words take no longer than they are long", () => {
  const MANY = 20_000;
  const people = (host: string) =>
    Array.from({ length: MANY }, (_, at) => `p${at}@${host}`);
  const [first] = ledToByHtml(
    link(
      `mailto:${people("example.com").join(",")}`,
      people("example.org").join(" ")
    )
  );
  // Each compared with each, this would take minutes.
  assert.deepEqual(first, {
    isUnseen: true,
    place: "p0@example.com",
    shownAs: "p0@example.org",
  });
});

test("where room is shortest, that several places are shown as others is said once", () => {
  const html = `${["a", "b", "c"].map((at) => link(`https://${at}.example.net`, `${at}.example.org`)).join(" ")} ${link("mailto:ada@example.com?cc=eve@example.org", "ada@example.com")} ${link(WWW, "here")}`;
  const led = ledToByHtml(html);
  assert.equal(
    linksSaid(led, { isAmple: false, tight: 3 }),
    "LINKS SHOWN AS OTHERS TO a.example.net, b.example.net, c.example.net, LINKS TO eve@example.org and 2 more"
  );
  assert.match(
    linksSaid(led, { isAmple: false, tight: 2 }) ?? "",
    /^LINKS TO a\.example\.net \(SHOWN AS "a\.example\.org"\), b/u
  );
});

test("a long name shown for a place is said as another where room is short", () => {
  const name = "a-long-name-of-a-department.example.org";
  const led = ledToByHtml(link("https://other.example.net", name));
  assert.equal(
    linksSaid(led, { isAmple: false, tight: 0 }),
    `LINKS TO other.example.net (SHOWN AS "${name}")`
  );
  assert.equal(
    linksSaid(led, { isAmple: false, tight: 1 }),
    "LINKS TO other.example.net (SHOWN AS ANOTHER)"
  );
});

/** Links to these hosts, all shown as another, where room is shortest. */
const shownAt = (hosts: readonly string[]) =>
  linksSaid(
    ledToByHtml(
      hosts.map((host) => link(`https://${host}`, "example.org")).join(" ")
    ),
    { isAmple: false, tight: 3 }
  );

test("several hosts below one other are said together there, but none that is nobody's", () => {
  assert.equal(
    shownAt(["a.go.example.net", "b.example.net", "b.go.example.net"]),
    "LINKS SHOWN AS OTHERS TO 2 HOSTS AT go.example.net, b.example.net"
  );
  assert.equal(
    shownAt(["a.example.net", "b.example.net"]),
    "LINKS SHOWN AS OTHERS TO a.example.net, b.example.net"
  );
  assert.equal(
    shownAt(["203.0.113.7", "198.0.113.7"]),
    "LINKS SHOWN AS OTHERS TO 203.0.113.7, 198.0.113.7"
  );
});

test("a place nobody could tell from its link is named before any other", () => {
  const plain = "abcd"
    .split("")
    .map((each) => link(`https://${each}.example.net`, "here"))
    .join(" ");
  const last = (html: string) =>
    linksSaid(ledToByHtml(`${plain} ${html}`), { isAmple: false, tight: 3 });
  for (const [html, line] of [
    // A mail link that writes to more people than it says.
    [
      link("mailto:ada@example.com?bcc=eve@example.org", "ada@example.com"),
      "eve@example.org and 5 more",
    ],
    [
      link("mailto:ada@example.com,eve@example.org", "Write to us"),
      "ada@example.com, eve@example.org and 4 more",
    ],
    [
      '<base href="https://other.example.org/">',
      "other.example.org and 4 more",
    ],
    // A name before the host, in a link and in its words.
    [
      link(
        "https://example.net@example.com/",
        "https://example.net@example.com/"
      ),
      "example.com and 4 more",
    ],
    ["https://example.net@example.com/", "example.com and 4 more"],
    // What a button and a title say.
    [
      '<form action="https://other.example.org"><input type="submit" value="example.com"></form>',
      'other.example.org (SHOWN AS "example.com") and 4 more',
    ],
    [
      '<a href="https://other.example.org" title="example.com">here</a>',
      'other.example.org (SHOWN AS "example.com") and 4 more',
    ],
  ] as const) {
    assert.equal(last(html), `LINKS TO ${line}`, html);
  }
  assert.equal(last(link("mailto:ada@example.com", "Write to us")), "5 LINKS");
});

const HERE = "https://example.com";
test("a quotation mark ends a link in a text, and a style has none", () => {
  for (const text of [
    `\u201E${HERE}\u201C`,
    `\u00AB${HERE}\u00BB`,
    `\u2018${HERE}\u2019`,
    `${HERE}\u2026`,
    `(${HERE}).`,
  ]) {
    assert.deepEqual(
      ledToByText(text).map(({ place }) => place),
      ["example.com"],
      text
    );
  }
  assert.equal(
    said(
      "<style>@import url(https://fonts.example.net/a);</style><title>https://b.example.net</title><p>Hi</p>"
    ),
    undefined
  );
});

test("HTML with parts only some mail programs show is said to have them", async () => {
  const signature =
    '<!--[if mso]><a href="https://other.example.net">x</a><![endif]--><p>Bo</p>';
  assert.match(
    await lineOf(describeUpdateSendAs, { sendAsEmail, signature }),
    /, with PARTS ONLY SOME PROGRAMS SHOW\. As/u
  );
});

test("a run of signs is read once, wherever it stands", () => {
  const MANY = 300_000;
  for (const sign of [".", "-", ")", "*", " ", "a.", "www.", "<", "\u200B"]) {
    const run = sign.repeat(MANY);
    // Each of these would take minutes if it were looked for from every sign of the run.
    assert.equal(
      ledToByText(`https://example.com/${run}a`)[0]?.place,
      "example.com"
    );
    assert.equal(
      ledToByHtml(`<a href="https://example.com">a${run}a${run}</a>`)[0]?.place,
      "example.com"
    );
  }
});
