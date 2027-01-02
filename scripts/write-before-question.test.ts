import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { defineFunction } from "../packages/iii-effect/src/contract.ts";
import { QuestionOpen } from "../workers/connect/src/tool-failures.ts";
import {
  contractModules,
  writeBeforeQuestionProblems,
  writesAmong,
} from "./write-before-question.ts";

const nothing = Schema.Struct({});
const make = defineFunction({
  description: "Makes a file.",
  id: "files::make",
  input: nothing,
  onBehalf: "nobody_else",
  output: nothing,
});
const look = defineFunction({
  description: "Reads a file.",
  id: "files::look",
  input: nothing,
  output: nothing,
  readOnly: true,
});
const modules = new Map([
  ["files/contracts", writesAmong(Object.entries({ look, make }))],
]);

const letter = {
  description: "Makes a letter.",
  id: "letters::write",
  input: nothing,
  onBehalf: "nobody_else",
  output: nothing,
} as const;
const asks = {
  exported: "writeLetter",
  spec: defineFunction({ ...letter, error: QuestionOpen }),
};
const never = { exported: "writeLetter", spec: defineFunction(letter) };

/** A worker whose one function calls `what` of the files worker through a helper of its own. */
const calling = (what: string, imported = `{ ${what} }`, used = what) => [
  {
    path: "src/files.ts",
    text: `import ${imported} from "files/contracts";
export const viaFiles = () => call(${used}, {});
`,
  },
  {
    path: "src/letters.ts",
    text: `import { writeLetter } from "./contracts.ts";
import { viaFiles } from "./files.ts";
export const writeLetterLive = implement(writeLetter, () => viaFiles());
`,
  },
];

test("a function a service may stop with a question calls no write of another worker", () => {
  for (const sources of [
    calling("make"),
    calling("make", "{ make as create }", "create"),
    calling("make", "* as files", "files.make"),
  ]) {
    const [problem, ...more] = writeBeforeQuestionProblems(
      sources,
      [asks],
      modules
    );
    assert.match(
      problem ?? "",
      /^src\/letters\.ts: writeLetter can end with a service's question, and calls files::make/u
    );
    assert.deepEqual(more, []);
  }
});

test("a read of another worker is fine, and so is a write where nobody is asked", () => {
  assert.deepEqual(
    writeBeforeQuestionProblems(calling("look"), [asks], modules),
    []
  );
  assert.deepEqual(
    writeBeforeQuestionProblems(calling("make"), [never], modules),
    []
  );
});

test("the modules it needs are other packages' contracts, types left out", () => {
  const text = `import { a } from "files/contracts";
import type { B } from "photos/contracts";
import { c } from "./contracts.ts";
import { Schema } from "effect";
`;
  assert.deepEqual(contractModules([{ path: "src/a.ts", text }]), [
    "files/contracts",
  ]);
});
