import assert from "node:assert/strict";

import { test } from "vitest";

import { secretAnswerProblems } from "./secret-answers.ts";

const PRIVATE =
  'import "iii-effect/private";\nimport { Layer } from "effect";\n';
const OPTED_OUT =
  'import { Layer } from "effect";\n// Trace payloads stay on: nothing of a person is in these payloads.\n';
const DECLARING = {
  path: "src/service.ts",
  text: 'api: { secret_answers: ["/1.0/content/*/licenserequest"] }',
};
const PLAIN = { path: "src/service.ts", text: "api: { base_url: x }" };

test("a worker naming secret_answers keeps payloads out of traces, with no opt-out", () => {
  assert.deepEqual(secretAnswerProblems("books", [DECLARING], PRIVATE), []);
  const [opted] = secretAnswerProblems("books", [DECLARING], OPTED_OUT);
  assert.match(opted ?? "", /src\/service\.ts names api\.secret_answers/u);
  const [missing] = secretAnswerProblems(
    "books",
    [DECLARING],
    'import { Layer } from "effect";\nimport "iii-effect/private";\n'
  );
  assert.match(missing ?? "", /first line of src\/index\.ts/u);
});

test("a worker naming no secret_answers, and connect, which defines the field, are not held to it", () => {
  assert.deepEqual(secretAnswerProblems("books", [PLAIN], OPTED_OUT), []);
  assert.deepEqual(secretAnswerProblems("connect", [DECLARING], OPTED_OUT), []);
});
