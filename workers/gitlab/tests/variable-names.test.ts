// The names of the CI/CD variables a pipeline or a job is started with: GitLab takes letters, digits
// and _, and a call with any other name is refused and starts nothing.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import {
  describePlayJob,
  describeRunPipeline,
  playJob,
  runPipeline,
} from "../src/contracts.ts";
import { lineOf } from "./change.ts";
import {
  fromSession,
  gate,
  gitlab,
  job,
  ok,
  pipeline,
  SESSION,
} from "./fixtures.ts";

type Variables = Readonly<Record<string, string>>;

const started = <I, O, E>(spec: {
  readonly contract: FunctionSpec<I, O, E>;
  readonly describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >;
  /** What GitLab answers, the job it reads first included. */
  readonly has: unknown;
  readonly input: (variables: Variables) => I;
  /** The line for GOOD_1 and good2. */
  readonly line: string;
  /** What is sent for them. */
  readonly sends: unknown;
}) => ({
  id: spec.contract.id,
  line: async (variables: Variables) =>
    await lineOf(spec.describe, spec.input(variables)),
  said: spec.line,
  sends: spec.sends,
  /** The call once the person allowed exactly it. */
  start: async (variables: Variables) => {
    const input = spec.input(variables);
    gate.clear();
    gate.decide("person_allows", SESSION, spec.contract.id, input);
    const { run, sent } = gitlab(ok(spec.has));
    return { result: await run(call(spec.contract, input, fromSession)), sent };
  },
});

/** GOOD_1 and good2 as GitLab takes them. */
const TWO = [
  { key: "GOOD_1", value: "a" },
  { key: "good2", value: "b" },
];

const both = [
  started({
    contract: runPipeline,
    describe: describeRunPipeline,
    has: pipeline,
    input: (variables) => ({ project: "team/engine", ref: "main", variables }),
    line: 'Start a GitLab pipeline of team/engine on "main" with GOOD_1="a", good2="b". A set merge may follow. May deploy, use paid CI, stop older pipelines. As default account',
    sends: { ref: "main", variables: TWO },
  }),
  started({
    contract: playJob,
    describe: describePlayJob,
    has: job,
    input: (variables) => ({
      job_id: 5001,
      name: "test",
      project: "team/engine",
      ref: "fix/thing",
      variables,
    }),
    line: 'Start GitLab job "test" (5001) of team/engine on "fix/thing" with GOOD_1="a", good2="b". A set merge may follow. May deploy, use paid CI. As default account',
    sends: { job_variables_attributes: TWO },
  }),
];

/** Names GitLab does not take, and how a message writes them. */
const OTHERS = [
  ["BAD-NAME", '"BAD-NAME"'],
  ["", '""'],
  ["WITH SPACE", '"WITH SPACE"'],
  ["GRÖSSE", '"GRÖSSE"'],
  ["ENDS_THE_LINE\n", String.raw`"ENDS_THE_LINE\n"`],
  ['A". As account "other', String.raw`"A\". As account \"other"`],
  ["A".repeat(256), `"${"A".repeat(57)}…"`],
] as const;

const why = (name: string) =>
  `GitLab takes no variable named ${name}: a name is up to 255 letters, digits and _`;

for (const one of both) {
  for (const [name, written] of OTHERS) {
    for (const [beside, variables] of [
      ["alone", { [name]: "b" }],
      ["beside a good one", { GOOD_1: "a", [name]: "b" }],
    ] as const) {
      test(`${one.id} refuses a variable named ${written} ${beside}, and sends nothing`, async () => {
        const { result, sent } = await one.start(variables);
        assert.ok(result._tag === "Failure");
        assert.ok(result.failure._tag === "CallFailed");
        assert.equal(result.failure.code, "invalid_input");
        assert.ok(
          result.failure.message.includes(
            name.length > 255
              ? "Expected a value that meets the contract"
              : why(name === "" ? written : '"…"')
          ),
          result.failure.message
        );
        assert.deepEqual(sent, []);
        assert.equal(
          await one.line(variables),
          `This will be refused: ${why(written)}`
        );
      });
    }
  }

  test(`${one.id} sends every variable GitLab takes, and the person reads each`, async () => {
    const { result, sent } = await one.start({ GOOD_1: "a", good2: "b" });
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(sent.at(-1)?.body, one.sends);
    assert.equal(await one.line({ GOOD_1: "a", good2: "b" }), one.said);
  });

  test(`${one.id} takes a name of 255 characters: it is the line that has no room for it`, async () => {
    assert.match(
      await one.line({ ["A".repeat(255)]: "a" }),
      /^This will be refused: the person could not read all/u
    );
  });

  test(`${one.id} drops no name a plain object has a use of its own for`, async () => {
    const variables = Object.fromEntries([
      ["__proto__", "a"],
      ["constructor", "b"],
    ]);
    assert.match(
      await one.line(variables),
      / with __proto__="a", constructor="b"\. /u
    );
  });
}
