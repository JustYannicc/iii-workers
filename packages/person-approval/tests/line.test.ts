// The line a person approves fits what the gate shows, whatever the words in it: words that may be
// cut are shortened alike, and what is never cut stays whole, or the call is refused.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { test } from "vitest";

import { unshownFields } from "../src/line-fields.ts";
import {
  approvalLine,
  asked,
  count,
  cut,
  cutList,
  cutSized,
  exact,
  exactList,
  joined,
  line,
  moment,
  nothing,
  own,
  shown,
} from "../src/line.ts";
import type { ActsFor, Said } from "../src/line.ts";

/** What the person reads of a call; undefined when it cannot be shown whole. */
const told = (what: Said, actsFor?: ActsFor) =>
  shown(approvalLine(what, actsFor));

const trip = line`Delete ${cut("Road trip")}`;

test("a short line says it all, with the account and the id", () => {
  assert.equal(
    told(trip, { account: "work", id: "p1" }),
    'Delete "Road trip". As account "work" (p1)'
  );
  assert.equal(
    told(trip, { account: undefined }),
    'Delete "Road trip". As default account'
  );
  assert.equal(told(trip), 'Delete "Road trip"');
});

test("words that may be cut are cut where it can be seen, and never push out what follows them", () => {
  const long = "Road trip ".repeat(60);
  const text =
    told(line`Move ${cut(long)} to ${cut(long)} for good`, {
      account: "a".repeat(32),
      id: "1".repeat(200),
    }) ?? "";
  assert.ok(text.length <= 256, `${text.length}: ${text}`);
  assert.match(
    text,
    /^Move "Road trip.*…" to "Road trip.*…" for good\. As account "a{32}"$/u
  );
});

test("what is never cut is whole beside a long text, and two that differ at their end differ there", () => {
  const long = "Road trip ".repeat(60);
  const lineFor = (address: string) =>
    told(line`Send ${cut(long)} to ${exact(address)}`, {
      account: "work",
    });
  const [one, other] = ["shop.example.com", "shop.example.org"].map(
    (host) => `first.last+${"tag.".repeat(14)}of@${host}`
  );
  assert.ok(one !== undefined && other !== undefined && one.length > 60);
  assert.ok((lineFor(one) ?? "").includes(`"${one}"`));
  assert.notEqual(lineFor(one), lineFor(other));
});

test("what is never cut and does not fit has no line, an account among it", () => {
  const many = Array.from({ length: 40 }, (_, at) => `picture-${at}.png`);
  assert.equal(
    told(line`Delete ${exactList(many.slice(0, 2))}`),
    'Delete "picture-0.png", "picture-1.png"'
  );
  assert.equal(told(line`Delete ${exactList(many)}`), undefined);
  assert.equal(told(trip, { account: "a".repeat(300) }), undefined);
});

test("a text that is cut says how long it is, and one that is not does not", () => {
  assert.equal(told(cutSized("See you at lunch")), '"See you at lunch"');
  const long = "See you at lunch 👋 ".repeat(100);
  const text = told(line`Send ${cutSized(long)}`) ?? "";
  assert.match(text, /^Send "See you.*…" \(1,900 characters\)$/u);
  // Its own characters are escaped, so it is cut sooner; it says so then.
  assert.match(
    told(line`Send ${cutSized('"'.repeat(100))}`) ?? "",
    /…" \(100 characters\)$/u
  );
});

test("a line over a thousand things is written at once", () => {
  const names = Array.from({ length: 1000 }, (_, at) => `picture-${at}.png`);
  const write = () => {
    const started = performance.now();
    assert.equal(told(line`Delete ${exactList(names)}`), undefined);
    assert.match(told(line`Delete ${cutList(names)}`) ?? "", /and \d+ more$/u);
    assert.equal(told(exact("a".repeat(1_000_000))), undefined);
    return performance.now() - started;
  };
  // The quickest of a few, since the machine may be busy with something else.
  const quickest = Math.min(...Array.from({ length: 5 }, write));
  assert.ok(quickest < 50, `${quickest} ms`);
});

test("an empty list says that there is none", () => {
  for (const none of [exactList([]), cutList([]), joined([])]) {
    assert.equal(told(line`Delete ${none}`), "Delete none");
  }
});

test("an id cannot pass for the line's own words", () => {
  assert.equal(
    told(trip, { account: "work", id: 'p1). As account "private"' }),
    'Delete "Road trip". As account "work" ("p1). As account \\"private\\"")'
  );
  assert.equal(
    told(trip, { account: "work", id: 12 }),
    'Delete "Road trip". As account "work" (12)'
  );
  assert.match(
    told(trip, { account: "work", id: "a\u202Eb" }) ?? "",
    /\("a\\u202eb"\)$/u
  );
});

test("a moment is said only when the text says one", () => {
  for (const [given, utc] of [
    ["2026-12-12T10:15:00Z", "2026-12-12 10:15 UTC"],
    ["2026-12-12T10:15Z", "2026-12-12 10:15 UTC"],
    ["2026-12-12T10:15:01Z", "2026-12-12 10:15:01 UTC"],
    ["2026-12-12T10:15:59.250+01:00", "2026-12-12 09:15:59.25 UTC"],
    ["2026-12-12T10:15:00.000-03:30", "2026-12-12 13:45 UTC"],
    ["2027-01-01T00:30:00+01:00", "2026-12-31 23:30 UTC"],
    ["2028-02-29T10:00:00Z", "2028-02-29 10:00 UTC"],
  ] as const) {
    assert.equal(told(moment(given)), utc);
  }
  for (const given of [
    "2026-12-12T10:15:00",
    "2026-12-12",
    "2026-02-31T10:00:00Z",
    "2027-02-29T10:00:00Z",
    "2026-12-12T24:00:00Z",
    "2026-12-12T10:60:00Z",
    "2026-12-12T10:15:60Z",
    "2026-12-12T10:15:00+25:00",
    "2026-12-12 10:15:00Z",
    "0000-01-01T00:30:00+01:00",
    "9999-12-31T23:30:00-01:00",
    "1",
    "call 5",
    "tomorrow",
    "",
  ]) {
    assert.equal(told(moment(given)), `"${given}"`);
  }
});

test("a plural that is no plain s is given", () => {
  assert.equal(told(count(3, "entry", "entries")), "3 entries");
  assert.equal(told(count(1, "entry", "entries")), "1 entry");
  assert.equal(told(count(0, "day", "days")), "0 days");
  // @ts-expect-error -- it would read "3 entrys".
  assert.notEqual(count(3, "entry"), undefined);
  // @ts-expect-error -- nor "2 boxs".
  assert.notEqual(count(2, "box"), undefined);
});

test("names that may be cut are listed while they fit, and the rest counted", () => {
  assert.equal(told(cutList(["a", "b"])), '"a", "b"');
  assert.match(
    told(cutList(Array.from({ length: 400 }, (_, at) => `name ${at}`))) ?? "",
    /^"name 0", .* and \d+ more$/u
  );
});

test("a line's own words, counts and moments stand without quotes", () => {
  assert.equal(
    told(
      line`${count(1, "note")}, ${count(3, "card")}${nothing}, ${own("private")}, ${moment("2026-12-12T10:15:00+14:00")}`
    ),
    "1 note, 3 cards, private, 2026-12-11 20:15 UTC"
  );
});

test("only words written in the source go in without a choice", () => {
  const given = ["any", "text"].join(" ");
  // @ts-expect-error -- a caller's words need cut or exact.
  assert.notEqual(line`Delete ${given}`, undefined);
  // @ts-expect-error -- and they are not the worker's own.
  assert.notEqual(own(given), undefined);
  // @ts-expect-error -- nor what is counted.
  assert.notEqual(count(2, given), undefined);
  // @ts-expect-error -- a template with a caller's words in it is not the worker's own either.
  assert.notEqual(own(`Delete ${given}`), undefined);
  // @ts-expect-error -- nor one counted.
  assert.notEqual(count(2, `card of ${given}`), undefined);
  // @ts-expect-error -- nor beside words that are.
  assert.notEqual(own(given === "" ? "none" : `for ${given}`), undefined);
});

/** Characters nobody sees, that turn a line round, that end it, or that could pass for its quotes. */
const UNSEEN = [
  "\u007F",
  "\u0080",
  "\u0085",
  "\u009F",
  "\u00AD",
  "\u034F",
  "\u061C",
  "\u115F",
  "\u1160",
  "\u17B4",
  "\u180B",
  "\u180E",
  "\u200B",
  "\u200C",
  "\u200D",
  "\u200E",
  "\u200F",
  "\u2028",
  "\u2029",
  "\u202A",
  "\u202B",
  "\u202C",
  "\u202D",
  "\u202E",
  "\u2060",
  "\u2061",
  "\u2064",
  "\u2065",
  "\u2066",
  "\u2067",
  "\u2068",
  "\u2069",
  "\u206A",
  "\u206F",
  "\u3164",
  "\uFE00",
  "\uFE0F",
  "\uFEFF",
  "\uFFA0",
  "\uFFF9",
  "\uFFFB",
  "\u0000",
  "\u001B",
  "\u{1BCA0}",
  "\u{1D173}",
  "\u{E0001}",
  "\u{E0041}",
  "\u{E007F}",
  "\u{E0100}",
  '"',
  "\n",
  "\r",
  "\t",
];

test.each([
  ["cut", cut],
  ["cutSized", cutSized],
  ["exact", exact],
] as const)(
  "what nobody sees, what turns a line round, a quote and a line end are shown as what they are: %s",
  (_name, says) => {
    for (const each of UNSEEN) {
      const text = told(line`Delete ${says(`a${each}b`)}`) ?? "";
      const [, seen = ""] = /^Delete "a(?<seen>.*)b"$/u.exec(text) ?? [];
      const code = (each.codePointAt(0) ?? 0).toString(16);
      const as = [`\\u${code.padStart(4, "0")}`, `\\u{${code}}`];
      assert.ok(
        as.includes(seen) || /^\\["nrt]$/u.test(seen),
        JSON.stringify([code, text])
      );
    }
  }
);

test("two addresses that look the same do not read the same", () => {
  const plain = told(exact("paypal@example.com"));
  for (const hidden of ["\u{E0041}", "\u3164", "\u2061", "\u200D", "\uFE0F"]) {
    assert.notEqual(told(exact(`pay${hidden}pal@example.com`)), plain);
    assert.match(
      told(exact(`pay${hidden}pal@example.com`)) ?? "",
      /^"pay\\u\{?[\da-f]{4,5}\}?pal@example\.com"$/u
    );
  }
});

test("an emoji stays one, and what it is made of is shown anywhere else", () => {
  for (const emoji of ["❤️", "👩‍💻", "👨‍👩‍👧‍👦", "🏳️‍🌈", "👍🏽", "👩🏽‍🚀"]) {
    assert.equal(told(exact(`a ${emoji} b`)), `"a ${emoji} b"`);
  }
  // A joiner that joins nothing, and a selector after a letter.
  assert.equal(told(exact("👩\u200D")), '"👩\\u200d"');
  assert.equal(told(exact("👩\u200Db")), '"👩\\u200db"');
  assert.equal(told(exact("b\uFE0F\u200D👩")), '"b\\ufe0f\\u200d👩"');
});

test("a text of nothing but such characters is cut to what fits", () => {
  for (const each of ["\u202E", '"', "\n", `a${"\u0301".repeat(499)}`]) {
    const text =
      told(line`Send ${cut(each.repeat(500))} to ${exact("ada")}`, {
        account: "work",
      }) ?? "";
    assert.ok(text.length <= 256, String(text.length));
    assert.match(text, /^Send ".*…" to "ada"\. As account "work"$/u);
    assert.doesNotMatch(text, /[\p{Cc}\u202E]/u);
  }
});

const Send = Schema.Struct({
  loudly: Schema.optionalKey(Schema.Boolean),
  text: Schema.String,
  to: Schema.Struct({ address: Schema.String }),
});
const sendLine = ({ text, to }: typeof Send.Type) =>
  approvalLine(line`Send ${cut(text)} to ${exact(to.address)}`);
const send = (input: Schema.Codec<typeof Send.Type, unknown>) =>
  defineFunction({
    description: "Sends a text.",
    id: "shop::send",
    input,
    output: Schema.Struct({}),
    readOnly: true,
  });
const plain = { text: "hi", to: { address: "a@example.com" } };
const samples = [{ text: "ho" }, { to: { address: "b@example.com" } }] as const;
const far = { address: `${"a".repeat(240)}@example.com` };
const sending = asked(Send, sendLine);
const lineOf = async (input: typeof Send.Type) =>
  await Promise.resolve(sending.line(input));

test("a field the line leaves out is named, and so is one that no call shows alone", async () => {
  const contract = send(sending.input);
  const check = { contract, crowd: { to: far }, lineOf, plain, samples };
  const left = { loudly: "nothing: it changes only the sound" };
  assert.deepEqual(await unshownFields({ ...check, held: left }), []);
  const missing = await unshownFields({ ...check, held: {} });
  assert.equal(missing.length, 1);
  assert.match(missing[0] ?? "", /differ in loudly alone/u);
  const silent = await unshownFields({
    ...check,
    held: {},
    samples: [...samples, { loudly: true }],
  });
  assert.equal(silent.length, 2);
  assert.match(silent[1] ?? "", /"loudly":true\} reads as another call/u);
  // A second change beside it does not hide what the line leaves out.
  const both = await unshownFields({
    ...check,
    held: {},
    samples: [...samples, { loudly: true, text: "hey" }],
  });
  assert.equal(both.length, 1);
  assert.match(both[0] ?? "", /differ in loudly alone/u);
  const [typo] = await unshownFields({
    ...check,
    held: { ...left, louder: "typo" },
  });
  assert.match(typo ?? "", /held names no field louder/u);
});

const Party = Schema.Struct({
  guests: Schema.Array(
    Schema.Struct({
      email: Schema.String,
      name: Schema.optionalKey(Schema.String),
    })
  ),
  name: Schema.String,
});

test("a field of the same name elsewhere does not count for it", async () => {
  const party = asked(Party, ({ guests, name }) =>
    approvalLine(
      line`Invite ${exactList(guests.map(({ email }) => email))} to ${cut(name)}`
    )
  );
  const ada = { email: "ada@example.com" };
  const problems = await unshownFields({
    contract: defineFunction({
      description: "Invites people.",
      id: "shop::party",
      input: party.input,
      output: Schema.Struct({}),
      readOnly: true,
    }),
    crowd: { name: "Road trip ".repeat(60) },
    held: {},
    lineOf: async (input) => await Promise.resolve(party.line(input)),
    plain: { guests: [ada], name: "Lunch" },
    samples: [
      { name: "Dinner" },
      { guests: [{ email: "bob@example.com" }] },
      { guests: [{ ...ada, name: "Ada" }, ada] },
    ],
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /differ in guests\[\]\.name alone/u);
});

test("a contract that takes a call whose line cannot be shown whole is named", async () => {
  const problems = await unshownFields({
    contract: send(Send),
    crowd: { to: far },
    held: { loudly: "nothing", to: "the crowd" },
    lineOf,
    plain,
    samples: [samples[0]],
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /its contract takes it\. Fix: .*asked/u);
});
