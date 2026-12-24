// A line against what the gate shows of it: 256 characters.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import { test } from "vitest";

import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "../src/contract.ts";
import { implementDescription } from "../src/index.ts";
import { asked, fitted, isShown, quoted, sized, whole } from "../src/line.ts";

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

const Invite = Schema.Struct({
  note: Schema.optionalKey(Schema.String),
  to: Schema.Array(Schema.String),
});
const invite = asked(Invite, inviteLine, ({ to }) =>
  to.includes("nobody") ? "nobody is not a person" : undefined
);
const inviteGuests = defineFunction({
  approvalDescribe: describeId({ id: "test::invite" }),
  description: "Invites people.",
  error: NeedsPersonApproval,
  id: "test::invite",
  input: invite.input,
  onBehalf: "sends",
  output: Schema.Struct({ to: Schema.Array(Schema.String) }),
});
const describeInvite = describeContract({
  ...inviteGuests,
  input: invite.described,
});

/** A function as a caller without its contract calls it: nothing is left out on the way. */
const anyInput = <O>(id: string, output: Schema.Codec<O, unknown>) =>
  defineFunction({ description: "", id, input: Schema.Unknown, output });

/** What the function takes, and the line the gate gets, for whatever a caller sent. */
const given = async (payload: Readonly<Record<string, readonly string[]>>) => {
  const worker = serve(
    implement(inviteGuests, ({ to }) => Effect.succeed({ to })),
    implementDescription(describeInvite, invite.line)
  ).pipe(Layer.provideMerge(testLayer()));
  return await Effect.runPromise(
    Effect.all({
      line: call(
        anyInput(
          "test::invite::describe",
          Schema.Struct({ summary: Schema.String })
        ),
        { arguments: payload }
      ),
      result: Effect.result(
        call(
          anyInput(
            "test::invite",
            Schema.Struct({ to: Schema.Array(Schema.String) })
          ),
          payload
        )
      ),
    }).pipe(Effect.provide(worker))
  );
};

test("a call that can run is taken, and its line says what it does", async () => {
  const { line, result } = await given({ to: ["ada@example.com"] });
  assert.equal(result._tag, "Success");
  assert.equal(line.summary, 'Invite "ada@example.com". As account "work"');
});

test("a call that cannot run is refused, and its line says so", async () => {
  const cases = [
    [
      { cc: ["bob@example.com"], to: ["ada@example.com"] },
      /takes no field "cc", only note, to/u,
    ],
    [{ to: ["nobody"] }, /nobody is not a person/u],
    [
      { to: Array.from({ length: 20 }, (_, n) => `p${n}@example.com`) },
      /could not read all/u,
    ],
  ] as const;
  await Promise.all(
    cases.map(async ([payload, why]) => {
      const { line, result } = await given(payload);
      assert.ok(result._tag === "Failure");
      assert.match(result.failure.message, why);
      assert.match(line.summary, /^This will be refused: /u);
      assert.match(line.summary, why);
      assert.ok(line.summary.length <= 256);
    })
  );
});

test("the contract still says which fields it takes and which it needs", () => {
  const schema = JSON.stringify(
    Schema.toJsonSchemaDocument(inviteGuests.input).schema
  );
  assert.match(schema, /"to"/u);
  assert.match(schema, /"note"/u);
  assert.match(schema, /"required":\["to"\]/u);
});
