import assert from "node:assert/strict";

import { Exit } from "effect";

export const refusalOf = <A>(exit: Exit.Exit<A, unknown>) => {
  assert.ok(Exit.isFailure(exit), "expected the start to fail");
  const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  assert.ok(failure?._tag === "Fail", String(exit.cause));
  const { error } = failure;
  assert.ok(error instanceof Error);
  return {
    reason: "reason" in error ? error.reason : undefined,
    tag: "_tag" in error ? error._tag : undefined,
  };
};
