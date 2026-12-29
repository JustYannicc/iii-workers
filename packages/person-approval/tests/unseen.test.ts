// What nobody sees in a value of a line, over every character there is: made from Unicode's own properties,
// so that none is forgotten when a list is written by hand.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { defineFunction, implement } from "iii-effect";
import { test } from "vitest";

import { describeContract, implementDescription } from "../src/index.ts";
import {
  address,
  approvalLine,
  bare,
  cut,
  cutList,
  cutName,
  cutNameSized,
  cutSized,
  exact,
  exactList,
  firstShown,
  idAsShown,
  line,
  plainId,
  quotedName,
  quotedText,
  shown,
  unseenInJson,
  unseenInText,
} from "../src/line.ts";
import type { Said } from "../src/line.ts";
import { lineSaid, sameToThePerson } from "../src/testing.ts";

const LAST = 0x10_ff_ff;
const everyOne = (rule: RegExp) => {
  const found: string[] = [];
  for (let code = 0; code <= LAST; code += 1) {
    const one = String.fromCodePoint(code);
    if (rule.test(one)) {
      found.push(one);
    }
  }
  return found;
};

/** Drawn as nothing, turning what follows, or ending the line. */
const HIDDEN = everyOne(
  /[\p{Cc}\p{Cf}\p{Bidi_Control}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\u2800]/u
);
/** The blanks that look like the plain one. */
const BLANK = everyOne(/(?! )\p{Zs}/u);

const byNumber = (one: string) => {
  const code = (one.codePointAt(0) ?? 0).toString(16);
  return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, "0")}`;
};
/** As a line has it: by its number, or as JSON writes a line end or a tab. */
const written = (one: string) =>
  /[\b\t\n\f\r]/u.test(one) ? JSON.stringify(one).slice(1, -1) : byNumber(one);

const told = (piece: Said) => shown(line`${piece}`) ?? "";
const listed = (words: string) => told(cutList([words]));
const asAccount = (words: string) =>
  told(approvalLine(line`Go`, { account: words })).replace(
    "Go. As account ",
    ""
  );

const NAMES = {
  account: asAccount,
  bare: (words: string) => told(bare(words)),
  cutList: listed,
  cutName: (words: string) => told(cutName(words)),
  cutNameSized: (words: string) => told(cutNameSized(words)),
  exact: (words: string) => told(exact(words)),
  exactList: (words: string) => told(exactList([words])),
  idAsShown,
  plainId: (words: string) => told(plainId(words)),
  quotedName,
  unseenInJson: (words: string) => unseenInJson(JSON.stringify(words)),
};
const TEXTS = {
  cut: (words: string) => told(cut(words)),
  cutSized: (words: string) => told(cutSized(words)),
  quotedText,
  unseenInText: (words: string) => unseenInText(JSON.stringify(words)),
};

/** What of these does not come out by its number between two letters. */
const wrong = (
  says: (words: string) => string,
  characters: readonly string[]
) => characters.filter((one) => says(`a${one}b`) !== `"a${written(one)}b"`);

test("the characters are all there", () => {
  const all = new Set([...HIDDEN, ...BLANK]);
  for (const one of [
    "\u0085",
    "\u00A0",
    "\u00AD",
    "\u034F",
    "\u115F",
    "\u1160",
    "\u180B",
    "\u200D",
    "\u2028",
    "\u202E",
    "\u2800",
    "\u3164",
    "\uFE0F",
    "\uFFA0",
    "\u{E0041}",
  ]) {
    assert.ok(all.has(one), byNumber(one));
  }
});

test.each(Object.entries(NAMES))(
  "in a name each stands by its number: %s",
  (_way, says) => {
    assert.deepEqual(wrong(says, [...HIDDEN, ...BLANK]), []);
  }
);

test.each(Object.entries(TEXTS))(
  "in a text each stands by its number, and another blank stays: %s",
  (_way, says) => {
    assert.deepEqual(wrong(says, HIDDEN), []);
    assert.equal(says("a\u00A0b"), '"a\u00A0b"');
  }
);

test("an emoji stays whole in a text, and in a name what joins or colours it is written out", () => {
  for (const [emoji, asName] of [
    ["\u2764\uFE0F", String.raw`❤\ufe0f`],
    ["\u{1F469}\u200D\u{1F4BB}", String.raw`👩\u200d💻`],
    ["\u{1F3F3}\uFE0F\u200D\u{1F308}", String.raw`🏳\ufe0f\u200d🌈`],
    ["\u{1F44D}\u{1F3FD}", "\u{1F44D}\u{1F3FD}"],
  ] as const) {
    assert.equal(quotedText(emoji), `"${emoji}"`);
    assert.equal(quotedName(emoji), `"${asName}"`);
  }
});

/** The black flag with letters nobody sees behind it, and the sign that ends them. */
const flagOf = (letters: string, end = "\u{E007F}") =>
  `\u{1F3F4}${letters.replaceAll(/./gu, (letter) => String.fromCodePoint(0xe_00_00 + (letter.codePointAt(0) ?? 0)))}${end}`;

test("the flags of England, Scotland and Wales stand in a name with their letters in one", () => {
  for (const letters of ["gbeng", "gbsct", "gbwls"]) {
    const flag = flagOf(letters);
    assert.equal(quotedName(flag), `"\u{1F3F4}\\u{${letters}}"`);
    // The same letters typed behind the flag read differently.
    assert.equal(
      quotedName(`\u{1F3F4}\\u{${letters}}`),
      `"\u{1F3F4}\\\\u{${letters}}"`
    );
    // Without the flag, or without their end, each letter has its number.
    for (const other of [flag.slice(2), flagOf(letters, "")]) {
      assert.ok(quotedName(other).includes(String.raw`\u{e0067}`), other);
    }
  }
  // Letters that are a number too, and a flag Unicode does not recommend.
  for (const letters of ["e0041", "usca", "gbengx"]) {
    const said = quotedName(flagOf(letters));
    assert.equal(
      said.match(/\\u\{e00[\da-f]{2}\}/gu)?.length,
      letters.length + 1
    );
  }
});

test("a name of many such flags is never shown as whole when it is not", () => {
  const flag = flagOf("gbeng");
  const asShown = quotedName(flag).slice(1, -1);
  for (let many = 1; many <= 60; many += 1) {
    const name = `${flag.repeat(many)}z`;
    const whole = `"${asShown.repeat(many)}z"`;
    assert.equal(told(exact(name)), whole.length <= 256 ? whole : "");
    for (const said of [told(cutName(name)), told(cutList([name]))]) {
      assert.ok(said === whole || said.endsWith(`${asShown}…"`), said);
    }
  }
});

test("half a character is written out, in a name and in a text", () => {
  for (const says of [...Object.values(NAMES), ...Object.values(TEXTS)]) {
    assert.equal(says("a\uD83Db"), String.raw`"a\ud83db"`);
    assert.equal(says("a\uDC69"), String.raw`"a\udc69"`);
  }
});

test("an address has each by its number", () => {
  const said = told(address("ada@exa\u3164mple.com"));
  assert.equal(
    said,
    String.raw`"ada@exa\u3164mple.com" (READS AS "example.com")`
  );
});

test("a name that is cut is measured as it is shown", () => {
  const long = told(cutList(["a\u200D".repeat(400)]));
  assert.ok(long.length <= 256);
  assert.match(long, /^"(?:a\\u200d)+a?…"$/u);
});

const deletes = (most: number) =>
  `Delete 1\u202E2 ${"x".repeat(most)}\u3164 for good`;

test("a line that a worker puts together itself holds none either, and is measured with their numbers", () => {
  const said = firstShown([{ lengths: [235, 200], says: deletes }]);
  assert.equal(
    said,
    String.raw`Delete 1\u202e2 ${"x".repeat(200)}\u3164 for good`
  );
});

const Paint = Schema.Struct({ name: Schema.String });
const paint = defineFunction({
  description: "Paints something.",
  id: "shop::paint",
  input: Paint,
  output: Schema.Struct({}),
  readOnly: true,
});

test("whatever a worker answers for a call, nothing in the line it is asked with stays unseen", () => {
  const describe = implementDescription(
    describeContract(paint),
    ({ name }) => `Paint ${name}`
  );
  assert.deepEqual(
    HIDDEN.filter(
      (one) =>
        lineSaid(describe, { name: `a${one}b` }) !== `Paint a${byNumber(one)}b`
    ),
    []
  );
});

test("a line that lets two names read the same is found", async () => {
  const describe = implement(
    describeContract(paint),
    ({ arguments: { name } }) =>
      Effect.succeed({ summary: `Paint ${JSON.stringify(name)}` })
  );
  assert.deepEqual(
    await sameToThePerson((name) => lineSaid(describe, { name })),
    ["U+200D", "U+202E", "U+2800", "U+3164", "U+FE0F"]
  );
  assert.deepEqual(
    await sameToThePerson((name) => `Paint ${quotedName(name)}`),
    []
  );
  // One that is too long to be shown is no better.
  const tooLong = await sameToThePerson((name) => quotedName(name).padEnd(257));
  assert.equal(tooLong.length, 5);
});

test("a title may be cut, never inside a number, and a text says how long it is", () => {
  for (let before = 0; before < 8; before += 1) {
    const title = `${"x".repeat(before)}${"\u3164".repeat(90)}`;
    const said = told(cutName(title));
    assert.match(said, /^"x*(?:\\u3164)+…"$/u);
  }
  assert.match(
    told(cutNameSized("\u3164".repeat(90))),
    /^"(?:\\u3164)+…" \(90 characters\)$/u
  );
});

test("an id is bare as services write one, and in quotes otherwise", () => {
  assert.equal(idAsShown("PROJ-1"), "PROJ-1");
  assert.equal(idAsShown("a, b"), '"a, b"');
});

/** Ordinary words, each with a joiner inside a word of its script: Persian, Sinhala, Hindi, Malayalam. */
const JOINED = [
  "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645",
  "\u0DC1\u0DCA\u200D\u0DBB\u0DD3",
  "\u0915\u094D\u200D\u0937",
  "\u0D28\u0D4D\u200C\u0D28",
];

test("in a text a joiner stays inside a word of a script that is written with it, and in a name it does not", () => {
  for (const word of JOINED) {
    assert.equal(quotedText(`(${word}) ${word}!`), `"(${word}) ${word}!"`);
    assert.match(quotedName(word), /\\u200[cd]/u);
    const [before = "", after = ""] = word.split(/[\u200C\u200D]/u);
    for (const [other, seen] of [
      [
        `${before}\u200C\u200C${after}`,
        String.raw`${before}\u200c\u200c${after}`,
      ],
      [`${before}\u200C ${after}`, String.raw`${before}\u200c ${after}`],
      [`\u200D${after}`, String.raw`\u200d${after}`],
      [`${before}\u200Ca`, String.raw`${before}\u200ca`],
      [`${before}\u200B${after}`, String.raw`${before}\u200b${after}`],
    ] as const) {
      assert.equal(quotedText(other), `"${seen}"`);
    }
  }
  // Two scripts, one on each side.
  assert.equal(quotedText("\u0645\u200C\u0915"), '"\u0645\\u200c\u0915"');
});

test("a keycap stays whole in a text, and what makes one stands by its number anywhere else", () => {
  assert.equal(
    quotedText("1\uFE0F\u20E3 #\uFE0F\u20E3"),
    '"1\uFE0F\u20E3 #\uFE0F\u20E3"'
  );
  assert.equal(
    quotedText("1\uFE0F a\uFE0F\u20E3"),
    '"1\\ufe0f a\\ufe0f\u20E3"'
  );
  assert.equal(quotedName("1\uFE0F\u20E3"), '"1\\ufe0f\u20E3"');
});

test("a name that is cut always has its first character, or the line has no room", () => {
  const family = "\u{1F469}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}";
  const first = quotedName(family).slice(1, -1);
  const name = `${family} ${"x".repeat(300)}`;
  assert.ok(told(cutName(name)).startsWith(`"${first} x`));
  // However little room there is beside something else, it is there or the line is none.
  const lines = Array.from({ length: 60 }, (_, at) =>
    told(line`${exact("y".repeat(190 + at))}: ${cutName(name)}`)
  );
  const there = lines.filter((said) => said !== "");
  assert.ok(there.every((said) => said.includes(`: "${first}`)));
  assert.ok(there.some((said) => said.endsWith(`"${first}…"`)));
  assert.equal(lines.at(-1), "");
});

test("of a first character that is longer than any emoji its start stands, and the line has room", () => {
  const accents = `a${"\u0301".repeat(400)}`;
  for (const [name, start] of [
    [accents, "a\u0301"],
    [`a${"\u3164".repeat(400)}`, String.raw`a\u3164`],
  ] as const) {
    const said = told(line`${exact("y".repeat(230))}: ${cutName(name)}`);
    assert.ok(said.includes(`: "${start}`) && said.endsWith('…"'), said);
  }
});
