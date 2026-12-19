import { isDeepStrictEqual } from "node:util";

import type * as Schema from "effect/Schema";

import { keySummary } from "../../../scripts/call-command.ts";

export interface CallOutputCheck {
  readonly matches: boolean;
  readonly message?: string;
}

export const checkCallOutput = (
  protectedResult: boolean,
  output: string,
  expected: Schema.Json
): CallOutputCheck => {
  if (protectedResult) {
    return output.trim() === `result keys: ${keySummary(expected)}`
      ? { matches: true }
      : {
          matches: false,
          message: "protected result keys differed or were not redacted",
        };
  }

  const answer = output.slice(output.indexOf("{"));
  try {
    const result: unknown = JSON.parse(
      answer.slice(0, answer.lastIndexOf("}") + 1)
    );
    return isDeepStrictEqual(result, expected)
      ? { matches: true }
      : { matches: false, message: `answered ${answer.trim()}` };
  } catch {
    return { matches: false, message: `answered ${answer.trim()}` };
  }
};
