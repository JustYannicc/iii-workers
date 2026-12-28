// connect::request as the engine answers it when a look or a send does not get through: which, and how.
import { request } from "connect/contracts";
import { Effect, Schema } from "effect";
import { CallFailed } from "iii-effect";

import type { Options } from "./harness.ts";

const Asked = Schema.Struct({ method: Schema.String });

/**
 * What a look or a send meets: `never` started, `lost` its answer, not started `further` in than connect,
 * or `unfit`, no request connect takes.
 */
export type Meets = "further" | "goes" | "lost" | "never" | "unfit";

const failed = (code: string, functionId = request.id) =>
  new CallFailed({ code, functionId, message: "from the engine" });

/**
 * `intercept` for the harness: the nth send meets the nth of `sends`, the nth look that of `looks`,
 * and each goes after the last. `steps` lists the looks and sends from then on.
 */
export const sendsMeet = (
  sends: readonly Meets[],
  looks: readonly Meets[] = []
) => {
  const steps: string[] = [];
  const left = { look: [...looks], send: [...sends] };
  const intercept: NonNullable<Options["intercept"]> = (
    { functionId, payload },
    proceed
  ) => {
    if (functionId !== request.id) {
      return proceed;
    }
    const { method } = Schema.decodeUnknownSync(Asked)(payload);
    const step = method === "GET" ? "look" : "send";
    steps.push(step);
    const met = left[step].shift() ?? "goes";
    if (met === "never") {
      return Effect.fail(failed("caller_unanswered"));
    }
    if (met === "further") {
      return Effect.fail(failed("caller_unanswered", "elsewhere::gone"));
    }
    if (met === "unfit") {
      return Effect.fail(failed("invalid_input"));
    }
    return met === "lost"
      ? proceed.pipe(Effect.andThen(Effect.fail(failed("TIMEOUT"))))
      : proceed;
  };
  return { intercept, steps };
};
