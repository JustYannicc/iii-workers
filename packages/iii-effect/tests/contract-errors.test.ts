import "../src/private.ts";
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { test } from "vitest";

import { registration } from "../src/contract.ts";
import { setFailureWireModeForTests } from "../src/failure-wire-mode.ts";
import {
  CallFailed,
  call,
  defineFunction,
  eventText,
  implement,
  serve,
  testLayer,
  waitFor,
} from "../src/index.ts";
import type { IIIWorker } from "../src/index.ts";
import { invalidInput } from "../src/invalid-input.ts";
import type { Servable } from "../src/serve.ts";
import { encodeInput } from "../src/wire-call.ts";

const KEY = "someone@example.com";
const VALUE = "the first twenty characters and more";
const NEUTRAL = "Expected a value that meets the contract";
const Empty = Schema.Struct({});
const given = { rows: { [KEY]: VALUE } };
const rows = (text: Schema.Codec<string, string>) =>
  Schema.Struct({ rows: Schema.Record(Schema.String, text) });
const Loose = rows(Schema.String);
const Strict = rows(
  Schema.String.check(Schema.makeFilter((value) => `do not give ${value}`))
);
const failure = (schema: typeof Loose) =>
  Schema.TaggedStruct("Refused", { details: schema });
const inner = defineFunction({
  description: "Reads rows.",
  id: "test::read",
  input: Empty,
  output: Empty,
});
const relay = defineFunction({
  ...inner,
  error: CallFailed,
  id: "test::relay",
});

interface Example {
  readonly code: string;
  readonly live: Servable<never>;
  readonly made: Effect.Effect<unknown, unknown, IIIWorker>;
  readonly words: string;
}

const examples: readonly Example[] = [
  {
    code: "invalid_output",
    live: implement(defineFunction({ ...inner, output: Loose }), () =>
      Effect.succeed(given)
    ),
    made: call(defineFunction({ ...inner, output: Strict }), {}),
    words: "The answer of test::read does not fit its contract (at rows[…])",
  },
  {
    code: "invalid_input",
    live: implement(defineFunction({ ...inner, input: Strict }), () =>
      Effect.succeed({})
    ),
    made: call(defineFunction({ ...inner, input: Loose }), given),
    words: `invalid input for test::read: do not give …\n  at ["rows"]["…"]`,
  },
  {
    code: "undecodable_failure",
    live: implement(defineFunction({ ...inner, error: failure(Loose) }), () =>
      Effect.fail({ _tag: "Refused" as const, details: given })
    ),
    made: call(defineFunction({ ...inner, error: failure(Strict) }), {}),
    words:
      "test::read failed with Refused, which this caller's contract cannot decode (at details.rows[…])",
  },
];

for (const { code, live, made, words } of examples) {
  test(`legacy: ${code} names no private key or value, even when passed on`, async ({
    onTestFinished,
  }) => {
    onTestFinished(setFailureWireModeForTests("legacy"));
    const events: WideEvent[] = [];
    const received: CallFailed[] = [];
    const envelopes: string[] = [];
    const pass = implement(relay, () =>
      made.pipe(
        Effect.as({}),
        Effect.mapError((failed) => {
          assert.ok(failed instanceof CallFailed);
          received.push(failed);
          return failed;
        })
      )
    );
    const worker = testLayer({
      intercept: ({ functionId }, proceed) =>
        functionId === relay.id
          ? proceed.pipe(
              Effect.tapError((failed) =>
                Effect.sync(() => {
                  envelopes.push(failed.message);
                })
              )
            )
          : proceed,
      onEvent: (event) => {
        events.push(event);
      },
    });
    const passed = await Effect.runPromise(
      Effect.flip(call(relay, {})).pipe(
        Effect.provide(serve(live, pass).pipe(Layer.provideMerge(worker)))
      )
    );
    await Effect.runPromise(waitFor("both calls", () => events.length === 2));
    assert.equal(received.length, 1);
    assert.equal(envelopes.length, 1);
    assert.match(envelopes[0] ?? "", /"failure":\{/u);
    for (const error of [...received, passed]) {
      assert.ok(error instanceof CallFailed);
      assert.equal(error.code, code);
      assert.equal(error.message, words);
    }
    const observed = JSON.stringify({
      envelopes,
      events: eventText(events),
      passed,
      received,
    });
    assert.ok(!observed.includes(KEY));
    assert.ok(!observed.includes(VALUE.slice(0, 20)));
  });
}

const checked = (words: string) =>
  defineFunction({
    ...inner,
    input: Schema.Struct({
      kind: Schema.Literals(["draft", "note"]),
      rows: Schema.Array(
        Schema.Struct({ count: Schema.Int, name: Schema.String })
      ),
    }).check(Schema.makeFilter(() => words)),
  });
const input = { kind: "draft" as const, rows: [{ count: 1234, name: VALUE }] };
const rejected = (words: string, value = input) =>
  Effect.runSync(Effect.flip(encodeInput(checked(words), value))).message;

test("input checks may name fields and literal choices but never quote nested data", () => {
  const fixed = "give at least one of name and count for a draft";
  assert.equal(rejected(fixed), `invalid input for test::read: ${fixed}`);
  for (const text of [VALUE, "1234"]) {
    assert.equal(
      rejected(`try again without ${text}`),
      "invalid input for test::read: try again without …"
    );
  }
  assert.equal(
    rejected(fixed, {
      ...input,
      rows: Array.from({ length: 4097 }, () => ({ count: 1, name: "x" })),
    }),
    `invalid input for test::read: ${NEUTRAL}`
  );
});

test("a cut-off value leaves no reliable end to the private text", () => {
  assert.equal(
    rejected(`try again without ${VALUE.slice(0, 24)}…`),
    `invalid input for test::read: ${NEUTRAL}`
  );
});

test("full values are masked before their parts, including escaped and repeated copies", () => {
  const name = 'the first twenty characters then "1234" and a line break\n';
  assert.equal(
    rejected(`use ${name} or ${JSON.stringify(name)}, never ${name}`, {
      ...input,
      rows: [{ count: 1234, name }],
    }),
    'invalid input for test::read: use … or "…", never …'
  );
});

test("a fixed choice can share a prefix with a private value, but a clipped value stays hidden", () => {
  const choice = "setting.notifications.enabled";
  const name = `${choice} more private text`;
  const said = (message: string) => {
    const spec = defineFunction({
      ...checked(message),
      inputNames: () => [choice],
    });
    const failed = Effect.runSync(
      Effect.flip(
        encodeInput(spec, {
          ...input,
          rows: [{ count: 1, name }],
        })
      )
    );
    return failed.message;
  };
  assert.equal(
    said(`choose ${choice}, instead of ${name}`),
    `invalid input for test::read: choose ${choice}, instead of …`
  );
  assert.equal(
    said(`choose ${choice}, instead of ${name.slice(0, -4)}`),
    `invalid input for test::read: ${NEUTRAL}`
  );
});

test("a replacement that spells another private value leaves no message", () => {
  assert.equal(
    rejected("try abc1234def", {
      ...input,
      rows: [{ count: 1234, name: "abc…def" }],
    }),
    `invalid input for test::read: ${NEUTRAL}`
  );
});

test("extra input names belong only to the sentence, never a record path or the engine's format", () => {
  const plain = defineFunction({
    ...inner,
    input: Schema.Record(Schema.String, Schema.String).check(
      Schema.makeFilter((fields) => ({
        issue: `try rows without ${Object.keys(fields).join(", ")} or ${fields.rows}`,
        path: ["rows"],
      }))
    ),
  });
  let reads = 0;
  const spec = defineFunction({
    ...plain,
    inputNames: () => {
      reads += 1;
      return ["rows"];
    },
  });
  assert.deepEqual(registration(spec), registration(plain));
  assert.equal(reads, 0);
  const failed = Effect.runSync(
    Effect.flip(encodeInput(spec, { rows: VALUE, [KEY]: VALUE }))
  );
  assert.equal(
    failed.message,
    'invalid input for test::read: try rows without rows, … or …\n  at ["…"]'
  );
  assert.equal(reads, 1);
});

test("an unknown field named with an email address leaves the rest of the sentence", () => {
  const spec = defineFunction({
    ...inner,
    input: Schema.Record(Schema.String, Schema.String).check(
      Schema.makeFilter(
        (fields) => `it takes no field ${Object.keys(fields).join(", ")}`
      )
    ),
  });
  const failed = Effect.runSync(Effect.flip(encodeInput(spec, given.rows)));
  assert.equal(
    failed.message,
    "invalid input for test::read: it takes no field …"
  );
});

test("a check can name what to change without repeating the record key", () => {
  const spec = defineFunction({
    ...inner,
    input: Loose.check(
      Schema.makeFilter(
        ({ rows: entries }) =>
          `try another key than ${Object.keys(entries).join(", ")}`
      )
    ),
  });
  const failed = Effect.runSync(Effect.flip(encodeInput(spec, given)));
  assert.equal(failed.code, "invalid_input");
  assert.equal(
    failed.message,
    "invalid input for test::read: try another key than …"
  );
});

test("reported inputs stay out of each expectation, with list positions intact", () => {
  const spec = checked("unused");
  const value = { kind: "draft", rows: [{ count: 1.5, name: 1234 }, {}] };
  const result = Schema.decodeUnknownResult(spec.input)(value, {
    errors: "all",
    reportInput: true,
  });
  assert.ok(result._tag === "Failure");
  assert.equal(
    invalidInput<unknown>(spec, result.failure, value),
    [
      "invalid input for test::read: Expected an integer",
      '  at ["rows"][0]["count"]',
      "Expected string",
      '  at ["rows"][0]["name"]',
      "Missing key",
      '  at ["rows"][1]["count"]',
      "Missing key",
      '  at ["rows"][1]["name"]',
    ].join("\n")
  );
});
