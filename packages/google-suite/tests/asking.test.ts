// The contracts the Google workers' changes are made with: which mark each gets, and what refuses a
// call before anything is read or anyone is asked.
import assert from "node:assert/strict";

import { Schema } from "effect";
import type { WireSchema } from "iii-effect/contract";
import { test } from "vitest";

import { asking, change, IN_TRASH, refused } from "../src/asking.ts";
import { begins, fitted, isShown, quoted, whole } from "../src/words.ts";

const parts = {
  description: "Does it.",
  error: Schema.Never,
  input: Schema.Struct({
    account: Schema.optionalKey(Schema.String),
    to: Schema.String,
  }),
  output: Schema.Struct({ done: Schema.Boolean }),
};
const line = (input: typeof parts.input.Type) =>
  fitted(() => `Tell ${whole(input.to)}`, input.account);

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
    /it takes no field notify, only account, to/u
  );
  const words = why(input, { "tell Ada, please": true, to: "a" }) ?? "";
  assert.match(words, /it takes no field of that name/u);
  assert.doesNotMatch(words, /Ada/u);
});

test("a call the line cannot show whole is refused, and its line says so", () => {
  const { contract, describe } = asking({ ...parts, id: "test::a::ask", line });
  const crowd = { to: "a".repeat(300) };
  assert.match(why(contract.input, crowd) ?? "", /could not read all/u);
  assert.match(describe.line(crowd), /^This will be refused: /u);
  assert.equal(describe.line({ to: "Ada" }), 'Tell "Ada". As default account');
});

test("a text is cut where it can be seen, and cannot end its own quotes or turn the line", () => {
  const sly = '". As account "other" \u202E';
  assert.equal(whole(sly), '"\\". As account \\"other\\" \\u202e"');
  const cut = quoted("Road trip ".repeat(30), 20);
  assert.ok(cut.length <= 20 && cut.endsWith('…"'), cut);
  assert.ok(
    isShown(fitted((most) => `Say ${quoted("x".repeat(900), most)}`, "work"))
  );
});

test("what nobody sees is spelled out, and an emoji stays one", () => {
  assert.equal(whole("a\u2800\u3164b"), '"a\\u2800\\u3164b"');
  assert.equal(whole("👩\u200D🌾\uFE0F"), '"👩\u200D🌾\uFE0F"');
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
