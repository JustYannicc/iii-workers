import { Option, Schema } from "effect";

import { runway } from "./contracts.ts";
import { meteredForecast } from "./joint-refill.ts";
import { inventory } from "./metered-coverage.ts";
import { decodeInput, readInput, write } from "./offline-json.ts";

const minute = 60_000;
const input = Schema.Struct({
  schema: Schema.Literal("watch-metered-v1"),
  expected: inventory,
  readings: runway.input,
});
const decode = decodeInput(input);

export const checkRunway = (bytes: Uint8Array) => {
  try {
    const parsed = decode(bytes);
    if (Option.isNone(parsed)) {
      return null;
    }
    const { expected, readings } = parsed.value;
    const { provider, history, now } = readings;
    const { status, refill } = meteredForecast(
      provider,
      history,
      now,
      expected
    );
    if (
      !refill ||
      refill.fullMinuteAt === null ||
      status.nextResetAt === null
    ) {
      return null;
    }

    // Report offsets and counts only. Both inputs and internal results carry labels.
    return {
      firstMissAfterMinutes: (refill.firstMissAt - now) / minute,
      oneLimitResetAfterMinutes: (status.nextResetAt - now) / minute,
      fullMinuteAfterPauseMinutes: (refill.fullMinuteAt - now) / minute,
      bindingLimits: refill.binding.length,
      requiredRefills: refill.required.length,
    };
  } catch {
    // Parser and calendar errors can contain input values.
    return null;
  }
};

const main = () => {
  if (process.argv.length !== 2) {
    return write(2, "Expected Watch JSON on stdin and no arguments.\n", 2);
  }
  try {
    const answer = checkRunway(readInput());
    if (answer === null) {
      return write(2, "Metered runway estimate withheld.\n", 1);
    }
    return write(1, `${JSON.stringify(answer)}\n`, 0);
  } catch {
    return write(2, "Cannot read or write the runway check.\n", 2);
  }
};

if (import.meta.main) {
  process.exitCode = main();
}
