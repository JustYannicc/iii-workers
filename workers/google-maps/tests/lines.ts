// The lines a person approving a call reads, from the worker itself behind a stand-in for connect.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { maps } from "./harness.ts";

type Describe<I> = FunctionSpec<
  { readonly arguments: I },
  { readonly summary: string },
  never
>;

/** What the person approving each of these calls reads, all from one worker. */
export const linesOf = async <I>(
  describe: Describe<I>,
  inputs: readonly I[]
) => {
  const { run } = maps({ body: {}, status: 200 });
  const result = await run(
    Effect.all(inputs.map((input) => call(describe, { arguments: input })))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success.map(({ summary }) => summary);
};

/** What the person approving the call reads. */
export const lineOf = async <I>(describe: Describe<I>, input: I) => {
  const [line = ""] = await linesOf(describe, [input]);
  return line;
};
