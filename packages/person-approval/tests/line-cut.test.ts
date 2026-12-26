// Where a text is cut that a line shows by its start: where it can be seen, never inside an address, and
// with a word of the links that nobody is shown.
import assert from "node:assert/strict";

import { test } from "vitest";

import { linksFollow, startOfName, startOfText } from "../src/line.ts";
import type { Whole } from "../src/line.ts";

const whole: Whole = (words) => JSON.stringify(words);
/** A name and a text as a worker's own lines have them, made of the three. */
const quoted = (words: string, most: number) => {
  const start = startOfName(words, most, whole);
  return whole(start === undefined ? words : `${start}…`);
};
const cut = (words: string, most: number) => {
  const start = startOfText(words, most, whole);
  if (start === undefined) {
    return whole(words);
  }
  const links = linksFollow(words.slice(start.length));
  return `${whole(`${start}…`)} (${words.length} characters${links === undefined ? "" : `, ${links}`})`;
};

/** How long each text of a line may be, and everything in between. */
const LENGTHS = Array.from({ length: 80 }, (_, at) => at + 10);

test("a text is cut where it can be seen, and a short one stands whole", () => {
  assert.equal(quoted("The roof leaks", 60), '"The roof leaks"');
  assert.equal(quoted("The roof leaks in winter", 12), '"The roof …"');
  assert.equal(
    cut("The roof leaks in winter", 12),
    '"The roof …" (24 characters)'
  );
});

/** What makes another host of `example.com`: all of it has to be seen. */
const OTHER = "other.example.org";
const ON = `.${OTHER}`;
const HOST = `https://login.example.com${ON}/x`;
test("a text is never cut inside a link: it ends before one, and says that a link follows", () => {
  assert.equal(
    cut(`Sign in to our timesheets here (${HOST}) by Friday`, 50),
    '"Sign in to our timesheets here…" (88 characters, a link follows)'
  );
  // As Service Management's own texts have it.
  assert.equal(
    cut(`Sign in: [our timesheets|${HOST}]`, 40),
    '"Sign in: [our timesheets…" (71 characters, a link follows)'
  );
  assert.equal(
    cut(`${"The roof leaks. ".repeat(6)}${HOST} and ${HOST}`, 30),
    `"The roof leaks. The roof le…" (${96 + 2 * HOST.length + 5} characters, 2 links follow)`
  );
});

test("whatever the length, no start of a host stands in a line that could be another one", () => {
  const texts = [
    `See ${HOST} now`,
    `See our timesheets (${HOST})`,
    `[picture: ${HOST}, the roof]`,
    `<${HOST}>`,
    `Write to ada@example.com${ON} today`,
    `Open login.example.com${ON} today`,
    "Open login\uFF0Eexample\u3002com.other.example.org today",
    `x${HOST}`,
    // A port, with and without a path.
    `Open login.example.com${ON}:8443 today`,
    `Open login.example.com${ON}:8443/x today`,
    // Signs around a host: Markdown's, quotes, Chinese ones.
    `Open **login.example.com${ON}** today`,
    `Open _login.example.com${ON}_ today`,
    `Open \`login.example.com${ON}\` today`,
    `Open login.example.com${ON}_ today`,
    `Open \u201Clogin.example.com${ON}\u201D today`,
    `Open \u8BF7\u770Blogin.example.com${ON}\uFF0C\u8C22\u8C22\u5927\u5BB6`,
    // A link without a scheme, and one with a name before its host.
    `See [our timesheets](//login.example.com${ON}/x) today`,
    `See https://login.example.com@${OTHER}/x today`,
    `See login.example.com:x@${OTHER}/x today`,
    `See https://login.example.com@${OTHER}:8443/ today`,
    `See https://login.example.com:x@${OTHER}/x today`,
    // Slashes missing, or written the other way round, as a browser takes them too.
    `See https:login.example.com${ON}/x today`,
    `See https:\\\\login.example.com${ON}/x today`,
    `See \\\\login.example.com${ON}/x today`,
    `Write to mailto:ada@example.com${ON} today`,
    // More signs that stand around one.
    `Open ~~login.example.com${ON}~~ today`,
    `Open \u00ABlogin.example.com${ON}\u00BB today`,
    `Open url=https://login.example.com${ON},x today`,
    `See <${HOST}|our timesheets> today`,
    // Letters that a browser reads as plain ones, and one that nobody sees.
    `Open login.example.\u{1D41C}\u{1D428}\u{1D426}${ON} today`,
    `Open login.example.com\u200B${ON} today`,
  ];
  for (const text of texts) {
    for (const most of LENGTHS) {
      const line = quoted(text, most);
      assert.ok(line.length <= Math.max(most, 3), line);
      for (const shown of [line, cut(text, most)]) {
        assert.ok(
          !shown.includes("…") ||
            /other\.example\.org[^a-z.]/u.test(shown) ||
            !/login|ada@/u.test(shown),
          `${most}: ${shown}`
        );
      }
    }
  }
});

test("dots behind a host are no part of it: it stands whole or not at all", () => {
  const text = `Open login.example.com${ON}... today`;
  assert.equal(quoted(text, 46), '"Open…"');
  assert.equal(quoted(text, 47), `"Open login.example.com${ON}... …"`);
});

test("an address of numbers is never cut inside, and any other number is", () => {
  const text = "The printer is at 192.0.2.100 today";
  for (const most of LENGTHS) {
    const line = cut(text, most);
    assert.ok(line.includes("192.0.2.100") || !line.includes("192"), line);
  }
  assert.equal(
    cut("It grew by 1234.5678 today", 19),
    '"It grew by 1234.…" (26 characters)'
  );
});

test("no bracket stays open where the cut falls right before a link", () => {
  for (const most of LENGTHS) {
    assert.doesNotMatch(cut(`Our timesheets (${HOST})`, most), /\(…/u);
  }
});

/** How many links a cut text says that follow. */
const followIn = (shown: string) =>
  shown.endsWith(", a link follows)")
    ? 1
    : Number(/, (?<many>\d+) links follow\)$/u.exec(shown)?.groups?.many ?? 0);
test("whatever the length, each link is shown up to its path or said to follow", () => {
  const text = `Our timesheets (${HOST}), the roof ${HOST} and [the door](${HOST}) by Friday`;
  for (const most of LENGTHS) {
    const shown = cut(text, most);
    const hosts = shown.split(HOST.slice(0, -1)).length - 1;
    assert.equal(hosts + followIn(shown), 3, shown);
  }
});

test("a backslash ends no host: what stands before an @ behind it is part of the link", () => {
  const link = `https://${OTHER}\\@login.example.com/x`;
  assert.equal(
    cut(`Our timesheets for you: ${link}`, 24),
    '"Our timesheets for yo…" (70 characters, a link follows)'
  );
  for (const most of LENGTHS) {
    const shown = cut(`See ${link} today`, most);
    assert.ok(
      !shown.includes("other") || shown.includes("@login.example.com/x"),
      shown
    );
  }
});

const follows = (text: string) => cut(`The roof leaks. ${text}`, 18);
test("a link with words of its own is one link, and two without a space between them are two", () => {
  assert.match(
    follows(`[https://example.com](${HOST})`),
    /, a link follows\)$/u
  );
  assert.match(
    follows(`[https://example.com|${HOST}]`),
    /, a link follows\)$/u
  );
  // Words that name another host are no link of their own either.
  assert.match(
    follows(`[login.example.com](https://${OTHER}/x)`),
    /, a link follows\)$/u
  );
  assert.match(follows(`[one](${HOST})[two](${HOST})`), /, 2 links follow\)$/u);
  // Words in a bracket that no link follows are counted themselves.
  assert.match(follows(`[${HOST} | the roof`), /, a link follows\)$/u);
  assert.match(follows(`[${HOST}](the roof)`), /, a link follows\)$/u);
  assert.match(follows(`${HOST} | ${HOST}`), /, 2 links follow\)$/u);
});

test("a Chinese text is cut as any other, its full stops part no host", () => {
  const text = "\u4ECA\u5929\u4E0B\u96E8\u3002\u660E\u5929\u6674\u5929".repeat(
    4
  );
  assert.equal(cut(text, 12), `"${text.slice(0, 9)}…" (36 characters)`);
});

test("a link that stands alone is cut behind its host, and never before the end of that", () => {
  const title = "https://docs.example.com/roof/repairs/2026/winter";
  assert.equal(quoted(title, 40), '"https://docs.example.com/…"');
  assert.equal(quoted(title, 20), '"…"');
  assert.equal(cut(title, 20), '"…" (49 characters, a link follows)');
});

test("a word that may be a host is cut in a name that starts with it, and never in a text", () => {
  const host = `login.example.com${ON} please sign in again`;
  assert.equal(cut(host, 20), '"…" (56 characters)');
  assert.equal(quoted("quarterly.report.final.pdf", 14), '"quarterly.r…"');
});

test("what only looks a little like an address is cut as any other text", () => {
  assert.equal(
    quoted("Release-notes-for-version-2.4.1-final", 20),
    '"Release-notes-for…"'
  );
  assert.equal(quoted("It costs 1234567.50 francs", 18), '"It costs 123456…"');
  assert.equal(
    quoted("The roof of the barn. Then the door", 25),
    '"The roof of the barn. …"'
  );
});

test("a text without an end to its words is read once, however long it is", () => {
  const long = "a".repeat(2_000_000);
  assert.equal(cut(long, 20), `"${"a".repeat(17)}…" (2000000 characters)`);
  for (const open of ["[", "<", "(", "[a|", "[a](", "a.", "@"]) {
    assert.match(cut(open.repeat(400_000), 20), /…" \(\d+ characters\)$/u);
  }
  assert.match(cut("<https://".repeat(40_000), 20), / links follow\)$/u);
});

/** Every letter by its number, six characters each. */
const byNumber: Whole = (words) =>
  `"${words.replaceAll(/\p{L}/gu, (letter) => `\\u${(letter.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`)}"`;
test("a text is as long as its worker writes it out, and what fits is what that gives", () => {
  assert.equal(startOfText("roof", 26, byNumber), undefined);
  assert.equal(startOfText("roof", 25, byNumber), "roo");
  assert.equal(startOfText("roof", 6, whole), undefined);
});

test("a host and a mail address without a scheme are not counted as links", () => {
  assert.equal(
    linksFollow(`login.example.com${ON} or ada@example.com`),
    undefined
  );
  assert.equal(linksFollow(`${HOST} or ada@example.com`), "a link follows");
});
