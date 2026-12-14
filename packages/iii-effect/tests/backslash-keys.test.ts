// A payload whose object key cannot be read reliably on this runtime is refused; see the
// self-test (src/backslash-keys.ts). On a runtime that fails it each payload below is refused, on
// one that passes it each arrives exactly as sent: never with other fields.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Schema } from "effect";
import { test } from "vitest";

import { keysGuarded } from "../src/backslash-keys.ts";
import {
  CallFailed,
  call,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "../src/index.ts";
import type { IIIWorker } from "../src/index.ts";

const Fields = Schema.Record(Schema.String, Schema.String);
const Kept = Schema.Struct({ fields: Fields });
const decodeKept = Schema.decodeUnknownSync(Kept);

let ownKeys = 0;
/** `{ fields: { [own key]: "", [key]: value } }`, read as the self-test reads its second object. */
const readAsTheSelfTest = (key: string, value: string) => {
  ownKeys += 1;
  const first = `first-${ownKeys}`;
  const before = JSON.stringify({ fields: { [first]: "", "\\": "" } });
  JSON.parse(before);
  const sent = { fields: { [first]: "", [key]: value } };
  const text = JSON.stringify(sent);
  return { read: decodeKept(JSON.parse(text)), sent };
};

const keep = defineFunction({
  description: "Keeps the fields it is given.",
  id: "test::keep",
  input: Kept,
  output: Kept,
});

const kept: Record<string, string>[] = [];
const keepLive = implement(keep, ({ fields }) =>
  Effect.sync(() => {
    kept.push({ ...fields });
    return { fields };
  })
);

const answer = defineFunction({
  description: "Answers with fields read as the self-test reads.",
  id: "test::answer",
  input: Schema.Struct({ key: Schema.String }),
  output: Kept,
});
const answerLive = implement(answer, ({ key }) =>
  Effect.sync(() => readAsTheSelfTest(key, "x").read)
);

const take = defineFunction({
  description: "Takes any JSON.",
  id: "test::take",
  input: Schema.Struct({ data: Schema.Json }),
  output: Schema.Struct({ took: Schema.Boolean }),
});
let took = 0;
const takeLive = implement(take, () =>
  Effect.sync(() => {
    took += 1;
    return { took: true };
  })
);

const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
  await Effect.runPromiseExit(
    effect.pipe(
      Effect.provide(
        serve(keepLive, answerLive, takeLive).pipe(
          Layer.provideMerge(testLayer({ caller: { worker: "caller" } }))
        )
      )
    )
  );

const refusal = <A, E>(exit: Exit.Exit<A, E>) => {
  assert.ok(Exit.isFailure(exit), "expected a refusal");
  const [reason] = exit.cause.reasons;
  assert.ok(reason?._tag === "Fail" && reason.error instanceof CallFailed);
  assert.match(reason.error.message, /key not readable on this runtime/u);
  return reason.error;
};

test("the self-test's answer is reported, so a run that never refuses is visible", () => {
  console.info(`${process.version}: keys guarded: ${keysGuarded()}`);
});

for (const key of ["\t", "\n", '"', "a\n"]) {
  test(`input with the key ${JSON.stringify(key)}: refused on a runtime that fails the self-test, else kept exactly as sent`, async () => {
    kept.length = 0;
    const { read, sent } = readAsTheSelfTest(key, "x");
    const exit = await run(call(keep, read));
    if (keysGuarded() && JSON.stringify(read) !== JSON.stringify(sent)) {
      assert.equal(refusal(exit).code, "invalid_input");
      assert.deepEqual(kept, [], "the handler ran");
      return;
    }
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.deepEqual(exit.value, sent, "ran with other fields");
    assert.deepEqual(kept, [sent.fields]);
  });
}

test("a key with a backslash in it, at any depth, is refused only on a runtime that fails the self-test, its place named by position", async () => {
  kept.length = 0;
  took = 0;
  const flat = await run(call(keep, { fields: { a: "b", "C:\\dir": "x" } }));
  const deep = await run(
    call(take, { data: [1, { a: [{ b: { "x\\t": null } }] }] })
  );
  if (keysGuarded()) {
    const failed = refusal(flat);
    assert.equal(failed.code, "invalid_input");
    assert.match(failed.message, / at \/\{0\}\/\{1\}:/u);
    assert.ok(!failed.message.includes("dir"), "the message names the key");
    assert.equal(refusal(deep).code, "invalid_input");
    assert.deepEqual(kept, []);
    assert.equal(took, 0);
    return;
  }
  assert.ok(Exit.isSuccess(flat) && Exit.isSuccess(deep));
  assert.deepEqual(kept, [{ a: "b", "C:\\dir": "x" }]);
  assert.equal(took, 1);
});

test("a backslash in a value is no key, and goes through on any runtime", async () => {
  const exit = await run(call(keep, { fields: { path: "C:\\dir" } }));
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test('a call result with the key "\\t": refused on a runtime that fails the self-test, else exactly as answered', async () => {
  const exit = await run(call(answer, { key: "\t" }));
  if (keysGuarded()) {
    assert.equal(refusal(exit).code, "invalid_output");
    return;
  }
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Object.keys(exit.value.fields).includes("\t"));
});
