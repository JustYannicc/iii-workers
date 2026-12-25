import assert from "node:assert/strict";

import { test } from "vitest";

import { loggedFailureProblems } from "./logged-failures.ts";

const problems = (text: string, path = "src/watch.ts") =>
  loggedFailureProblems([{ path, text }]);

/** A value inside a template literal, as source text. */
const inText = (value: string) => `\`x: \${${value}}\``;

const refused = {
  "a cause printed": 'Effect.logWarning("x", Cause.pretty(cause))',
  "a failure as a string": 'Effect.logError("x", String(error))',
  "a message on the span":
    "Effect.annotateCurrentSpan({ why: failed.message })",
  "a message on the wide event": "log.set({ x: { failed: error.message } })",
  "a message in a log line": 'Effect.logWarning("x: " + failure.message)',
  "a repeating call that asks for words": 'saidOnce("x", { say: "message" })',
  "a failure in a template": `Effect.logWarning(${inText("error")})`,
  "a message on the event's logger where it is taken":
    "(yield* EvlogLogger).set({ x: error.message })",
  "a message taken out before the line": `Effect.logWarning(${inText("message")})`,
  "a result's failure as a string":
    'Effect.logError("x", String(result.failure))',
  "a stack": "log.fatal(error.stack)",
  "a choice that ends in a message":
    'log.set({ x: ok ? "fine" : (failure.message ?? null) })',
  "a failure turned to text by its own method":
    "log.set({ x: error.toString() })",
  "a message in a span's attributes":
    'Effect.withSpan("x", { attributes: { why: error["message"] } })',
  "the first line of a cause":
    'Effect.logError(Cause.pretty(cause).split("\\n")[0] ?? "")',
  "the first of a message's lines":
    'log.set({ x: error.message.split("\\n")[0] })',
  "messages gathered in a list":
    "log.set({ x: tried.map((each) => each.message) })",
  "words said once": "sayOnChange(`x`, result.failure.message)",
};

for (const [what, code] of Object.entries(refused)) {
  test(`${what} is refused, with the fix`, () => {
    const found = problems(
      `const a = 1;\nconst run = function* () { ${code.startsWith("yield") ? code : `yield* ${code}`}; };`
    );
    assert.equal(found.length, 1, found.join("\n"));
    assert.match(found[0] ?? "", /^src\/watch\.ts:2 .*failureName/u);
  });
}

test("a failure's name, a whole cause and the caller's own failure pass", () => {
  assert.deepEqual(
    problems(`
Effect.logWarning(\`x: \${failureName(failure)}\`);
Effect.logError("x", cause);
saidOnce("x");
log.set({ sent: String(count) });
const said = new Refused({ reason: failure.message });
`),
    []
  );
});

test("a message that is only counted, compared or read through passes", () => {
  assert.deepEqual(
    problems(`
log.set({ size: input.message.length, sent: input.message !== undefined });
log.set({ id: update.message.message_id, tries: String(failed), all: failed + ok });
set(board, message);
log.set({ quota: error.message.includes("quota"), size: Buffer.byteLength(input.message) });
`),
    []
  );
});

test("evlog's own set is a record", () => {
  const imported = 'import { set } from "evlog/effect";\n';
  assert.equal(
    problems(`${imported}const a = set({ message: failure.message });`).length,
    1
  );
});

test("words the worker wrote stay with an opt-out that says why", () => {
  const line = "sayOnChange(name, project.message);";
  assert.deepEqual(
    problems(`// Logged in words on purpose: a sentence of ours.\n${line}`),
    []
  );
  assert.match(
    problems(`// Logged in words on purpose:\n${line}`)[0] ?? "",
    /does not say why/u
  );
});

test("a testing entry is left out, and a file that does not parse is said", () => {
  assert.deepEqual(
    problems("Effect.logError(error.message)", "src/testing.ts"),
    []
  );
  assert.match(problems("const = ;")[0] ?? "", /cannot be read/u);
});
