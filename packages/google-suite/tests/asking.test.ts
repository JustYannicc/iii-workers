// The contracts the Google workers' changes are made with: which mark each gets, and what refuses a
// call before anything is read.
import assert from "node:assert/strict";

import { Schema } from "effect";
import type { WireSchema } from "iii-effect/contract";
import {
  address,
  approvalLine,
  cut,
  exact,
  line as says,
  own,
  shown,
} from "person-approval/line";
import { test } from "vitest";

import { asking, change, IN_TRASH, refused } from "../src/asking.ts";
import {
  begins,
  between,
  clearest,
  inWords,
  knownBy,
  withWhom,
} from "../src/words.ts";

const parts = {
  description: "Does it.",
  error: Schema.Never,
  input: Schema.Struct({
    account: Schema.optionalKey(Schema.String),
    to: Schema.String,
  }),
  output: Schema.Struct({ done: Schema.Boolean }),
  title: "Do it",
};
const line = (input: typeof parts.input.Type) =>
  approvalLine(says`Tell ${exact(input.to)}`, { account: input.account });

type Given = Readonly<Record<string, Schema.Json>>;
const why = (
  schema: WireSchema<typeof parts.input.Type>,
  given: Given
): string | undefined => {
  const result = Schema.decodeUnknownResult(schema)(given);
  return result._tag === "Failure" ? result.failure.message : undefined;
};

test("each kind carries its mark, and those that ask or would ask their line", () => {
  const runs = change({ ...parts, id: "test::a::run" });
  assert.equal(runs.onBehalf, "nobody_else");
  assert.equal(runs.approvalDescribe, undefined);
  const trashes = change({ ...parts, id: "test::a::trash", keeps: IN_TRASH });
  assert.equal(trashes.keeps, IN_TRASH);
  const asks = asking({ ...parts, id: "test::a::ask", line });
  assert.equal(asks.contract.onBehalf, "sends");
  assert.equal(asks.contract.approvalDescribe, asks.describe.id);
  const waits = refused({
    ...parts,
    id: "test::a::wait",
    line,
    onBehalf: "administers",
    refuses: "Not built.",
  });
  assert.equal(waits.contract.onBehalf, "administers");
  assert.equal(waits.contract.refuses, "Not built.");
  assert.equal(waits.contract.approvalDescribe, waits.describe.id);
});

test("a field that is not taken is refused by its name, unless that could be a person's words", () => {
  const { input } = change({ ...parts, id: "test::a::run" });
  assert.equal(why(input, { _caller_worker_id: "w", to: "a" }), undefined);
  assert.match(
    why(input, { notify: true, to: "a" }) ?? "",
    /it takes no field notify/u
  );
  const words = why(input, { "tell Ada, please": true, to: "a" }) ?? "";
  assert.match(words, /it takes no field …/u);
  assert.doesNotMatch(words, /Ada/u);
});

test("a call the line cannot show whole is refused, and its line says so", () => {
  const { contract, describe } = asking({ ...parts, id: "test::a::ask", line });
  const crowd = { to: "a".repeat(300) };
  assert.match(why(contract.input, crowd) ?? "", /could not read all/u);
  assert.match(describe.line(crowd), /^This will be refused: /u);
  assert.equal(describe.line({ to: "Ada" }), 'Tell "Ada". As default account');
});

const told = (title: string) =>
  shown(
    inWords(
      (isAmple) =>
        says`Move ${cut(title)}${own(isAmple ? `: with all that is in it and all that was said about it, for everyone who has it now or had it before, for good, and nobody can bring it back from there after thirty days have gone by` : ", for good")}`,
      { account: undefined }
    )
  );

test("of two wordings the long one is read, unless it has no room or cuts a text too short", () => {
  assert.match(told("Plans") ?? "", /thirty days/u);
  assert.match(
    told("Garden plans for the year after next") ?? "",
    /, for good/u
  );
});

test("the clearest way to say it that fits is read, and pieces go together in order", () => {
  const long = says`${exact("x".repeat(300))}`;
  assert.equal(shown(clearest([long, says`short`, says`last`])), "short");
  assert.equal(shown(clearest([long])), undefined);
  assert.equal(shown(between([says`a`, says`b`], says` and `)), "a and b");
  assert.equal(shown(between([], says` and `)), "");
});

const filled = (length: number) =>
  says`${exact("x".repeat(length))} ${address("bo@ex\u00E4mple.com")}`;

test("a small note about an address stays where a shorter wording has room for it", () => {
  assert.match(
    shown(clearest([filled(230), filled(220)])) ?? "",
    /^"x{220}" .* \(with \u00E4\)$/u
  );
  // Where none has, the first is read without it.
  assert.match(
    shown(clearest([filled(230), filled(229)])) ?? "",
    /^"x{230}" "bo@ex\u00E4mple\.com"$/u
  );
  const either = (long: number, short: number) =>
    shown(
      inWords((isAmple) => filled(isAmple ? long : short), {
        account: undefined,
      })
    ) ?? "";
  assert.match(either(210, 200), /^"x{200}" .* \(with \u00E4\)\. As /u);
  assert.match(either(210, 209), /^"x{210}" "bo@ex\u00E4mple\.com"\. As /u);
});

test("whom a file is shared with is said as an address, and anyone as no address", () => {
  assert.equal(
    shown(withWhom({ email: "bo@ex\u0430mple.com" })),
    '"bo@ex\u0430mple.com" (CYRILLIC \u0430)'
  );
  assert.equal(shown(withWhom({ domain: "example.com" })), '"example.com"');
  assert.equal(shown(withWhom({})), "anyone with the link");
});

const deleting = (words: string, title: string) =>
  shown(knownBy(words, (text) => says`Delete ${text} in ${exact(title)}`));

test("a text that starts with a link is known by its address where a cut leaves nothing of it", () => {
  const host = "https://docs.example.com";
  const link = `${host}/d/1a2b3c?tab=t.0 has the plans`;
  assert.equal(deleting(link, "Plans"), `Delete "${link}" in "Plans"`);
  const crowded = "t".repeat(215);
  assert.equal(deleting(link, crowded), `Delete "${host}/…" in "${crowded}"`);
  assert.equal(
    deleting("See the plans", crowded),
    `Delete "See the plans" in "${crowded}"`
  );
  // Without room for the address the call is refused.
  assert.equal(deleting(link, "t".repeat(230)), undefined);
  assert.equal(deleting("…", "Plans"), 'Delete "…" in "Plans"');
  // Behind a space, a bracket or a quote it is the first thing said too.
  for (const [sign, said] of [
    [" ", ` ${host}/`],
    ["(", `(${host}`],
    ['"', `\\"${host}`],
  ] as const) {
    assert.equal(
      deleting(`${sign}${link}`, "t".repeat(214)),
      `Delete "${said}…" in "${"t".repeat(214)}"`
    );
  }
});

test("a text is named by all of it, or by enough of how it begins", () => {
  assert.ok(begins("Short", "Short") && !begins("Short", "Shor"));
  const long = "x".repeat(300);
  assert.ok(
    begins(long, long.slice(0, 150)) && begins(long, long.slice(0, 200))
  );
  assert.ok(
    !begins(long, long.slice(0, 149)) && !begins(long, `${"x".repeat(180)}y`)
  );
});
