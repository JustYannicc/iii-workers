// A line against what the gate shows of it: 256 characters.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import {
  fitted,
  isShown,
  orRefused,
  quoted,
  showsAll,
  sized,
  whole,
} from "../src/line.ts";

const TEXTS = [
  ["long words", "Road trip ".repeat(100)],
  ["control characters", "\u0001".repeat(500)],
  ["one letter under many accents", `a${"\u0301".repeat(499)}`],
  ["quotes", '". As account "other" '.repeat(30)],
  ["characters that turn the line round", "\u202E".repeat(500)],
] as const;

const says = (text: string) => (most: number) => `Say ${quoted(text, most)}`;

const inviteLine = ({ to }: { readonly to: readonly string[] }) =>
  fitted(() => `Invite ${to.map(whole).join(", ")}`, "work");

for (const [kind, long] of TEXTS) {
  test(`a line shows what it does and as whom, whatever its text: ${kind}`, () => {
    const line = fitted(
      (most) => `Send ${quoted(long, most)} to ${whole("ada@example.com")}`,
      "a".repeat(32),
      "id-1"
    );
    assert.ok(isShown(line), String(line.length));
    assert.match(
      line,
      /^Send ".*…" to "ada@example\.com"\. As account "a{32}"/u
    );
    assert.doesNotMatch(line, /[\p{Cc}\u202E]/u);
  });
}

test("the id goes before a text is shortened, and a short line keeps both", () => {
  assert.equal(
    fitted(says("hello"), undefined, "id-1"),
    'Say "hello". As default account (id-1)'
  );
  const long = "x".repeat(110);
  assert.equal(
    fitted(says(long), "work", "i".repeat(200)),
    `Say "${long}". As account "work"`
  );
});

test("a shortened text says how long it is", () => {
  assert.equal(sized("short", 20), '"short"');
  assert.equal(sized("a".repeat(50), 12), '"aaaaaaaaa…" (50 characters)');
});

test("a call whose line cannot show everything is refused, and its line says so", () => {
  const Input = Schema.Struct({ to: Schema.Array(Schema.String) }).check(
    showsAll(inviteLine)
  );
  const takes = Schema.is(Input);
  const few = { to: ["ada@example.com", "bob@example.com"] };
  const many = {
    to: Array.from({ length: 20 }, (_, n) => `p${n}@example.com`),
  };
  assert.ok(takes(few));
  assert.ok(!takes(many));
  assert.equal(orRefused(inviteLine)(few), inviteLine(few));
  assert.match(orRefused(inviteLine)(many), /will be refused/u);
});
