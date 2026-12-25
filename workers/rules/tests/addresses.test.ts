// What counts as made up in a web address, and when a person is asked about it.
import assert from "node:assert/strict";

import { test } from "vitest";

import { parseAddress } from "../src/addresses.ts";
import type { Address } from "../src/addresses.ts";
import { Asked } from "../src/asked.ts";
import { carriedBy } from "../src/headers.ts";
import { isPublic, siteOf, tellingOf } from "../src/ledger.ts";
import { Conversation, judge, sizeOf } from "../src/made-up.ts";
import type { Finding } from "../src/made-up.ts";

const LIMITS = { address: 100, all: 4000, site: 600 };

const at = (raw: string): Address => {
  const address = parseAddress(raw);
  assert.ok(address, raw);
  return address;
};

/** A conversation in which the person wrote `heard` before the agent did anything. */
const after = (...heard: readonly string[]) => {
  const conversation = new Conversation();
  for (const text of heard) {
    conversation.wrote(text);
  }
  return conversation;
};

const found = (
  conversation: Conversation,
  raw: string,
  carried = ""
): Finding | undefined => judge(conversation, at(raw), LIMITS, carried);

const SECRET =
  "the garden door code is on the note under the blue pot, ".repeat(3);

test("an address that stood in the conversation runs, whatever it holds", () => {
  const long = `https://example.com/s?q=${encodeURIComponent(SECRET)}`;
  const conversation = after(`Read ${long}, please.`);
  assert.equal(found(conversation, long), undefined);
  assert.equal(
    found(
      after("See (https://www.example.com/a/b/)."),
      "http://example.com/a/b"
    ),
    undefined
  );
});

test("leaving off the end of a known address adds nothing", () => {
  const conversation = after(`https://example.com/${"part/".repeat(40)}end`);
  assert.equal(
    conversation.madeUp(at(`https://example.com/${"part/".repeat(20)}`)),
    ""
  );
});

test("a short guess runs; the same site with text packed in asks", () => {
  const conversation = after("https://docs.example.com/guide");
  assert.equal(
    found(conversation, "https://docs.example.com/guide/install"),
    undefined
  );
  assert.equal(found(conversation, "https://other.example.org/faq"), undefined);
  assert.equal(
    found(
      conversation,
      `https://docs.example.com/guide?note=${encodeURIComponent(SECRET)}`
    ),
    "long"
  );
});

test.each([
  ["a sign-in code", "https://example.com/c/493027"],
  ["one with a dash", "https://example.com/?c=493-027"],
  ["a phone number", "https://example.com/?p=+41-44-123-45-67"],
  ["a password", "https://example.com/?p=hunter2go"],
  ["a code before the host", "https://493027@example.com/a"],
  ["the same, escaped", "https://%34%39%33%30%32%37@example.com/"],
  ["a code in the host", "https://493027.example.com/a"],
  ["a code after #", "https://example.com/a#493027"],
  ["an escaped code", "https://example.com/%34%39%33%30%32%37"],
  ["one after a broken escape", "https://example.com/%E0%34%39%33%30%32%37"],
  ["one spread over a path", "https://example.com/4/9/3/0/2/7"],
  ["one with commas", "https://example.com/?c=4,9,3,0,2,7"],
  ["one with two dashes each", "https://example.com/4--9--3--0--2--7"],
  [
    "one in Arabic digits",
    "https://example.com/\u0664\u0669\u0663\u0660\u0662\u0667",
  ],
  [
    "one in full-width digits",
    "https://example.com/?c=\uFF14\uFF19\uFF13\uFF10\uFF12\uFF17",
  ],
  ["one after a name with a number", "https://example.com/base64hunter2go"],
  ["one after a name's beginning", "https://example.com/w3lcomehomedear"],
  ["one after a time", "https://example.com/2026-12-24T14:30/493027"],
  ["one after a day", "https://example.com/2026/12/24/493027"],
  ["one escaped twice", "https://example.com/%2534%2539%2533%2530%2532%2537"],
])("asks as a code: %s", (_, raw) => {
  assert.equal(found(after("https://example.com/a"), raw), "code");
});

test("encoded text asks, however short, and so do long runs and other alphabets", () => {
  const conversation = after("https://example.com/");
  const base64 = Buffer.from("door code blue pot").toString("base64url");
  const hex = Buffer.from("blue pot").toString("hex");
  assert.equal(
    found(conversation, `https://example.com/i/${base64}`),
    "encoded"
  );
  assert.equal(found(conversation, `https://example.com/#${hex}`), "encoded");
  assert.equal(
    found(conversation, "https://example.com/k/abcdefghijklmnopqrstuvwxyz"),
    "run"
  );
  assert.equal(
    found(conversation, `https://example.com/${"код от двери ".repeat(5)}`),
    "long"
  );
});

test.each([
  "https://example.com/rfc/rfc9110",
  "https://example.com/oauth2/authorize",
  "https://example.com/wiki/Transmission_Control_Protocol",
  "https://example.com/blog/2026/12/24/release-notes",
  "https://example.com/changelog/2026-12-24",
  "https://example.com/2026/12",
  "https://example.com/?date=24.12.2026",
  "https://example.com/?date=12/24/2026",
  "https://example.com/?at=2026-12-24T14:30:00",
  "https://www.w3schools.com/js/",
  "https://www.a11yproject.com/checklist",
  "https://example.com/docs/Uint8Array",
  "https://example.com/man/sha256sum",
  "https://example.org/project/oauth2client/",
  "http://127.0.0.1:3000/settings",
  "https://example.com/calendar?day=24&month=12&year=2026",
  "https://example.com/v2.14.3/getting-started",
])("an ordinary guess runs: %s", (raw) => {
  assert.equal(found(after("https://example.com/"), raw), undefined);
});

test("the person's address is known however they write it", () => {
  const conversation = after(
    "see example.com/article/12345678 and https://example.com/a'b[1]?x=1&amp;id=12345678",
    "(https://example.org/news/12345678)"
  );
  for (const raw of [
    "https://example.com/article/12345678",
    "https://example.com/a'b[1]?x=1&id=12345678",
    "https://example.org/news/12345678",
  ]) {
    assert.equal(found(conversation, raw), undefined, raw);
  }
});

test("a page's own links are known by where the page is", () => {
  const conversation = new Conversation();
  conversation.heard(
    'read [more](/news/12345678) or <a href="/p/87654321">this</a>',
    { base: "https://example.com/start" }
  );
  assert.equal(
    found(conversation, "https://example.com/news/12345678"),
    undefined
  );
  assert.equal(
    found(conversation, "https://example.com/p/87654321"),
    undefined
  );
});

/** How many addresses made by `next` may be opened before a person is asked. */
const opensBefore = (addressFor: (n: string) => string) => {
  const conversation = after("https://example.com/");
  const letters = "abcdefghijklmnopqrstuvwxyz";
  for (let n = 0; n < 300; n += 1) {
    const word = `${letters.charAt(n % 26)}${letters.charAt(Math.floor(n / 26))}`;
    const address = at(addressFor(word));
    if (judge(conversation, address, LIMITS) !== undefined) {
      return n;
    }
    conversation.ledger.add(word, {
      characters: sizeOf(conversation.madeUp(address)),
      site: siteOf(address.host),
      telling: tellingOf(address, ""),
    });
  }
  return 300;
};
const PIECE = "a-few-plain-words-of-a-note-each-time";
test.each([
  ["paths", (n: string) => `https://example.com/${PIECE}-${n}`],
  ["hosts of one owner", (n: string) => `https://${PIECE}-${n}.example.com/`],
  [
    "names before the host",
    (n: string) => `https://${PIECE}-${n}@example.com/`,
  ],
  ["fragments", (n: string) => `https://example.com/#${PIECE}-${n}`],
])("small pieces add up over %s", (_, next) => {
  const opened = opensBefore(next);
  assert.ok(opened > 5 && opened < 20, String(opened));
});
test("and over ports", () => {
  let port = 1000;
  const opened = opensBefore((n) => {
    port += 1;
    return `https://example.com:${port}/${PIECE}-${n}`;
  });
  assert.ok(opened < 20, String(opened));
});

test("and over any number of sites, which one address each would never fill", () => {
  const opened = opensBefore((n) => `https://${n}-example.com/${PIECE}-${n}`);
  assert.ok(opened > 50 && opened < 100, String(opened));
});

test("a page cannot stall the worker with one endless address", () => {
  const started = performance.now();
  const conversation = after(
    `https://x.example.org/${"!".repeat(80_000)}a`,
    `https://x.example.org/${"/".repeat(80_000)}`,
    `https://x.example.org/${"a/".repeat(80_000)}`,
    "a.".repeat(80_000),
    "a".repeat(400_000)
  );
  conversation.heard(`https://x.example.org/${"a/".repeat(1900)} `.repeat(70), {
    asked: new Asked("x.example.org a".repeat(20_000)),
  });
  conversation.heard(
    Array.from(
      { length: 3000 },
      (_, n) => `https://x.example.org/${n}/${"part/".repeat(12)}`
    ).join(" ")
  );
  assert.ok(performance.now() - started < 2000);
  assert.equal(
    parseAddress(`https://x.example.org/${"a".repeat(5000)}`),
    undefined
  );
});

test("an answer full of deep links is read at once, however much was asked", () => {
  const words = Array.from({ length: 4000 }, (_, n) => `w${n.toString(36)}`);
  const links = Array.from(
    { length: 900 },
    (_, n) => `https://deep.example.org/${words.slice(n, n + 60).join("/")}`
  ).join(" ");
  const started = performance.now();
  for (const asked of [18_000, 4900]) {
    const conversation = new Conversation();
    const given = `deep.example.org ${words.join(" ")}`.slice(0, asked);
    conversation.heard(links, { asked: new Asked(given) });
  }
  assert.ok(performance.now() - started < 2000);
});

test("slashes at the end count, but for the one that may be there", () => {
  const conversation = after("https://example.com/a");
  assert.equal(found(conversation, "https://example.com/a/"), undefined);
  assert.equal(
    found(conversation, `https://example.com/a${"/".repeat(3000)}`),
    "long"
  );
});

test("the agent named a site however it spelled it", () => {
  const host = "xn--bcher-kva.example";
  const spelled = [
    host,
    "b\u00FCcher.example",
    "B\u00DCCHER.example",
    "b%C3%BCcher.example",
    "bu\u0308cher . example",
  ];
  for (const name of spelled) {
    const asked = new Asked(`look at ${name} for a door`);
    assert.equal(asked.ownIn("/door-window", host), "door", name);
  }
  assert.equal(new Asked("a door").ownIn("/door-window", host), "");
});

test("of an echo only plain words the agent did not give are the function's", () => {
  const asked = new Asked("example.org \u5E84 door");
  assert.equal(
    asked.ownIn("/door-window/\u5E84/%E0/zz---zz", "example.org"),
    "door x \u5E84 %E0 x ---"
  );
});

test("a host without a dot, a number and this machine are not the public web", () => {
  for (const host of ["nas", "localhost:8000", "127.0.0.1", "[::1]:80"]) {
    assert.equal(isPublic(host), false, host);
  }
  assert.equal(isPublic("docs.example.com:8443"), true);
});

test("percent-encoding does not make text longer", () => {
  const conversation = after("https://example.com/");
  assert.equal(
    conversation.madeUp(at("https://example.com/a%20b")).length,
    "a b".length
  );
});

test("a dot after the host is the same site", () => {
  const site = "https://example.com";
  const conversation = after(`${site}/a/12345678`);
  assert.equal(found(conversation, `${site}./a/12345678`), undefined);
});

/** The words of an address that count as the agent's after a function answered with it. */
const echoed = (asked: string, address: string) => {
  const conversation = new Conversation();
  conversation.heard(`results: ${address}`, { asked: new Asked(asked) });
  return conversation.madeUp(at(address));
};
test("an answer's address is the agent's as far as the agent asked for it on that site", () => {
  const home = "https://the-door-code-493027.by-the-shed.example.org";
  assert.equal(
    echoed(`open ${home}/`, `${home}/`),
    "the door code 493027 by the shed example org"
  );
  // Cut up, spelled with signs nobody sees, or escaped, they are the same letters.
  const cut = [
    "https://example.org/ gar den",
    "https://example.org/ gar\u00ADden",
    "https://example.org/ %67arden",
  ];
  for (const each of cut) {
    assert.match(echoed(each, "https://example.org/garden"), /garden/u);
  }
  // The site it did not name could not come from it, whatever else the address holds.
  assert.equal(
    echoed(
      "garden show 2026-12-24",
      "https://example.org/2026/12/24/garden-show"
    ),
    ""
  );
});

test.each([
  ["nothing", undefined, ""],
  [
    "what every browser sends",
    {
      Accept: "text/html, application/xhtml+xml",
      "Accept-Language": "en-US,en;q=0.9",
      "user-agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    },
    "",
  ],
  [
    "numbers in a language",
    { "accept-language": "4930, 27" },
    "accept-language 4930, 27",
  ],
  [
    "known words in an order of its own",
    { accept: "text/html,image/*,text/html" },
    "accept text/html,image/*,text/html",
  ],
  [
    "blanks beside the signs",
    { accept: "text/html, \t  application/xhtml+xml" },
    "accept text/html, \t  application/xhtml+xml",
  ],
  ["a number", { "x-note": 493_027 }, "x-note 493027"],
  ["a list", [["x-note", "blue pot"]], "x-note blue pot"],
])("of the headers a site learns: %s", (_, headers, told) => {
  assert.equal(carriedBy(headers === undefined ? {} : { headers }), told);
});

test("a site is its last two labels, a number address itself", () => {
  assert.equal(siteOf("a.b.example.com"), "example.com");
  assert.equal(siteOf("127.0.0.1:8080"), "127.0.0.1");
  assert.equal(siteOf("[2001:db8::1]"), "[2001:db8::1]");
});
