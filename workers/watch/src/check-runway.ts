import { readSync, writeSync } from "node:fs";

import { Option, Schema } from "effect";

import { runway } from "./contracts.ts";
import { meteredForecast } from "./joint-refill.ts";
import { inventory } from "./metered-coverage.ts";

const limit = 2 * 1024 * 1024;
const minute = 60_000;
const input = Schema.Struct({
  schema: Schema.Literal("watch-metered-v1"),
  expected: inventory,
  readings: runway.input,
});
const decode = Schema.decodeUnknownOption(input, { onExcessProperty: "error" });

// JSON.parse keeps only the last occurrence of a key. Require a round trip
// so duplicates and rounded numeric literals cannot silently change evidence.
// The comparison ignores layout. Decoded strings retain their whitespace.
const compact = (text: string) => text.replaceAll(/[ \t\r\n]/gu, "");

export const checkRunway = (bytes: Uint8Array) => {
  if (bytes.length > limit) {
    return null;
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const value: unknown = JSON.parse(text);
    if (compact(JSON.stringify(value)) !== compact(text)) {
      return null;
    }
    const parsed = decode(value);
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

const readInput = () => {
  const bytes = Buffer.alloc(limit + 1);
  let size = 0;
  while (size < bytes.length) {
    const count = readSync(0, bytes, size, bytes.length - size, null);
    if (count === 0) {
      break;
    }
    size += count;
  }
  return bytes.subarray(0, size);
};

// A stream can emit an error after main returns. Finish the short write
// here so a closed pipe cannot print a stack trace with local paths.
const write = (fd: 1 | 2, line: string, code: 0 | 1 | 2) => {
  try {
    return writeSync(fd, line) === Buffer.byteLength(line) ? code : 2;
  } catch {
    return 2;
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
