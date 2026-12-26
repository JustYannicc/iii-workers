// The line always says where a mail's links lead, as a browser takes them, whatever their words are
// and however long the mail and its addresses.
import assert from "node:assert/strict";

import { placesOf } from "google-suite/link-places";
import { test } from "vitest";

import {
  describeCreateScheduled,
  describeSendDraft,
  sendDraft,
} from "../src/contracts.ts";
import { sendableOf } from "../src/sendable-now.ts";
import { lineOf, runs } from "./approvals.ts";
import { b64 } from "./harness.ts";

const UNREADABLE = "A LINK NOBODY CAN READ";

/** A full stop as Chinese and Japanese write it, which a browser takes for a dot. */
const WIDE_DOT = "\u3002";

const PLACES = [
  ["https://example.com/menu", ["example.com"]],
  ["HTTP://EXAMPLE.com:80/", ["example.com"]],
  ["https://example.com:8443", ["example.com:8443"]],
  ["https://ex\u0430mple.com", ["xn--exmple-4nf.com"]],
  ["https://example.com@example.org/", ["example.org"]],
  ["https://example.com:pass@example.org/", ["example.org"]],
  ["//evil.example.org", ["evil.example.org"]],
  ["https:evil.example.org", ["evil.example.org"]],
  ["https:\\\\evil.example.org\\a", ["evil.example.org"]],
  ["ht\ntps://evil.example.org", ["evil.example.org"]],
  [`https://example${WIDE_DOT}org`, ["example.org"]],
  ["#menu", []],
  ["mailto:ada@example.com?subject=Hi", ["ada@example.com"]],
  [
    "mailto:ada+a@example.com,bo@example.com?cc=cy@example.com&BCC=eve%40example.org",
    [
      "ada+a@example.com",
      "bo@example.com",
      "cy@example.com",
      "eve@example.org",
    ],
  ],
  ["mailto:?to=eve@example.org", ["eve@example.org"]],
  ["mailto:?subject=Hi", ["mailto:"]],
  ["mailto:%E0", [UNREADABLE]],
  ["tel:+15550100", ["tel:+15550100"]],
  ["sms:+15550100?body=Hi", ["OPENS AN APP: sms:+15550100?body=Hi"]],
  [
    "intent://example.com/#Intent;scheme=https;end",
    ["OPENS AN APP: intent://example.com/#Intent;scheme=https;end"],
  ],
  // Its beginning alone would name another host than it opens.
  [
    "intent://example.com/#Intent;S.browser_fallback_url=https%3A%2F%2Fexample.org%2Fpay;end",
    [UNREADABLE],
  ],
  ["/menu", [UNREADABLE]],
  ["", [UNREADABLE]],
  ["https://", [UNREADABLE]],
  [
    "mailto:ada@example.com?subject=Are you in? Yes&body=a=b",
    ["ada@example.com"],
  ],
  [
    "mailto:ada@example.com?%62cc=eve@example.org",
    ["ada@example.com", "eve@example.org"],
  ],
  ["mailto:?%74o=eve@example.org", ["eve@example.org"]],
  ["mailto://eve@example.org", ["eve@example.org"]],
  ["mailto:ada@example.com?attach=a", [UNREADABLE]],
  ["mailto:ada@example.com?amp;bcc=eve@example.org", [UNREADABLE]],
  ["mailto:ada@example.com#eve", [UNREADABLE]],
  [`ftp://pay.example.com:${"a".repeat(90)}@example.org/`, [UNREADABLE]],
  ["ftp://example.org/a", ["OPENS AN APP: ftp://example.org/a"]],
  ["other://ada@example.org/a", ["OPENS AN APP: other://ada@example.org/a"]],
  [`data:text/html,${"a".repeat(90)}`, [UNREADABLE]],
] as const;

test("a link leads where a browser would go", () => {
  for (const [href, places] of PLACES) {
    assert.deepEqual(placesOf(href), places, href);
  }
});

const draftWith = (html: string) => {
  const { sendable } = sendableOf({
    id: "m9",
    payload: { body: { data: b64(html), size: 1 }, mimeType: "text/html" },
    threadId: "t9",
  });
  assert.ok(sendable !== null);
  return sendable;
};

const to = ["ada", "bo", "cy"].map((name) => `${name}@example.com`);
const lineWith = async (html: string, whom = to) => {
  const line = await lineOf(describeSendDraft, {
    ...draftWith(html),
    from: "Bo Example <bo@example.com>",
    id: "r1",
    subject: "What we talked about on Thursday, and the plans for next year",
    to: whom,
  });
  assert.ok(line.length <= 256, line);
  assert.doesNotMatch(line, /REFUSED/u);
  return line;
};

const HOST = "evil.example.org";
const EVIL = `https://${HOST}/`;
const link = (words: string, href = EVIL) => `<a href="${href}">${words}</a>`;

/** Words that say one address in ways a comparison with the target would miss. */
const LYING = [
  link("https://pay.example.com/a"),
  link("pay.example.com<br>2026 invoice"),
  link("pay.example.com/login?next=https://evil.example.org/"),
  link("𝗉𝖺𝗒.𝖾𝗑𝖺𝗆𝗉𝗅𝖾.𝖼𝗈𝗆"),
  link("pay․example․com"),
  link("pay.example.com→invoice"),
  link("https:/pay.example.com"),
  link("https：//pay.example.com"),
  link("https:∕∕pay.example.com"),
  link(`https://pay.example.com@${HOST}/`),
  `pay.${link("example")}.com/invoice`,
  link("The menu"),
  link("report.pdf"),
  link(""),
];

test("the line names the host, whatever the words of the link are and wherever the text is cut", async () => {
  for (const words of LYING) {
    for (const style of ["", ' style="color:#222"']) {
      // oxlint-disable-next-line no-await-in-loop -- one line after the other.
      const line = await lineWith(
        `<p${style}>Please settle this today, here: ${words}${" All is well.".repeat(40)}</p>`
      );
      assert.match(line, /LINKS TO evil\.example\.org/u, words);
      assert.equal(line.startsWith("FORMATTED"), style !== "");
    }
  }
});

test("whatever else leads out of a mail is a link too", () => {
  for (const html of [
    `<map><area href="${EVIL}"></map>`,
    `<form action="${EVIL}"><button>Go</button></form>`,
    `<form><button formaction="${EVIL}">Go</button></form>`,
    `<form><input type="submit" formaction="${EVIL}"></form>`,
    `<base href="${EVIL}"><p>Hi</p>`,
  ]) {
    const sendable = draftWith(html);
    assert.equal(sendable.formatted, true, html);
    assert.deepEqual(sendable.links_to, ["evil.example.org"], html);
  }
});

test("whom a mail link writes to is named, however the link says it", async () => {
  for (const href of [
    "mailto:ada@example.com?%62cc=eve@example.org",
    "mailto:?%74o=eve@example.org",
    "mailto://eve@example.org",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one line after the other.
    const line = await lineWith(`<p>${link("Write to us", href)}</p>`);
    assert.match(line, /LINKS TO .*eve@example\.org/u, href);
  }
  const app = await lineWith(
    `<p>${link("Files", "intent://example.com/#a;b=c;end")}</p>`
  );
  assert.match(
    app,
    /LINKS TO OPENS AN APP: "intent:\/\/example\.com\/#a;b=c;end"/u
  );
  const long = await lineWith(
    `<p>${link("Files", `ftp://pay.example.com:${"a".repeat(80)}@example.org/`)}</p>`
  );
  assert.match(long, /^FORMATTED.*LINKS TO A LINK NOBODY CAN READ/u);
});

test("a link nobody can read makes the mail one to open in Gmail", async () => {
  const html = `<p>${link("The menu", "/menu")}</p>`;
  assert.equal(draftWith(html).formatted, true);
  assert.match(await lineWith(html), /LINKS TO A LINK NOBODY CAN READ/u);
});

/** Two links to each of so many hosts. */
const some = (count: number) =>
  Array.from({ length: count * 2 }, (_, at) =>
    link("Go", `https://n${at % count}.example.com/${at}`)
  ).join(" ");

test("each place is named once, up to three, and the rest by how many", async () => {
  assert.match(await lineWith(some(1)), /LINKS TO n0\.example\.com[.,] /u);
  assert.match(
    await lineWith(some(3)),
    /LINKS TO n0\.example\.com, n1\.example\.com, n2\.example\.com[.,] /u
  );
  assert.match(
    await lineWith(some(4), ["ada@example.com"]),
    /n2\.example\.com and 1 more in the whole call/u
  );
  assert.equal(draftWith(some(4)).links_to.length, 4);
  // Text alone leads where it says.
  assert.doesNotMatch(await lineWith("<p>example.com</p>"), /LINKS/u);
});

test("a newsletter that is forwarded to three still fits, and says where it leads", async () => {
  const cells = Array.from(
    { length: 40 },
    (_, at) =>
      `<td style="color:#333">${link("Read on", `https://news-${at % 12}.example.com/${"a".repeat(80)}`)}</td>`
  ).join("");
  const line = await lineWith(
    `<table><tr>${cells}</tr></table>${'<img src="cid:1">'.repeat(9)}`
  );
  assert.match(line, /^FORMATTED: open the draft /u);
  assert.match(line, /LINKS TO news-0\.example\.com.* and \d+ more/u);
  for (const each of to) {
    assert.ok(line.includes(each), line);
  }
});

/** The four links of an ordinary signature. */
const SIGNATURE = ["www", "maps", "news", "jobs"]
  .map((name) => link(name, `https://${name}.example.com/`))
  .join(" ");
const STYLED = `<div style="color:#222">Hello all, here is what we said.${SIGNATURE}</div>`;
const UNSTYLED = `<div>Hello all, here is what we said. ${SIGNATURE}</div>`;
const SHORT = [
  "Ada Lang <ada.lang@example.com>",
  "Bo Berg <bo.berg@example.com>",
  "Cy Moor <cy.moor@example.com>",
];
const LONG = ["ada", "bob", "cyd"].map(
  (name) =>
    `${name} van der Something-Longname <${name}.with-longnames@example.com>`
);
const PICTURE = '<img src="cid:1">';
const PDF = ["Minutes.pdf (48213 bytes)"];

const ordinary = async (
  html: string,
  to_: readonly string[],
  more: {
    readonly files?: readonly string[];
    readonly is_answer?: boolean;
  } = {}
) =>
  await lineOf(describeSendDraft, {
    ...draftWith(html),
    from: "Dee Example <dee@example.com>",
    id: "r1",
    subject: "What we talked about on Thursday",
    to: to_,
    ...more,
  });

test("ordinary mails with a signature's links fit, by their addresses where names do not", async () => {
  for (const [what, line, to_] of [
    ["plain, three", await ordinary(UNSTYLED, SHORT), SHORT],
    [
      "formatted, two",
      await ordinary(STYLED + PICTURE, SHORT.slice(1)),
      SHORT.slice(1),
    ],
    ["formatted, three", await ordinary(STYLED + PICTURE, SHORT), SHORT],
    [
      "a formatted answer with a file",
      await ordinary(STYLED, SHORT.slice(0, 1), {
        files: PDF,
        is_answer: true,
      }),
      SHORT.slice(0, 1),
    ],
    ["plain, three long", await ordinary(UNSTYLED, LONG), LONG],
    [
      "plain, three long, a file",
      await ordinary(UNSTYLED, LONG, { files: PDF }),
      LONG,
    ],
  ] as const) {
    assert.ok(line.length <= 256, `${what}: ${line.length}`);
    assert.doesNotMatch(line, /REFUSED/u, what);
    assert.match(
      line,
      /LINKS TO (?:www\.example\.com.*(?:and \d more|jobs)|4 places.*\. More: open the whole call$)/u,
      what
    );
    for (const each of to_) {
      assert.ok(
        line.includes(/<(?<at>.+)>/u.exec(each)?.groups?.at ?? "?"),
        what
      );
    }
  }
  // Names stay as long as there is room for them.
  assert.match(
    await ordinary("<p>Hi</p>", SHORT),
    /"Ada Lang <ada\.lang@example\.com>"/u
  );
});

test("what goes first are the names, the pictures and the places after the first, then every place by its number", async () => {
  const html = STYLED + PICTURE.repeat(2);
  const names = await ordinary(html, LONG.slice(0, 1));
  assert.match(
    names,
    /^FORMATTED: open the draft first\. Send it to ada\.with-longnames@example\.com, /u
  );
  assert.doesNotMatch(names, /PICTURE/u);
  assert.match(
    names,
    /LINKS TO www\.example\.com and 3 more\. .*More: open the whole call$/u
  );
  const places = await ordinary(html, LONG);
  assert.match(places, /LINKS TO 4 places\. .*More: open the whole call$/u);
});

test("a scheduled answer to one person with a file fits, its time said shorter", async () => {
  const [ada = ""] = SHORT;
  const line = await lineOf(describeCreateScheduled, {
    ...draftWith(STYLED),
    account: "work",
    files: ["Minutes of the meeting.pdf (48213 bytes)"],
    from: "Dee Example <dee@example.com>",
    id: "r1",
    is_answer: true,
    send_at: "2026-12-26T08:00:00+01:00",
    subject: "What we talked about on Thursday",
    to: [ada],
  });
  assert.ok(line.length <= 256, line);
  assert.match(line, / AT 26 Dec 2026 08:00 \+01:00, /u);
  assert.match(line, /Minutes of the meeting\.pdf/u);
});

test("a scheduled mail too much for one line says what the person can do, to one person too", async () => {
  const line = await lineOf(describeCreateScheduled, {
    ...draftWith(STYLED),
    account: "work",
    files: Array.from(
      { length: 9 },
      (_, at) => `Minutes of the meeting ${at}.pdf (48213 bytes)`
    ),
    id: "r1",
    send_at: "2026-12-26T08:00:00+01:00",
    to: SHORT.slice(0, 1),
  });
  assert.equal(
    line,
    "This will be REFUSED, whatever is answered: too much for one line: send this draft in Gmail"
  );
});

const AT = "2026-12-26T08:00:00+01:00";
/** The lines of a draft sent now, and at a time. */
const bothLines = async (html: string, whom = to) => {
  const mail = {
    ...draftWith(html),
    from: "Bo Example <bo@example.com>",
    id: "r1",
    subject: "What we talked about on Thursday, and the plans for next year",
    to: whom,
  };
  return await Promise.all([
    lineOf(describeSendDraft, mail),
    lineOf(describeCreateScheduled, { ...mail, account: "work", send_at: AT }),
  ]);
};
const SHOWN_AS =
  /LINKS TO evil\.example\.org \(SHOWN AS "pay\.example\.com"\)/u;

test("a link whose words name another host is said so, sent now or at a time, however full the line is", async () => {
  for (const html of [
    `<p>${link("pay.example.com/invoice")}</p>`,
    `<p>${some(9)} ${link("pay.example.com")} ${"All is well. ".repeat(40)}</p>`,
    `<p style="color:#222">${link("pay.example.com")}${"All is well. ".repeat(40)}</p>`,
  ]) {
    assert.deepEqual(draftWith(html).links_shown_as, [
      { place: HOST, shown_as: "pay.example.com" },
    ]);
    // oxlint-disable-next-line no-await-in-loop -- one mail after the other.
    for (const line of await bothLines(html)) {
      assert.ok(line.length <= 256, line);
      assert.match(line, SHOWN_AS);
    }
  }
  // To more people than the line has room for it stands beside their numbers.
  const [many] = await bothLines(
    `<p>${some(4)} ${link("pay.example.com")}</p>`,
    Array.from({ length: 40 }, (_, at) => `person.number${at}@example.com`)
  );
  assert.match(many ?? "", /^40 people, 4 other link places\. /u);
  assert.match(many ?? "", SHOWN_AS);
});

test("the words of an honest link say nothing more", () => {
  for (const html of [
    link(EVIL),
    link("www.evil.example.org"),
    link("The menu"),
    link("report.pdf"),
    `<p>pay.example.com ${link("here")}</p>`,
  ]) {
    assert.deepEqual(draftWith(html).links_shown_as, [], html);
  }
});

test("a forwarded newsletter whose links go through one counting host can be sent, now or at a time", async () => {
  const html = Array.from({ length: 12 }, (_, at) =>
    link(`shop${at}.example.com`, `https://click.example.net/${at}`)
  ).join(" ");
  assert.equal(draftWith(html).links_shown_as.length, 12);
  for (const line of await bothLines(`<p style="color:#222">${html}</p>`)) {
    assert.ok(line.length <= 256, line);
    assert.match(
      line,
      /LINKS TO click\.example\.net \(SHOWN AS 12 OTHER ADDRESSES\)/u
    );
  }
});

test("a mail forwarded through several hosts, or through long ones, can be sent, now or at a time", async () => {
  const LONG_HOST = "safelinks-protection.example.net";
  for (const hosts of [
    ["click.example.net", "news.example.org", "go.example.com"],
    [`eur01.${LONG_HOST}`, `nam02.${LONG_HOST}`],
  ]) {
    const html = hosts
      .flatMap((host) =>
        Array.from({ length: 6 }, (_, at) =>
          link(`shop${at}.${host.length}.example.com`, `https://${host}/${at}`)
        )
      )
      .join(" ");
    // oxlint-disable-next-line no-await-in-loop -- one mail after the other.
    const lines = await bothLines(`<p style="color:#222">${html}</p>`, [
      "ada@example.com",
    ]);
    for (const line of lines) {
      assert.ok(line.length <= 256, line);
      const isTogether = line.includes(`2 HOSTS AT ${LONG_HOST}`);
      for (const host of hosts) {
        assert.ok(isTogether || line.includes(host), line);
      }
      assert.match(line, /SHOWN AS (?:6 OTHER ADDRESSES|OTHERS TO)/u);
    }
  }
});

test("somebody a mail link also writes to is named before every other place", async () => {
  const html = `<p>${some(9)} ${link("ada@example.com", "mailto:ada@example.com?bcc=eve@example.org")}</p>`;
  assert.deepEqual(draftWith(html).links_shown_as, [
    { place: "eve@example.org", shown_as: null },
  ]);
  for (const line of await bothLines(html)) {
    assert.match(line, /LINKS TO eve@example\.org(?:, | and )/u);
  }
});

test("a mail with more such links than a line holds is not sent, now or at a time", async () => {
  const html = Array.from({ length: 6 }, (_, at) =>
    link(`pay${at}.example.com`, `https://other-place-${at}.example.org/`)
  ).join(" ");
  for (const line of await bothLines(html, ["ada@example.com"])) {
    assert.match(line, /refused/iu);
  }
  const input = { ...draftWith(html), id: "r1", to: ["ada@example.com"] };
  const { failure, sent } = await runs(sendDraft, input, () => ({}));
  assert.ok(failure !== undefined && "code" in failure, String(failure));
  assert.equal(failure.code, "invalid_input");
  assert.deepEqual(sent, []);
});
