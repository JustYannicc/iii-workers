import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { defineFunction } from "../packages/iii-effect/src/contract.ts";
import {
  describeContract,
  describeId,
} from "../packages/person-approval/src/contract.ts";
import {
  asked,
  askedWithTotals,
  elseTotals,
  exactList,
  line,
  named,
  takesOnly,
} from "../packages/person-approval/src/line.ts";
import { lineHeldProblems } from "./line-held.ts";

const Commit = Schema.Struct({ files: Schema.Array(Schema.String) });
const askedCommit = () =>
  askedWithTotals(Commit, ({ files }) =>
    elseTotals(line`Commit ${exactList(files)}`, {
      always: line`Commit to main`,
      parts: [named(files, "file")],
    })
  );
const commit = askedCommit();

const contractOf = (input: typeof commit.input | typeof Commit) =>
  defineFunction({
    approvalDescribe: describeId({ id: "forge::commit" }),
    description: "Commits files.",
    id: "forge::commit",
    input,
    onBehalf: "sends",
    output: Schema.Struct({}),
  });
const held = contractOf(commit.input);
const describer = describeContract({ ...held, input: commit.described });

test("a contract with the input and the described of one asked passes", () => {
  assert.deepEqual(lineHeldProblems([held, describer], []), []);
  const annotated = contractOf(commit.input.annotate({ description: "A." }));
  assert.deepEqual(lineHeldProblems([annotated, describer], []), []);
});

test("a contract without a line of asked is none of this rule's", () => {
  const plain = contractOf(Commit);
  assert.deepEqual(lineHeldProblems([plain, describeContract(plain)], []), []);
});

test("a contract that takes described is named, with the fix", () => {
  const wrong = defineFunction({ ...held, input: commit.described });
  const [problem, ...rest] = lineHeldProblems([wrong, describer], []);
  assert.deepEqual(rest, []);
  assert.match(
    problem ?? "",
    /^forge::commit takes the described of asked\(…\), .* Fix: input: <asked>\.input/u
  );
});

test("a contract whose input was changed without defineFunction is named, since the one before runs", () => {
  const base = contractOf(Commit);
  const [problem, ...rest] = lineHeldProblems(
    [{ ...base, input: commit.input }, describer],
    []
  );
  assert.deepEqual(rest, []);
  assert.match(problem ?? "", /is not the one that asked returned/u);
  // With defineFunction it runs, and describeContract is one.
  const changed = defineFunction({ ...base, input: commit.input });
  const describes = describeContract({ ...changed, input: commit.described });
  assert.deepEqual(lineHeldProblems([changed, describes], []), []);
  // A describe contract that was changed so still tells which line the person reads.
  const raw = { ...describeContract(base), input: describer.input };
  assert.equal(lineHeldProblems([base, raw], []).length, 1);
});

const wrapped = <I>(schema: Schema.Codec<I, unknown>) =>
  takesOnly(Schema.Struct({ commit: schema }));
const wrappedOf = (input: Schema.Codec<unknown, unknown>) =>
  defineFunction({ ...held, input });

test("contracts that wrap the two of one asked pass, and one without its input is named", () => {
  // Its describe function takes every call, so `takesOnly` is not for it.
  const describes = describeContract(
    wrappedOf(Schema.Struct({ commit: commit.described }))
  );
  assert.deepEqual(
    lineHeldProblems([wrappedOf(wrapped(commit.input)), describes], []),
    []
  );
  const problems = lineHeldProblems(
    [wrappedOf(wrapped(Commit)), describes],
    []
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /is not the one that asked returned/u);
});

test.each([
  ["Option", (one: Schema.Codec<unknown, unknown>) => Schema.Option(one)],
  [
    "map",
    (one: Schema.Codec<unknown, unknown>) =>
      Schema.ReadonlyMap(Schema.String, one),
  ],
  ["set", (one: Schema.Codec<unknown, unknown>) => Schema.ReadonlySet(one)],
  ["Chunk", (one: Schema.Codec<unknown, unknown>) => Schema.Chunk(one)],
])(
  "a contract without the input of asked is named where a container holds it: %s",
  (_, around) => {
    const describes = describeContract(wrappedOf(around(commit.described)));
    assert.deepEqual(
      lineHeldProblems([wrappedOf(around(commit.input)), describes], []),
      []
    );
    assert.equal(
      lineHeldProblems([wrappedOf(around(Commit)), describes], []).length,
      1
    );
  }
);

test("an asked of another's input is the one that counts", () => {
  const outer = asked(commit.input, () => line`Commit`);
  const describes = describeContract({ ...held, input: outer.described });
  assert.deepEqual(
    lineHeldProblems([contractOf(outer.input), describes], []),
    []
  );
  assert.equal(lineHeldProblems([held, describes], []).length, 1);
});

test.each([
  ["a plain struct", contractOf(Commit)],
  ["the input of another asked", contractOf(askedCommit().input)],
])(
  "a contract whose person reads a line it is not held to is named: %s",
  (_, wrong) => {
    const [problem, ...rest] = lineHeldProblems([wrong, describer], []);
    assert.deepEqual(rest, []);
    assert.match(
      problem ?? "",
      /^forge::commit: the person reads a line of asked\(…\), and its input is not the one that asked returned/u
    );
  }
);

const source = (contracts: string, functions: string) => [
  { text: contracts },
  { text: functions },
];

test.each([
  [
    "given as it is",
    "const commit = asked(Commit, lineOf);",
    "implementDescription(describeCommit, commit.line)",
  ],
  [
    "called in a function of the worker's own",
    "export const commit = asked<Commit>(Commit, lineOf); // commit.input",
    "implementDescription(describeCommit, (input) => commit.line(input))",
  ],
  [
    "with totals",
    "const commit = askedWithTotals(Commit, lineOf);",
    "implementDescription(describeCommit, commit.line)",
  ],
  [
    "with its type",
    "const commit: Asked = asked(Commit, lineOf);",
    "implementDescription(describeCommit, commit.line)",
  ],
  [
    "beside parameters of its name",
    "const commit = asked(Commit, lineOf);",
    "commits.map((commit) => commit.id); each((at, commit) => at); function show(commit) {} commit.line",
  ],
  [
    "beside a question about it",
    "const commit = asked(Commit, lineOf);",
    "if (commit) { commit.line(input); } while (commit) {} return (commit);",
  ],
  [
    "beside its type",
    "const commit = asked(Commit, lineOf);\ntype Committed = typeof commit.input.Type;",
    'type Other = (typeof commit)["input"] | typeof commit["input"]; commit.line',
  ],
  [
    "under two names that name each other",
    "const commit = asked(Commit, lineOf);\nconst other = commit;",
    "const commit = other; implementDescription(describeCommit, other.line)",
  ],
  [
    "imported among others",
    "export const commit = asked(Commit, lineOf);",
    'import { described, commit, other } from "./contracts.ts"; implementDescription(describeCommit, commit.line)',
  ],
  [
    "under another name",
    "const commit = asked(Commit, lineOf);\nconst taken = commit;",
    "implementDescription(describeCommit, taken.line)",
  ],
  [
    "taken apart later",
    "const commit = asked(Commit, lineOf);\nconst { line } = commit;\nconst { input } = commit.other;",
    "implementDescription(describeCommit, line)",
  ],
  [
    "taken apart",
    "const { described, line } = asked(Commit, lineOf);",
    "implementDescription(describeCommit, line)",
  ],
])(
  "a line whose input is used nowhere is named, though no contract shows it: %s",
  (_, contracts, functions) => {
    const problems = lineHeldProblems([], source(contracts, functions));
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? "", /its input is used nowhere, so nothing/u);
  }
);

test.each([
  [
    "const commit = asked(Commit, lineOf);\ndefineFunction({ input: commit.input });",
    "implementDescription(describeCommit, commit.line)",
  ],
  ["const { input, line } = asked(Commit, lineOf);", "line"],
  [
    "const commit = asked(Commit, lineOf);\nconst taken = commit;\ndefineFunction({ input: taken.input });",
    "commit.line",
  ],
  [
    "const commit = asked(Commit, lineOf);\nconst all = { ...commit };",
    "all.line; commit.line",
  ],
  [
    "const commit = asked(Commit, lineOf);\nconst { described, input: taken } = commit;",
    "commit.line",
  ],
  [
    'const commit = asked(Commit, lineOf);\ndefineFunction({ input: commit["input"] });',
    "commit.line",
  ],
  // Handed on whole: what becomes of it is seen on the contract.
  ["const commit = asked(Commit, lineOf);", "contractsOf(commit); commit.line"],
  [
    "const commit = asked(Commit, lineOf);",
    "contractFor(id, commit); commit.line",
  ],
  [
    "const commit = asked(Commit, lineOf);\ndefineFunction({ input: commit?.input });",
    "commit.line",
  ],
])("a line whose input is used passes: %s", (contracts, functions) => {
  assert.deepEqual(lineHeldProblems([], source(contracts, functions)), []);
});
