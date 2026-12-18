import assert from "node:assert/strict";

import { test } from "vitest";

import { secretAnswerProblems, secretDoorProblems } from "./secret-answers.ts";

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

test("no worker but connect names connect::request-secret: the kit is its one caller", () => {
  const named = [
    {
      path: "src/licence.ts",
      text: 'import { requestSecret } from "connect/contracts";\ncall(requestSecret, input);\n',
    },
    {
      path: "src/raw.ts",
      text: 'iii.trigger({ function_id: "connect::request-secret", payload });\n',
    },
    { path: "src/aliased.ts", text: "const door = contracts.requestSecret;\n" },
  ];
  const problems = secretDoorProblems("books", named);
  assert.equal(problems.length, 3);
  for (const [at, problem] of problems.entries()) {
    assert.match(
      problem,
      /names connect::request-secret, which only connect's kit calls/u
    );
    assert.ok(problem.startsWith(named[at]?.path ?? "?"));
  }
  // A comment, or prose in a string that is not the id, says nothing; nor does connect itself.
  const quiet = [
    {
      path: "src/service.ts",
      text: '// Licences go through connect::request-secret, which the kit picks.\nconst note = "see connect::request-secret docs";\n/* requestSecret */\n',
    },
  ];
  assert.deepEqual(secretDoorProblems("books", quiet), []);
  assert.deepEqual(secretDoorProblems("connect", named), []);
});
