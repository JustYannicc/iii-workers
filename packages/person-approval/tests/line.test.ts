// The line a person approves fits what the gate shows, whatever the words in it: words that may be
// cut are shortened alike, and what is never cut stays whole, or the call is refused.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { test } from "vitest";

import { unshownFields } from "../src/line-fields.ts";
import type { LineFields } from "../src/line-fields.ts";
import {
  address as addressSaid,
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
  linksNamed,
  moment,
  nothing,
  own,
  shown,
  takesOnly,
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

test("a text is never cut inside the host of a link in it", () => {
  const link = "https://google.com.example.net/session/new";
  for (const says of [cut, cutSized, (words: string) => cutList([words])]) {
    // Wherever the cut falls, the host is whole or not there.
    const lines = Array.from({ length: 130 }, (_, at) => {
      const text = `${"x".repeat(at)} ${link} ${"Road trip ".repeat(60)}`;
      return told(line`Send ${says(text)}`) ?? "";
    });
    for (const text of lines) {
      assert.ok(
        !text.includes("://") ||
          text.includes("https://google.com.example.net"),
        text
      );
      assert.match(text, /^Send ".*…"/u);
    }
    assert.ok(lines.some((text) => text.includes("://")));
    assert.ok(lines.some((text) => !text.includes("://")));
  }
});

const OTHER_HOST = "login.example.com.other.example.org";
test("a text is never cut inside a host without a scheme, or a mail address", () => {
  for (const place of [OTHER_HOST, `ada@${OTHER_HOST}`]) {
    for (const says of [cut, cutSized, (words: string) => cutList([words])]) {
      for (let at = 0; at < 130; at += 1) {
        const words = `Road trip ${"x".repeat(at)} ${place} ${"and more ".repeat(60)}`;
        const text = told(line`Send ${says(words)}`) ?? "";
        assert.match(text, /^Send "Road trip .*…"/u);
        assert.ok(!/login|ada/u.test(text) || text.includes(place), text);
      }
    }
  }
});

const NOTES = `The notes are here: https://${OTHER_HOST}/notes ${"and more ".repeat(60)}`;
/** A line that leaves its text so many characters. */
const leaving = (room: number, says: typeof cut) =>
  told(line`Send ${says(NOTES)} to ${exact("x".repeat(256 - 14 - room))}`)
    ?.replace("Send ", "")
    .replace(/ to "x+"$/u, "");
test("a text that is cut says that links follow, and that goes before a call is refused, after all else", () => {
  assert.equal(leaving(60, cut), '"The notes are here:…" (a link follows)');
  assert.equal(
    leaving(60, cutSized),
    '"The notes are here:…" (610 characters, a link follows)'
  );
  // One that shows the link says nothing of it.
  assert.match(leaving(130, cut) ?? "", /org\/notes and.*…"$/u);
  assert.equal(leaving(30, cut), '"The notes are…" (a link follows)');
  assert.equal(leaving(20, cut), '"The notes are here:…"');
  assert.equal(leaving(30, cutSized), '"The notes are…" (610 characters)');
  assert.equal(leaving(6, cut), undefined);
});

test("that links follow goes only after an address has taken less room", () => {
  // check-public: allow-next-line example.com with an umlaut, nobody's address
  const to = addressSaid("bo@xn--exmple-cua.com");
  const says = (more: number) =>
    told(line`Send ${cut(NOTES)} to ${to}${exact("x".repeat(more))}`) ?? "";
  const lines = Array.from({ length: 170 }, (_, at) => says(at + 80));
  for (const text of lines) {
    assert.ok(
      !/READS AS|with \u00E4/u.test(text) ||
        /org\/notes|a link follows/u.test(text),
      text
    );
  }
  assert.ok(lines.some((text) => /\(a link follows\) to "bo@ex/u.test(text)));
  assert.ok(lines.some((text) => /…" to "bo@ex/u.test(text)));
});

test("a line that names the links itself does not say that they follow", () => {
  const long = exact("x".repeat(180));
  assert.equal(
    told(
      line`Send ${linksNamed(line`the text ${cutSized(NOTES)}`)} to ${long}`
    )?.replace(/ to "x+"$/u, ""),
    'Send the text "The notes are here:…" (610 characters)'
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
  // One that is undefined leaves its field out, as the call itself would.
  const quiet = await unshownFields({
    ...check,
    held: left,
    plain: { ...plain, loudly: true },
    samples: [...samples, { loudly: undefined, text: "hey" }],
  });
  assert.deepEqual(quiet, []);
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

interface Wanted {
  readonly and?: readonly Wanted[];
  readonly hidden?: string;
  readonly text: string;
}
const Condition: Schema.Codec<Wanted> = Schema.Struct({
  and: Schema.optionalKey(
    Schema.Array(Schema.suspend((): Schema.Codec<Wanted> => Condition))
  ),
  hidden: Schema.optionalKey(Schema.String),
  text: Schema.String,
}).annotate({ identifier: "Condition" });

/** What `unshownFields` says of a function whose line is made so. */
const problemsOf = async <I extends object>(
  struct: Schema.Codec<I, unknown>,
  lineOfCall: (input: I) => Said,
  calls: Pick<LineFields<I, object, never>, "plain" | "samples"> &
    Partial<LineFields<I, object, never>>
) => {
  const { input, line: written } = asked(struct, lineOfCall);
  return await unshownFields({
    contract: defineFunction({
      description: "Does it.",
      id: "shop::do",
      input,
      output: Schema.Struct({}),
      readOnly: true,
    }),
    crowd: {},
    held: {},
    lineOf: async (call) => await Promise.resolve(written(call)),
    ...calls,
  });
};
const alone = (path: string) =>
  `shop::do: no two calls that differ in ${path} alone read differently, and nothing holds it`;

const searchFor =
  (all: (condition: Wanted) => readonly string[]) => (condition: Wanted) =>
    line`Search for ${exactList(all(condition))}`;

test("a schema that contains itself is gone into, a second time where it stands in itself", async () => {
  const words = ({ and = [], text }: Wanted): readonly string[] => [
    text,
    ...and.flatMap(words),
  ];
  const calls = {
    plain: { and: [{ hidden: "x", text: "b" }], hidden: "x", text: "a" },
    samples: [
      { text: "c" },
      { hidden: "y" },
      { and: [{ hidden: "x", text: "d" }] },
      { and: [{ hidden: "y", text: "b" }] },
    ],
  };
  const problems = await problemsOf(Condition, searchFor(words), calls);
  assert.deepEqual(
    problems.filter((one) => one.includes("alone")),
    [alone("and[].hidden"), alone("hidden")]
  );
  // A line that shows only the first of them leaves out what stands inside.
  const first = await problemsOf(
    Condition,
    searchFor(({ text }) => [text]),
    { held: { "and[].hidden": "-", hidden: "-" }, ...calls }
  );
  assert.ok(first.includes(alone("and[].text")), first.join("\n"));
});

const painted = (label: string, color: string, hidden: string) => ({
  labels: { [label]: { color, hidden } },
});

test("a record is gone into: what every one of its entries has is a field, and so is its name", async () => {
  const Labels = Schema.Struct({
    labels: Schema.Record(
      Schema.String,
      Schema.Struct({ color: Schema.String, hidden: Schema.String })
    ),
  });
  const colors = ({ labels }: typeof Labels.Type) =>
    line`Paint ${exactList(Object.values(labels).map(({ color }) => color))}`;
  const calls = {
    plain: painted("urgent", "red", "x"),
    samples: [
      painted("urgent", "blue", "x"),
      painted("urgent", "green", "y"),
      painted("later", "red", "x"),
    ],
  };
  const unnamed = await problemsOf(Labels, colors, calls);
  assert.deepEqual(
    unnamed.filter((one) => one.includes("alone")),
    [alone("labels.*.hidden"), alone("labels.(name)")]
  );
  // Names alone leave the colors out, though a call with another name can have another color too.
  const names = await problemsOf(
    Labels,
    ({ labels }) => line`Paint ${exactList(Object.keys(labels))}`,
    {
      held: { "labels.*.hidden": "nothing: only the person sees it" },
      plain: painted("urgent", "red", "x"),
      samples: [painted("later", "blue", "x"), painted("new", "red", "x")],
    }
  );
  assert.deepEqual(names, [alone("labels.*.color")]);
  const whole = ({ labels }: typeof Labels.Type) =>
    line`Paint ${exactList(Object.entries(labels).map(([name, { color }]) => `${name} ${color}`))}`;
  assert.deepEqual(await problemsOf(Labels, whole, calls), [
    alone("labels.*.hidden"),
  ]);
  assert.deepEqual(
    await problemsOf(Labels, whole, {
      ...calls,
      held: { "labels.*.hidden": "nothing: only the person sees it" },
    }),
    []
  );
  // Names a struct has stand for themselves beside a record's.
  const Mixed = Schema.StructWithRest(Schema.Struct({ name: Schema.String }), [
    Schema.Record(Schema.String, Schema.String),
  ]);
  assert.deepEqual(
    await problemsOf(Mixed, ({ name }) => line`Name it ${exact(name)}`, {
      plain: { name: "a" },
      samples: [{ name: "b" }],
    }),
    [alone("*"), alone("(name)")]
  );
});

test("a sample that is refused is said to be, and stops nothing", async () => {
  const sendable = asked(Send, sendLine, ({ text }) =>
    text === "" ? "it says nothing" : undefined
  );
  const problems = await unshownFields({
    contract: send(sendable.input),
    crowd: {},
    held: { loudly: "nothing" },
    lineOf: async (input) => await Promise.resolve(sendable.line(input)),
    plain,
    samples: [...samples, { text: "" }],
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /refused: it says nothing/u);
});

test("a contract whose input is not held to the line the person reads is named", async () => {
  const check = {
    crowd: { text: "hi ".repeat(100) },
    held: { loudly: "nothing: it changes only the sound" },
    lineOf,
    plain,
    samples,
  };
  const other = asked(Send, ({ text, to }) =>
    approvalLine(line`Send ${cut(text)} to ${exact(to.address)}`, {
      account: "work",
    })
  );
  const problemsWith = async (input: Parameters<typeof send>[0]) =>
    await unshownFields({ ...check, contract: send(input) });
  // The struct itself, the check of its fields alone, and the input of another line.
  const loose = [Send, takesOnly(Send), other.input];
  for (const problems of await Promise.all(loose.map(problemsWith))) {
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? "", /is not held to the line .*asked/u);
  }
  // One that is described, or checked for more, is the same input still.
  const same = [
    sending.input.annotate({ description: "A text to send." }),
    sending.input.check(Schema.makeFilter(({ text }) => text !== "")),
  ];
  assert.deepEqual(await Promise.all(same.map(problemsWith)), [[], []]);
});
