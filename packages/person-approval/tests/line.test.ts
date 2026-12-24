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
  exact,
  exactList,
  line,
  moment,
  nothing,
  own,
} from "../src/line.ts";

const trip = line`Delete ${cut("Road trip")}`;

test("a short line says it all, with the account and the id", () => {
  assert.equal(
    approvalLine(trip, { account: "work", id: "p1" }),
    'Delete "Road trip". As account "work" (p1)'
  );
  assert.equal(
    approvalLine(trip, { account: undefined }),
    'Delete "Road trip". As default account'
  );
  assert.equal(approvalLine(trip), 'Delete "Road trip"');
});

test("words that may be cut are cut where it can be seen, and never push out what follows them", () => {
  const long = "Road trip ".repeat(60);
  const text =
    approvalLine(line`Move ${cut(long)} to ${cut(long)} for good`, {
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
    approvalLine(line`Send ${cut(long)} to ${exact(address)}`, {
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
    approvalLine(line`Delete ${exactList(many.slice(0, 2))}`),
    'Delete "picture-0.png", "picture-1.png"'
  );
  assert.equal(approvalLine(line`Delete ${exactList(many)}`), undefined);
  assert.equal(approvalLine(trip, { account: "a".repeat(300) }), undefined);
});

test("names that may be cut are listed while they fit, and the rest counted", () => {
  assert.equal(approvalLine(cutList(["a", "b"])), '"a", "b"');
  assert.match(
    approvalLine(
      cutList(Array.from({ length: 400 }, (_, at) => `name ${at}`))
    ) ?? "",
    /^"name 0", .* and \d+ more$/u
  );
});

test("a line's own words, counts and moments stand without quotes", () => {
  assert.equal(
    approvalLine(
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
});

/** Characters nobody sees, that turn a line round, that end it, or that could pass for its quotes. */
const UNSEEN = [
  "\u0085",
  "\u00AD",
  "\u061C",
  "\u200B",
  "\u200C",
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
  "\u2066",
  "\u2067",
  "\u2068",
  "\u2069",
  "\uFEFF",
  "\u0000",
  "\u001B",
  '"',
  "\n",
  "\r",
  "\t",
];

test.each([
  ["cut", cut],
  ["exact", exact],
] as const)(
  "what nobody sees, what turns a line round, a quote and a line end are shown as what they are: %s",
  (_name, says) => {
    for (const each of UNSEEN) {
      const text = approvalLine(line`Delete ${says(`a${each}b`)}`) ?? "";
      const [, shown = ""] = /^Delete "a(?<shown>.*)b"$/u.exec(text) ?? [];
      assert.match(shown, /^\\(?:u[\da-f]{4}|["nrt])$/u, JSON.stringify(each));
      // What is shown is the text itself, and nothing in it ends the quotes.
      assert.equal(JSON.parse(text.slice("Delete ".length)), `a${each}b`);
    }
  }
);

test("a text of nothing but such characters is cut to what fits", () => {
  for (const each of ["\u202E", '"', "\n", `a${"\u0301".repeat(499)}`]) {
    const text =
      approvalLine(line`Send ${cut(each.repeat(500))} to ${exact("ada")}`, {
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

test("a field the line leaves out is named, and so is one that no sample gives", async () => {
  const contract = send(sending.input);
  const check = { contract, crowd: { to: far }, lineOf, plain, samples };
  const left = { loudly: "nothing: it changes only the sound" };
  assert.deepEqual(await unshownFields({ ...check, held: left }), []);
  const missing = await unshownFields({ ...check, held: {} });
  assert.equal(missing.length, 1);
  assert.match(missing[0] ?? "", /no sample gives loudly/u);
  const silent = await unshownFields({
    ...check,
    held: {},
    samples: [...samples, { loudly: true }],
  });
  assert.equal(silent.length, 1);
  assert.match(silent[0] ?? "", /"loudly":true\} reads as another call/u);
});

test("a contract that takes a call whose line cannot be shown whole is named", async () => {
  const problems = await unshownFields({
    contract: send(Send),
    crowd: { to: far },
    held: { address: "the crowd", loudly: "nothing", to: "the crowd" },
    lineOf,
    plain,
    samples: [samples[0]],
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /its contract takes it\. Fix: .*asked/u);
});
